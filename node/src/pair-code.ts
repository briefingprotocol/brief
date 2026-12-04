// `brief pair` without --token: pairing a computer by QR code (spec/pairing.md, "Pairing a
// computer by QR code", "Pairing requests", and `pair` in spec/clients.md, An agent-side client). The CLI draws a hash of its one-time public
// key and a code secret, the phone leaves the computer's credential sealed to it at the server, and
// the CLI reads it, opens it, registers the environment with the token inside it and saves it.
//
// The private key lives only in memory, is used for one code, and is zeroed as soon as a sealed
// credential has been tried or the ten minutes end. Nothing here prints or logs the key, the link
// (unless --print-link asks), the pairing id, the name or the credential; the name is printed only
// once paired, in the line that says so (finishPairing, pair.ts), and never logged.
//
// Nothing a server sends is ever printed here: no message, no address, no other text from a reply.
// The person has been told to scan what is on the screen, so a server that could write to the
// terminal could clear it and draw a code of its own, whose key it holds. Every message is the CLI's
// own, chosen by the step, the status and the spec's error codes.
import { randomBytes } from "node:crypto";
import { constants } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { SPEC, SPEC_HEADER, JSON_CAP, REQUEST_MS, delaySeconds, errorCodeOf, parseJson, readCapped, sayIfBehind } from "./api.ts";
import { resolveApiUrl, savedName, type ApiAddress } from "./config.ts";
import {
  CryptoError,
  MAX_PAIRING_SERVER_BYTES,
  newPairingKey,
  openSealedCredential,
  pairingKeyHash,
  pairingLink,
  pairingPayload,
  type Credential,
} from "./crypto.ts";
import { ApiError, CliError } from "./errors.ts";
import { log } from "./log.ts";
import { proposedName } from "./pair-name.ts";
import { PAIRING_CANT_COMPLETE, PAIRING_GONE, PAIRING_NAME_CHANGED, capital, pairingFailed, unreachable } from "./refusal.ts";
import { HOW_TO_PAIR, MAKE_CREDENTIAL, finishPairing, pairWithToken, readPastedCredential, refuseWhereTokenIsSet } from "./pair.ts";
import { NARROW_QUIET_ZONE, QUIET_ZONE, drawQr, qrSize } from "./qr.ts";
import { POLL_MS } from "./wait.ts";

// Everything the CLI sends for one code, reading and registering, fits in these from the first key write.
const CODE_LIFETIME_MS = 10 * 60_000;
// Registering is sent again for at most this long from its first attempt.
const REGISTER_WINDOW_MS = 60_000;
// Before drawing, upload the one-time public key at most this many times. Wait out a 429 only
// when its Retry-After ends within this long of the first attempt.
const LEAVE_KEY_ATTEMPTS = 3;
const LEAVE_KEY_WINDOW_MS = 10_000;
// Each of those requests gets this long, so a server that takes the connection and never answers is
// refused in well under a minute, not in three of them.
const LEAVE_KEY_REQUEST_MS = 10_000;
// How often the deadline looks at the clocks, so a request in flight is abandoned when it passes.
const TICK_MS = 250;

// These failures end the run, so there is no prompt left to paste into.
const PAIR_WITHOUT_CODE = `In the Briefing Room app, ${MAKE_CREDENTIAL} Copy the credential and pipe it into brief pair --token (on a Mac: pbpaste | brief pair --token).`;

const runAgain = (when = "") => `Run brief pair again${when}.`;

/**
 * Time since a moment, by the monotonic clock and the wall clock both, whichever says more: so
 * neither a clock set back nor a laptop asleep (when the monotonic clock may stand still) extends it.
 */
class Stopwatch {
  private readonly wall = Date.now();
  private readonly monotonic = performance.now();

  elapsed(): number {
    return Math.max(Date.now() - this.wall, performance.now() - this.monotonic);
  }
}

/** The ten minutes of one code. `signal` aborts what is in flight once they are up. */
class Deadline {
  private readonly clock = new Stopwatch();
  private readonly controller = new AbortController();
  private readonly ticker: NodeJS.Timeout;
  private readonly ms: number;

  constructor(ms: number, onExpire: () => void) {
    this.ms = ms;
    this.ticker = setInterval(() => {
      if (this.left() > 0) return;
      this.stop();
      onExpire();
      this.controller.abort();
    }, TICK_MS);
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  left(): number {
    return this.ms - this.clock.elapsed();
  }

  expired(): boolean {
    return this.left() <= 0;
  }

  stop(): void {
    clearInterval(this.ticker);
  }
}

/** One pairing request's result, as the steps judge it. */
type Reply =
  | { kind: "ok"; status: number; body: unknown } // a 2xx; `body` is undefined when it is not JSON in strict UTF-8
  // `code` is the body's error code, one the spec defines or "unknown", and undefined when it
  // can't be read (errorCodeOf).
  | { kind: "error"; status: number; code?: string; retryAfterSeconds?: number }
  | { kind: "redirect"; status: number }
  | { kind: "lost" } // no reply: unreachable, past its time limit, or cut short
  | { kind: "expired" }; // the ten minutes ended before it was sent or while it was in flight

/**
 * One request of the three pairing requests: no Authorization header unless `token` is given, never a
 * redirect followed, the reply read no further than a JSON body can be. Once `deadline` has passed,
 * nothing is sent and a reply in flight or arriving late is ignored.
 */
async function pairingRequest(
  server: ApiAddress,
  method: "GET" | "POST" | "PUT",
  path: string,
  options: { body?: { key: string }; token?: string; deadline?: Deadline; limitMs?: number; tellIfBehind?: boolean; stop?: AbortSignal } = {},
): Promise<Reply> {
  const { deadline } = options;
  if (deadline?.expired()) return { kind: "expired" };
  const headers: Record<string, string> = { [SPEC_HEADER]: String(SPEC) };
  if (options.body) headers["content-type"] = "application/json";
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const timeout = AbortSignal.timeout(Math.max(1, Math.ceil(Math.min(REQUEST_MS, options.limitMs ?? Infinity))));
  // An error body that stalls is abandoned: its status is the answer, the body only detail.
  const abandon = new AbortController();
  const signal = AbortSignal.any([timeout, abandon.signal, ...(deadline ? [deadline.signal] : []), ...(options.stop ? [options.stop] : [])]);
  const late = (reply: Reply): Reply => (deadline?.expired() ? { kind: "expired" } : reply);
  try {
    const res = await fetch(`${server.url}/api/v1${path}`, { method, headers, body: JSON.stringify(options.body), redirect: "manual", signal });
    // Only before drawing: the sentence takes four rows at 80 columns, and under the code it would
    // scroll the code away. The welcome brief's request says it anyway once pairing is done.
    if (options.tellIfBehind) sayIfBehind(res);
    if (res.status >= 300 && res.status < 400) {
      void res.body?.cancel().catch(() => {});
      return late({ kind: "redirect", status: res.status });
    }
    if (!res.ok) {
      const code = await errorCodeOf(res, () => abandon.abort());
      return late({
        kind: "error",
        status: res.status,
        code,
        retryAfterSeconds: res.status === 429 ? delaySeconds(res) : undefined,
      });
    }
    const bytes = await readCapped(res, JSON_CAP);
    return late({ kind: "ok", status: res.status, body: bytes === null ? undefined : parseJson(bytes) });
  } catch {
    return late({ kind: "lost" });
  }
}

/** A sleep that ends early when the deadline passes, or `stop` is aborted. */
async function pause(ms: number, deadline?: Deadline, stop?: AbortSignal): Promise<void> {
  const signals = [...(deadline ? [deadline.signal] : []), ...(stop ? [stop] : [])];
  try {
    await sleep(Math.max(0, ms), undefined, signals.length ? { signal: AbortSignal.any(signals) } : undefined);
  } catch {
    // The deadline passed, or the wait was stopped.
  }
}

// What a reply that is not a success says failed, in the CLI's words (refusal.ts): the step, the
// status and an error code the spec defines.
function whatFailed(server: ApiAddress, reply: Reply, step: string): ApiError {
  if (reply.kind === "redirect") {
    return new ApiError(pairingFailed(step, server, "redirect"), reply.status, { logMessage: "The server redirected." });
  }
  if (reply.kind !== "error") return new ApiError(pairingFailed(step, server, "malformed"), 502, { logMessage: `${step} failed.` });
  return new ApiError(pairingFailed(step, server, reply), reply.status, { code: reply.code, logMessage: `${step} failed.` });
}

// Statuses a poll passes through: the server or the network may recover.
function passes(reply: Reply): boolean {
  if (reply.kind === "lost") return true;
  if (reply.kind === "ok") return sealedIn(reply) === undefined;
  return reply.kind === "error" && (reply.status >= 500 || reply.status === 408 || reply.status === 429);
}

/** The sealed credential of a read's reply: only a 200 carries one; any other 2xx is not what it should be. */
type SealedEntry = { sealedCredential: string; codeTag: unknown };
function sealedIn(reply: Reply): SealedEntry | undefined {
  if (reply.kind !== "ok" || reply.status !== 200) return undefined;
  const body = reply.body as { sealedCredential?: unknown; codeTag?: unknown } | null;
  return typeof body?.sealedCredential === "string" ? { sealedCredential: body.sealedCredential, codeTag: body.codeTag } : undefined;
}

/**
 * A 404 that means the pairing has no entry: `no_pairing`, or one whose code can't be read, which the
 * spec takes as `no_pairing` once the code is drawn. Any other readable code is a failure.
 */
function noEntry(reply: Reply): boolean {
  return reply.kind === "error" && reply.status === 404 && (reply.code === undefined || reply.code === "no_pairing");
}

/** The link's length for a server and name, which is all the code's size depends on. */
function linkLength(server: string, name: string): number {
  return pairingLink(pairingPayload(Buffer.alloc(32), Buffer.alloc(16), server, name)).length;
}

/**
 * The quiet zone to draw with in this terminal, or a refusal when it can't show the whole code. The
 * code needs its own lines, the link's under it when --print-link is given (wrapped at the terminal's
 * width), and the line the cursor rests on, since everything else is printed above it: the full quiet
 * zone when that fits, a narrower one when only that fits, in width or in height. A size the terminal
 * doesn't report isn't checked.
 */
function quietZoneFor(linkLength: number, printLink: boolean): { quietZone: number } | { tooSmall: string; fix: string } {
  const { columns, rows } = process.stdout;
  const under = 1 + (printLink ? (columns ? Math.ceil(linkLength / columns) : 1) : 0);
  const fits = (size: { columns: number; lines: number }) => (!columns || columns >= size.columns) && (!rows || rows >= size.lines + under);
  if (fits(qrSize(linkLength, QUIET_ZONE))) return { quietZone: QUIET_ZONE };
  const narrow = qrSize(linkLength, NARROW_QUIET_ZONE);
  if (fits(narrow)) return { quietZone: NARROW_QUIET_ZONE };
  if (columns && columns < narrow.columns) {
    return {
      tooSmall: `This terminal is ${columns} columns wide, and the code needs ${narrow.columns}.`,
      fix: "To show the code, widen the window or make its text smaller,",
    };
  }
  return {
    tooSmall: `This terminal is ${rows} rows tall, and the code needs ${narrow.lines + under}.`,
    fix: "To show the code, make the window taller or its text smaller,",
  };
}

/** `brief pair`: pairs this computer by QR code. */
export async function pairByCode(options: { name?: string; printLink: boolean }): Promise<void> {
  // Zeroed as soon as it has been tried or the ten minutes end, when anything before that fails, and by a signal.
  let privateKey: Buffer | undefined;
  const discardKey = () => privateKey?.fill(0);
  // Stopped at any point before it saves, it saves nothing. Ctrl-C exits 130; SIGTERM and SIGHUP end
  // the process as they would have without the handler. SIGQUIT's core dump could hold the private key
  // or the opened credential, so it exits with the status a death by SIGQUIT gives, and leaves no core:
  // until the end, since the credential is still held while the welcome brief is sent. While pair then
  // waits for that brief's answer, closeWelcome's handler (welcome.ts) goes first and says so instead.
  const signals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;
  let saved = false;
  // Restores the terminal while a pasted credential is being read or input dropped; nothing to do otherwise.
  let stopPasting = () => {};
  const onSignal = (signal: NodeJS.Signals) => {
    stopPasting();
    discardKey();
    stopListening();
    log("pair stopped", { signal, saved: saved ? "yes" : undefined });
    process.stderr.write(
      saved ? "\nPairing stopped. The credential is saved, but the welcome brief may not have been sent.\n" : "\nPairing stopped. Nothing was saved.\n",
    );
    if (signal === "SIGINT") process.exit(130);
    if (signal === "SIGQUIT") process.exit(128 + constants.signals.SIGQUIT);
    process.kill(process.pid, signal);
  };
  const stopListening = (only: readonly NodeJS.Signals[] = signals) => only.forEach((signal) => process.off(signal, onSignal));
  signals.forEach((signal) => process.on(signal, onSignal));

  let credential: Credential;
  // A credential pasted while the code showed, in place of a scan.
  let pasted: Credential | undefined;
  try {
    refuseWhereTokenIsSet();
    // As pair --token works it out: never the address saved by an earlier pairing.
    const server = resolveApiUrl({});
    if (Buffer.byteLength(server.url) > MAX_PAIRING_SERVER_BYTES) {
      throw new CliError(
        `The address of ${server.name} is longer than a code can hold (${MAX_PAIRING_SERVER_BYTES} bytes), so this ` +
          `computer can't pair with a code. ${PAIR_WITHOUT_CODE}`,
      );
    }
    // The name this computer was last paired under by QR code, when there is one, so the phone finds
    // the computer it already has and says confirming replaces it, rather than adding a second.
    const name = proposedName(options.name ?? savedName());
    const terminal = Boolean(process.stdout.isTTY);
    if (!terminal && !options.printLink) {
      throw new CliError(
        `The user pairs this computer in their own terminal. ${HOW_TO_PAIR} ` +
        "The user can also pipe the copied credential into brief pair --token (on a Mac: pbpaste | brief pair --token).",
      );
    }
    const layout = terminal ? quietZoneFor(linkLength(server.url, name), options.printLink) : { quietZone: QUIET_ZONE };
    // A credential pasted while the code shows is read only where the instruction to paste it shows
    // and the typing can be hidden.
    const takesPaste = terminal && Boolean(process.stdin.isTTY);

    if ("tooSmall" in layout) {
      const { tooSmall, fix } = layout;
      if (!takesPaste) throw new CliError(`${tooSmall} ${fix} then run brief pair again.`);
      stopListening();
      // Each line within 80 columns. Ctrl-C comes first: resizing doesn't redraw a code never drawn.
      return await pairWithToken(
        `${tooSmall}\n${fix}\nthen press Ctrl-C and run brief pair again.\n\n` +
          'Or tap "Prefer to paste instead?" in the Briefing Room app.\n' +
          'Name this computer, tap "Make a credential", then copy it.\n',
      );
    }

    // Aborted when a credential is pasted: the check and the polls stop, and the code is spent.
    const reading = new AbortController();
    let deadline: Deadline | undefined;
    let drawn = false;
    let redraw = () => {};
    // Started before the server is first asked, so nothing typed from here on is echoed, however long
    // the check takes. A credential pasted before the code is drawn is taken all the same.
    const reader = takesPaste
      ? readPastedCredential({
          onCredential: (credential) => {
            // After the ten minutes a paste is refused as a scan is: pair ends saying the code expired.
            if (!deadline?.expired()) pasted = credential;
            discardKey();
            reading.abort();
          },
          onOther: () => {
            // Before the check has answered there is no code on the screen to speak of.
            console.error(drawn ? "That wasn't a credential. The code still works." : "That wasn't a credential.");
            redraw();
          },
          onCancel: () => onSignal("SIGINT"),
          onQuit: () => onSignal("SIGQUIT"),
        })
      : undefined;
    if (reader) stopPasting = reader.stop;

    const key = newPairingKey();
    privateKey = key.privateKey;
    try {
      const hash = pairingKeyHash(key.publicKey);
      const id = `pa_${hash.toString("hex")}`;
      const payload = pairingPayload(hash, randomBytes(16), server.url, name);
      const link = pairingLink(payload);
      const path = `/pairings/${id}`;

      try {
        deadline = new Deadline(CODE_LIFETIME_MS, discardKey);
        await leaveKey(server, id, key.publicKey, deadline, reading.signal);
        let sealed: SealedEntry | undefined;
        if (!reading.signal.aborted) {
          if (deadline.expired()) throw expired();
          drawn = true;
          redraw = draw(link, terminal, options.printLink, layout.quietZone, takesPaste);
          log("pair drawn");
          sealed = await readSealedCredential(server, path, deadline, redraw, takesPaste, reading.signal);
        }
        if (pasted) {
          credential = pasted;
          log("pair pasted");
        } else {
          if (sealed === undefined) throw expired();
          // A paste is no longer taken, but until pair is done with the scan the typing stays hidden and
          // is dropped: a credential pasted now is neither shown nor left for the shell. The screen still
          // invites a paste, so it says the scan was received.
          if (reader) {
            reader.swallow();
            console.log("The code was scanned. Pairing this computer...");
          }
          log("pair read");
          try {
            credential = await openSealedCredential(sealed.sealedCredential, sealed.codeTag, key.privateKey, payload);
          } catch (err) {
            if (!(err instanceof CryptoError)) throw err;
            throw new CliError(`${err.message} Nothing was saved. ${runAgain()}`, {
              logMessage: `The sealed credential did not open (${err.refusal}).`,
            });
          } finally {
            discardKey();
          }
          await register(server, path, credential, deadline!);
        }
      } finally {
        deadline?.stop();
        await reader?.finish();
      }
    } finally {
      discardKey();
    }
    // Saving is synchronous up to the welcome brief, so no signal handler runs until it is done: from
    // here a signal comes after saving. Only SIGQUIT stays handled, for its core dump.
    stopListening(["SIGINT", "SIGTERM", "SIGHUP"]);
    saved = true;
    // A pasted credential is saved as pair --token saves it: with no name, since the app named it.
    await finishPairing(server, credential, pasted ? { how: "token" } : { how: "code", name });
  } finally {
    stopPasting();
    stopListening();
  }
}

/**
 * The code on stdout, and the link alone on its own line when asked: under the code, or instead of it
 * off a terminal. On a terminal everything to read comes first, so that while it waits the code is the
 * last thing on the screen and none of it has scrolled away. Returns what draws the code again under
 * a line printed while waiting, which would otherwise scroll its top away; the link is printed once.
 */
function draw(link: string, terminal: boolean, printLink: boolean, quietZone: number, takesPaste: boolean): () => void {
  if (!terminal) {
    console.log("Open this link in the Briefing Room app. It works once, for ten minutes.");
    if (printLink) console.log(link);
    return () => {};
  }
  const code = drawQr(link, quietZone).join("\n");
  // Above the code, on lines that fit at 80 columns, so the size check doesn't count them.
  const instruction = "Scan this code with the Briefing Room app. It works once, for ten minutes.";
  const waiting = takesPaste
    ? "Or paste the credential here, then press Enter. What you paste won't show.\nWaiting for a scan or a pasted credential..."
    : "Waiting for a scan...";
  console.log([instruction, waiting, code].join("\n"));
  if (printLink) console.log(link);
  return () => console.log(code);
}

/**
 * Before drawing, leave the public key. Only an acknowledgment naming this key lets the CLI draw. A
 * failure a poll passes through is sent again, up to three times in all. Once `stop` is aborted (a
 * credential was pasted), it returns with nothing more sent, and a reply then is ignored.
 */
async function leaveKey(server: ApiAddress, id: string, key: Buffer, deadline: Deadline, stop: AbortSignal): Promise<void> {
  const clock = new Stopwatch();
  const notAvailable = (reply: Reply) =>
    new ApiError(
      `Pairing with a code isn't available on ${server.name} right now. ${PAIR_WITHOUT_CODE}`,
      reply.kind === "error" ? reply.status : reply.kind === "ok" ? 502 : 0,
      { code: reply.kind === "error" ? reply.code : undefined, logMessage: "Pairing by QR code is not available right now." },
    );
  for (let attempt = 1; ; attempt++) {
    if (stop.aborted) return;
    const reply = await pairingRequest(server, "PUT", `/one-time-keys/${id}`, {
      body: { key: key.toString("base64url") },
      deadline,
      limitMs: LEAVE_KEY_REQUEST_MS,
      tellIfBehind: true,
      stop,
    });
    if (stop.aborted) return;
    if (reply.kind === "expired") throw expired();
    if (reply.kind === "ok" && (reply.status === 200 || reply.status === 201) && (reply.body as { id?: unknown } | null)?.id === id) return;
    if (reply.kind === "error" && reply.status === 503) throw notAvailable(reply);
    if (reply.kind !== "ok" && !passes(reply)) throw whatFailed(server, reply, "Starting pairing");
    if (attempt >= LEAVE_KEY_ATTEMPTS) throw notAvailable(reply);
    let wait = POLL_MS;
    if (reply.kind === "error" && reply.status === 429 && reply.retryAfterSeconds !== undefined) {
      const retryAfterMs = reply.retryAfterSeconds * 1000;
      if (clock.elapsed() + retryAfterMs > LEAVE_KEY_WINDOW_MS) throw notAvailable(reply);
      wait = Math.max(wait, retryAfterMs);
    }
    await pause(wait, deadline, stop);
  }
}

function expired(): CliError {
  return new CliError("The code expired. Run brief pair again: it shows a new code, and takes a pasted credential too.", {
    logMessage: "The pairing code expired.",
  });
}

// Words broken onto lines of at most 80 columns, so a sentence with a developer's long server name
// doesn't wrap under the code, where the terminal would scroll the top of it off.
function wrap(text: string): string {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const last = lines.length - 1;
    if (last >= 0 && lines[last].length + 1 + word.length <= 80) lines[last] += ` ${word}`;
    else lines.push(word);
  }
  return lines.join("\n");
}

/**
 * Polls the pairing until the phone has left a sealed credential, through anything that can pass.
 * Undefined once `stop` is aborted (a credential was pasted): no request starts after that, and a
 * reply then is ignored.
 */
async function readSealedCredential(
  server: ApiAddress,
  path: string,
  deadline: Deadline,
  redraw: () => void,
  takesPaste: boolean,
  stop: AbortSignal,
): Promise<SealedEntry | undefined> {
  // Polls that failed in a row: one line, and one log line, for each run of them.
  let failures = 0;
  for (;;) {
    if (stop.aborted) return undefined;
    const reply = await pairingRequest(server, "GET", path, { deadline, stop });
    if (stop.aborted) return undefined;
    if (reply.kind === "expired") throw expired();
    let wait = POLL_MS;
    const sealed = sealedIn(reply);
    if (noEntry(reply) || sealed !== undefined) {
      if (failures > 0) log("pair recovered", { step: "read", failures });
      failures = 0;
      if (sealed !== undefined) return sealed;
    } else if (passes(reply)) {
      if (failures === 0) {
        // Printed under the code, where it can scroll the top of a code that only just fits, so the code
        // is drawn again under it.
        console.error(
          `${wrap(reply.kind === "lost" ? unreachable(server).whileRetrying : `${capital(server.name)} isn't answering as it should.`)}\n` +
            `Still waiting for ${takesPaste ? "a scan or a pasted credential" : "a scan"}; retrying.`,
        );
        redraw();
        log("pair retrying", { step: "read", status: reply.kind === "error" ? reply.status : reply.kind === "ok" ? 502 : "unreachable" });
      }
      failures++;
      if (reply.kind === "error" && reply.retryAfterSeconds !== undefined) wait = Math.max(wait, reply.retryAfterSeconds * 1000);
    } else {
      throw whatFailed(server, reply, "Waiting for the code to be scanned");
    }
    // A wait that runs to the end of the ten minutes ends them there, without another request.
    const left = deadline.left();
    if (wait >= left) {
      await pause(left, deadline, stop);
      if (stop.aborted) return undefined;
      throw expired();
    }
    await pause(wait, deadline, stop);
    if (stop.aborted) return undefined;
    if (deadline.expired()) throw expired();
  }
}

/**
 * Registers the environment with the opened credential's token: registered only on a 200 or 201 that
 * names its key id. A reply that leaves the outcome unknown is sent again, identically, every three
 * seconds for up to a minute; once any attempt's outcome was unknown, a refusal that the environment
 * being registered already would also give is not taken at its word.
 */
async function register(server: ApiAddress, path: string, credential: Credential, deadline: Deadline): Promise<void> {
  const window = new Stopwatch();
  // Whether an attempt may have registered the environment without the CLI hearing so.
  let unknown = false;
  let rateLimited = false;
  let loggedRetry = false;
  const unconfirmed = () =>
    new CliError(
      "Couldn't confirm that this computer was registered, so nothing was saved. The app may now list this computer with a " +
        "credential nothing has saved, and if it was paired before, that pairing may have stopped working. Run brief pair again " +
        "to replace it.",
      { logMessage: "The registration could not be confirmed." },
    );
  const refused = (reply: Reply & { kind: "error" }, message: string) =>
    new ApiError(`${message} Nothing was saved. ${runAgain()}`, reply.status, {
      code: reply.code,
      logMessage: `${message}`,
    });
  // The minute or the ten minutes ran out.
  const timeUp = () => {
    if (unknown) return unconfirmed();
    if (rateLimited) {
      return new ApiError(`Too many attempts to register this computer. Nothing was saved. ${runAgain(" in a minute")}`, 429, {
        code: "rate_limited",
        logMessage: "Too many attempts to register.",
      });
    }
    return expired();
  };

  for (;;) {
    const windowLeft = REGISTER_WINDOW_MS - window.elapsed();
    if (deadline.expired() || windowLeft <= 0) throw timeUp();
    const reply = await pairingRequest(server, "POST", `${path}/environment`, { token: credential.serverToken, deadline, limitMs: windowLeft });
    let wait = POLL_MS;
    if (reply.kind === "ok") {
      const body = reply.body as { keyId?: unknown } | undefined;
      // Taken even when it arrives after the minute (a laptop that slept during the request), on
      // purpose: it names this credential's key id, so the environment is registered and saving is
      // right. One after the ten minutes is ignored (pairingRequest).
      if ((reply.status === 200 || reply.status === 201) && body?.keyId === credential.keyId) {
        log("pair registered", { status: reply.status, after: unknown ? "unknown" : undefined });
        return;
      }
      unknown = true;
    } else if (reply.kind === "lost" || reply.kind === "expired") {
      unknown = true;
    } else if (reply.kind === "redirect") {
      throw whatFailed(server, reply, "Registering this computer");
    } else if (reply.status === 408 || reply.status >= 500) {
      unknown = true;
    } else if (reply.status === 429) {
      rateLimited = true;
      if (reply.retryAfterSeconds !== undefined) wait = Math.max(wait, reply.retryAfterSeconds * 1000);
    } else if (noEntry(reply)) {
      if (unknown) throw unconfirmed();
      throw refused(reply, PAIRING_GONE);
    } else if (reply.status === 401 || (reply.status === 409 && reply.code === "already_registered")) {
      if (unknown) throw unconfirmed();
      throw refused(reply, PAIRING_CANT_COMPLETE);
    } else if (reply.status === 409 && reply.code === "name_changed") {
      throw refused(reply, PAIRING_NAME_CHANGED);
    } else {
      throw whatFailed(server, reply, "Registering this computer");
    }
    if (unknown && !loggedRetry) {
      log("pair retrying", { step: "register", status: statusOf(reply) });
      loggedRetry = true;
    }
    // A wait that runs to the end of the minute or the ten minutes ends there, without another request.
    const left = Math.min(deadline.left(), REGISTER_WINDOW_MS - window.elapsed());
    if (wait >= left) {
      await pause(left, deadline);
      throw timeUp();
    }
    await pause(wait, deadline);
  }
}

function statusOf(reply: Reply): number | string {
  return reply.kind === "ok" || reply.kind === "error" || reply.kind === "redirect" ? reply.status : "unreachable";
}

