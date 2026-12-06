// The steps of pairing a computer by QR code (spec/pairing.md, "Pairing a computer by QR code" and
// "Pairing requests", and `pair` in spec/clients.md, An agent-side client), apart from the terminal
// `brief pair` draws on (pair-code.ts), so a browser pairs with the same requests and refusals: leave
// the one-time public key, poll for what the phone sealed to it, and register the environment with
// the token inside it. The caller makes the key, draws the code, opens the seal and zeroes the key.
//
// Nothing a server sends is ever passed on: no message, no address, no other text from a reply. Every
// message is the CLI's own, chosen by the step, the status and the spec's error codes; a caller with
// other words chooses them by the step and by `CodeExpired`.
import { SPEC, SPEC_HEADER, JSON_CAP, REQUEST_MS, delaySeconds, errorCodeOf, parseJson, readCapped, sayIfBehind } from "./api.ts";
import { pairingKeyHash, pairingLink, pairingPayload, type Credential } from "./crypto.ts";
import { ApiError, CliError } from "./errors.ts";
import { log } from "./log.ts";
import { MAKE_CREDENTIAL, PAIRING_CANT_COMPLETE, PAIRING_GONE, PAIRING_NAME_CHANGED, pairingFailed } from "./refusal.ts";
import { randomBytes } from "#crypto";
import type { ApiAddress } from "./server.ts";
import { sleep } from "./sleep.ts";
import { POLL_MS } from "./wait.ts";


// Everything the CLI sends for one code, reading and registering, fits in these from the first key write.
export const CODE_LIFETIME_MS = 10 * 60_000;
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
export const PAIR_WITHOUT_CODE = `In the Briefing Room app, ${MAKE_CREDENTIAL} Copy the credential and pipe it into brief pair --token (on a Mac: pbpaste | brief pair --token).`;

export const runAgain = (when = "") => `Run brief pair again${when}.`;

/**
 * Time since a moment, by the monotonic clock and the wall clock both, whichever says more: so
 * neither a clock set back nor a laptop asleep (when the monotonic clock may stand still) extends it.
 */
export class Stopwatch {
  private readonly wall = Date.now();
  private readonly monotonic = performance.now();

  elapsed(): number {
    return Math.max(Date.now() - this.wall, performance.now() - this.monotonic);
  }
}

/** The ten minutes of one code. `signal` aborts what is in flight once they are up. */
export class Deadline {
  private readonly clock = new Stopwatch();
  private readonly controller = new AbortController();
  private readonly ticker: ReturnType<typeof setInterval>;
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
    await sleep(Math.max(0, ms), signals.length ? AbortSignal.any(signals) : undefined);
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
export type SealedEntry = { sealedCredential: string; codeTag: unknown };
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

/** One code's link, and the pairing id it is read and registered under, for a one-time public key. */
export function codeFor(server: ApiAddress, name: string, publicKey: Uint8Array): { id: string; path: string; payload: Buffer; link: string } {
  const hash = pairingKeyHash(publicKey);
  const id = `pa_${hash.toString("hex")}`;
  const payload = pairingPayload(hash, randomBytes(16), server.url, name);
  return { id, path: `/pairings/${id}`, payload, link: pairingLink(payload) };
}


/**
 * Before drawing, leave the public key. Only an acknowledgment naming this key lets the CLI draw. A
 * failure a poll passes through is sent again, up to three times in all. Once `stop` is aborted (a
 * credential was pasted), it returns with nothing more sent, and a reply then is ignored.
 */
export async function leaveKey(server: ApiAddress, id: string, key: Buffer, deadline: Deadline, stop: AbortSignal): Promise<void> {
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

/** The ten minutes of a code ended before it paired. */
export class CodeExpired extends CliError {
  constructor() {
    super("The code expired. Run brief pair again: it shows a new code, and takes a pasted credential too.", {
      logMessage: "The pairing code expired.",
    });
  }
}

export const expired = () => new CodeExpired();


/**
 * Polls the pairing until the phone has left a sealed credential, through anything that can pass.
 * Undefined once `stop` is aborted (a credential was pasted): no request starts after that, and a
 * reply then is ignored. `trouble` hears when a run of failed polls starts, and that it ended
 * (undefined).
 */
export async function readSealedCredential(
  server: ApiAddress,
  path: string,
  deadline: Deadline,
  stop: AbortSignal,
  trouble: (kind: "unreachable" | "not answering" | undefined) => void,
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
      if (failures > 0) {
        log("pair recovered", { step: "read", failures });
        trouble(undefined);
      }
      failures = 0;
      if (sealed !== undefined) return sealed;
    } else if (passes(reply)) {
      if (failures === 0) {
        trouble(reply.kind === "lost" ? "unreachable" : "not answering");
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
export async function register(server: ApiAddress, path: string, credential: Credential, deadline: Deadline): Promise<void> {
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

