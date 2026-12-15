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
import { constants } from "node:os";
import { CryptoError, MAX_PAIRING_SERVER_BYTES, newPairingKey, openSealedCredential, pairingLink, pairingPayload, type Credential } from "./crypto.ts";
import { resolveApiUrl, savedName } from "./config.ts";
import { CliError } from "./errors.ts";
import { log } from "./log.ts";
import { proposedName } from "./pair-name.ts";
import { CODE_LIFETIME_MS, Deadline, PAIR_WITHOUT_CODE, codeFor, expired, leaveKey, readSealedCredential, register, runAgain, type SealedEntry } from "./pairing.ts";
import { capital, unreachable } from "./refusal.ts";
import { HOW_TO_PAIR, finishPairing, pairWithToken, readPastedCredential, refuseWherePairingCantBeSaved } from "./pair.ts";
import { NARROW_QUIET_ZONE, QUIET_ZONE, drawQr, qrSize } from "./qr.ts";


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
  // waits for that brief's answer, closeWelcome's handler (terminal-welcome.ts) goes first and says so instead.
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
    refuseWherePairingCantBeSaved();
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
      const { id, path, payload, link } = codeFor(server, name, key.publicKey);

      try {
        deadline = new Deadline(CODE_LIFETIME_MS, discardKey);
        await leaveKey(server, id, key.publicKey, deadline, reading.signal);
        let sealed: SealedEntry | undefined;
        if (!reading.signal.aborted) {
          if (deadline.expired()) throw expired();
          drawn = true;
          redraw = draw(link, terminal, options.printLink, layout.quietZone, takesPaste);
          log("pair drawn");
          sealed = await readSealedCredential(server, path, deadline, reading.signal, (trouble) => {
            if (trouble === undefined) return;
            // Printed under the code, where it can scroll the top of a code that only just fits, so the code
            // is drawn again under it.
            console.error(
              `${wrap(trouble === "unreachable" ? unreachable(server).whileRetrying : `${capital(server.name)} isn't answering as it should.`)}\n` +
                `Still waiting for ${takesPaste ? "a scan or a pasted credential" : "a scan"}; retrying.`,
            );
            redraw();
          });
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
