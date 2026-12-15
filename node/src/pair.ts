import { constants } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import type { ReadStream } from "node:tty";
import { Api, MalformedReply } from "./api.ts";
import {
  DEFAULT_API_URL,
  TOKEN_VARIABLE,
  configPath,
  readConfigFile,
  readCredential,
  resolveApiUrl,
  saveConfig,
  tokenVariable,
  type ApiAddress,
} from "./config.ts";
import { CryptoError, formatCredential, parseCredential, type Credential } from "./crypto.ts";
import { ApiError, CliError } from "./errors.ts";
import { installForPairing } from "./install.ts";
import { log } from "./log.ts";
import { MAKE_CREDENTIAL, whyNotSent as why } from "./refusal.ts";
import { truncate } from "./text.ts";
import { closeWelcome } from "./terminal-welcome.ts";
import { sendWelcome } from "./welcome.ts";

const PASTE_IN_TERMINAL = "Paste it into the terminal where brief pair is waiting, then press Enter. What you paste won't show.";
export const HOW_TO_PAIR = `Run brief pair in a terminal and scan its code with the Briefing Room app. To paste instead, ${MAKE_CREDENTIAL} ${PASTE_IN_TERMINAL}`;

// A credential given as an argument, to any command, is already in shell history and the process
// list, so it is refused without being read or quoted, and the person is told to replace it.
export const CREDENTIAL_AS_ARGUMENT =
  "Never give the credential as an argument: it is now in your shell history and visible to other processes on this computer, " +
  `so replace it. Remove this computer in the Briefing Room app. Run brief pair in a terminal. In the app, ${MAKE_CREDENTIAL} ${PASTE_IN_TERMINAL} ` +
  "In a cloud environment, add the environment again and set " +
  "BRIEFING_TOKEN to the new credential.";

// The phone's own token (bpp_), which no command takes. Only the app can replace it.
export const PHONE_TOKEN_AS_ARGUMENT =
  "Never give the app's own credential as an argument. It belongs only on the device and is " +
  "now in your shell history and visible to other processes on this computer. Tell the user it has left their device. " +
  `To pair this computer, run brief pair in a terminal. In the Briefing Room app, ${MAKE_CREDENTIAL} ${PASTE_IN_TERMINAL}`;

// A credential is 1797 characters (the spec's The credential); a little white space may come
// with a paste. Input is cut off past this as it arrives, on a terminal and from a pipe.
const MAX_INPUT = 1797 + 64;
const TOO_LONG = "That is longer than a credential, so it was not read. Copy the credential again from the Briefing Room app.";

// The config file pair writes would be shadowed by BRIEFING_TOKEN and never used, and with a relative
// HOME there is nowhere to write it: both are refused before the phone is involved.
export function refuseWherePairingCantBeSaved(): void {
  if (tokenVariable()) {
    throw new CliError(
      `${TOKEN_VARIABLE} is set, so a saved pairing wouldn't be used. Unset ${TOKEN_VARIABLE} (and remove it from your shell ` +
        "startup file if it's there), then run brief pair again.",
    );
  }
  configPath();
}

/** `brief pair --token`: the credential the person copied in the app, from a hidden prompt or a pipe. */
export async function pairWithToken(promptPrefix = ""): Promise<void> {
  refuseWherePairingCantBeSaved();
  // Not the address saved earlier: pairing again without BRIEFING_API_URL moves a computer to the
  // default server, which is where the app keeps its inboxes.
  const server = resolveApiUrl({});
  // A core could contain the paste, even after the prompt restores the terminal or the pipe closes.
  const quit = () => process.exit(128 + constants.signals.SIGQUIT);
  process.on("SIGQUIT", quit);
  try {
    await finishPairing(server, readCredential(await readSecret(promptPrefix)), { how: "token" });
  } finally {
    process.off("SIGQUIT", quit);
  }
}

/**
 * Saves the credential, installs the skill and the hooks, and posts the welcome brief: the end of
 * both ways of pairing. A credential the server refuses at the welcome brief stays saved and exits 1:
 * a 401 or a 403 after pasting, and only a 401 after a QR code, since the spec gives the diagnosis
 * "it no longer works" to a 401 alone. Any other failure of the welcome brief is a warning. On a
 * terminal it then waits for the answer and records an outcome (terminal-welcome.ts), which never fails `pair`.
 *
 * `name` is the name the pairing link proposed, which the person confirmed on the phone: saved beside
 * the credential. Pasting learns no name it can trust, so it saves none, and one saved earlier goes.
 */
export async function finishPairing(
  server: ApiAddress,
  credential: Credential,
  { how, name }: { how: "token"; name?: undefined } | { how: "code"; name: string },
): Promise<void> {
  // A broken config is what pairing again is for, so it is replaced, not refused.
  const file = readConfigFile();
  saveConfig({
    credential: formatCredential(credential),
    ...(server.url === DEFAULT_API_URL ? {} : { apiUrl: server.url }),
    ...(name === undefined ? {} : { name }),
    // The person's choices, whatever pairing replaces.
    ...(typeof file === "object" && file.delay !== undefined ? { delay: file.delay } : {}),
    ...(typeof file === "object" && file.updateCheck !== undefined ? { updateCheck: file.updateCheck } : {}),
  });
  // The name is the person's own (--name or the host name, checked by pair-name.ts), as the app shows it.
  console.log(`${name === undefined ? "This computer" : name} is paired with ${server.name}.\nThe credential is saved in ${configPath()}.`);
  if (file === "corrupt") {
    console.log("Replaced the config file, which was not valid JSON.");
  } else if (file === "unreadable") {
    console.log("Replaced the config file, which couldn't be read.");
  } else if (file.credential) {
    console.log("Replaced the credential saved earlier.");
  }

  installForPairing();

  const api = new Api(server, credential);
  let sent: string;
  try {
    const { brief, image } = await sendWelcome(api);
    if (how === "code") log("pair saved", { welcome: "sent", image: image ? "yes" : "no" });
    console.log(`Sent a welcome brief (${brief.id}). Answer it on your device.`);
    sent = brief.id;
  } catch (err) {
    // The credential is saved and the skill installed either way; a refused credential means
    // pairing did not work, anything else only that the welcome brief didn't arrive.
    if (err instanceof ApiError && (err.status === 401 || (how === "token" && err.status === 403))) {
      if (how === "code") log("pair saved", { welcome: "refused" });
      // The person pasted it a moment ago, so the words are for them, not refusal.ts's for an agent.
      const removed = "This computer may have been removed or replaced in the Briefing Room app: run brief pair again.";
      const message =
        how === "code"
          ? "The credential is saved, but it no longer works: this computer was removed in the Briefing Room app, or " +
            "replaced by another pairing. Run brief pair again."
          : err.status === 401
            ? `The credential is saved, but the server didn't accept it, so no welcome brief was sent. ${removed}`
            : `The credential is saved, but the server refused it (403), so no welcome brief was sent. ${removed}`;
      throw new ApiError(message, err.status, { code: err.code, logMessage: err.logMessage });
    }
    if (how === "code") log("pair saved", { welcome: "failed" });
    console.error(
      how === "token"
        ? `Warning: could not send the welcome brief: ${whyNotSent(server, err)}.`
        : `Warning: the credential is saved, but the welcome brief could not be delivered: ${whyNotSent(server, err)}.`,
    );
    return;
  }
  if (process.stdout.isTTY) await closeWelcome(api, sent);
}

// Why the welcome brief was not sent, in the CLI's own words (refusal.ts).
function whyNotSent(server: ApiAddress, err: unknown): string {
  if (err instanceof MalformedReply) return why(server, "malformed");
  if (!(err instanceof ApiError)) return why(server, "other");
  return why(server, err);
}

// From a prompt with the typing hidden on a terminal, or all of standard input when it is a pipe.
async function readSecret(promptPrefix: string): Promise<string> {
  if (process.stdin.isTTY) return promptHidden(promptPrefix + "What you paste won't show. Paste the credential here, then press Enter: ");
  let text = "";
  try {
    for await (const chunk of process.stdin) {
      text += chunk.toString("latin1");
      if (text.length > MAX_INPUT) {
        process.stdin.destroy();
        throw new CliError(TOO_LONG);
      }
    }
  } catch (err) {
    // A stream that failed part way is not the end of the input: what came before is not a credential.
    if (err instanceof CliError) throw err;
    throw new CliError("Could not read the credential from standard input. Check what is piped in and try again.");
  }
  if (!text.trim()) throw new CliError(`No credential on standard input. ${HOW_TO_PAIR}`);
  return text;
}

/** What `readPastedCredential` returns: the ways reading ends. */
export interface PasteReader {
  /** Stops taking a paste, but keeps the typing hidden and drops it: once a scan has won. */
  swallow(): void;
  /** Restores the terminal and stops reading, at once. It can be called any number of times. */
  stop(): void;
  /**
   * Stops after a moment more of dropping input. A paste arrives in one burst, so one that has begun
   * is dropped whole, rather than its rest being echoed and left for the shell to read as a command.
   */
  finish(): Promise<void>;
}

// How long `finish` keeps dropping input before it restores the terminal.
const SETTLE_MS = 100;

/**
 * While `brief pair` shows its code: a credential pasted into the terminal, read with the typing
 * hidden, by the hidden prompt's rules (raw mode from the first moment, cut off past a credential's
 * length, Backspace deletes, any other character kept). Enter or Ctrl-D ends a line: a credential
 * goes to `onCredential` once, with the terminal already restored; anything else to `onOther`, and
 * the next line is read. Raw mode delivers the keys that send signals as characters: Ctrl-C goes to
 * `onCancel` and Ctrl-\ to `onQuit`, each with the terminal restored, and Ctrl-Z is ignored, since
 * suspending would leave the terminal raw under the shell. Signals are the caller's, whose handlers
 * must call `stop` first.
 *
 * Returns the reader, whose `stop` runs on its own if the process exits while reading.
 */
export function readPastedCredential(handlers: {
  onCredential: (credential: Credential) => void;
  onOther: () => void;
  onCancel: () => void;
  onQuit: () => void;
}): PasteReader {
  const input = process.stdin as ReadStream;
  let value = "";
  let tooLong = false;
  let swallowing = false;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    input.off("data", onData);
    input.off("error", stop);
    process.off("exit", stop);
    try {
      input.setRawMode(false);
    } catch {
      // The terminal is gone.
    }
    input.pause();
  };
  const endOfLine = () => {
    const line = value;
    const refused = tooLong;
    value = "";
    tooLong = false;
    // Enter alone, as on any terminal, is nothing.
    if (!line.trim() && !refused) return;
    let credential: Credential | undefined;
    try {
      if (!refused) credential = parseCredential(line);
    } catch (err) {
      if (!(err instanceof CryptoError)) throw err;
    }
    if (credential === undefined) return handlers.onOther();
    stop();
    handlers.onCredential(credential);
  };
  const onData = (chunk: string) => {
    for (const char of chunk) {
      if (stopped) return;
      if (char === "\u0003") {
        stop();
        return handlers.onCancel();
      }
      if (char === "\u001c") {
        stop();
        return handlers.onQuit();
      }
      if (swallowing || char === "\u001a") continue;
      if (char === "\r" || char === "\n" || char === "\u0004") endOfLine();
      else if (tooLong) continue;
      else if (char === "\u007f" || char === "\b") value = truncate(value, [...value].length - 1);
      else {
        value += char;
        if (value.length > MAX_INPUT) {
          tooLong = true;
          value = "";
        }
      }
    }
  };
  // A stream that fails stops reading; the code still works.
  input.on("error", stop);
  process.on("exit", stop);
  try {
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.on("data", onData);
    input.resume();
  } catch {
    stop();
  }
  return {
    swallow: () => {
      swallowing = true;
      value = "";
    },
    stop,
    finish: async () => {
      if (stopped) return;
      swallowing = true;
      value = "";
      await sleep(SETTLE_MS);
      stop();
    },
  };
}

// Signals that end the process at the prompt. Each restores the terminal, then dies of the signal
// as it would have without the handler, except SIGQUIT, whose core dump could hold what was typed:
// it exits with the status a death by SIGQUIT gives, and leaves no core.
const PROMPT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;

// On a terminal: Enter or Ctrl-D ends the input, Ctrl-C cancels, Backspace deletes. Any other
// character is kept, control characters too, so the credential is checked as it would be from a
// pipe rather than quietly repaired.
function promptHidden(question: string): Promise<string> {
  const input = process.stdin as ReadStream;
  return new Promise((resolve, reject) => {
    let value = "";
    let tooLong = false;
    const restore = () => {
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("error", onError);
      PROMPT_SIGNALS.forEach((signal) => process.off(signal, onSignal));
      try {
        input.setRawMode(false);
      } catch {
        // The terminal is gone.
      }
      input.pause();
      process.stderr.write("\n");
    };
    const finish = (err?: CliError) => {
      restore();
      if (err) reject(err);
      else if (tooLong) reject(new CliError(TOO_LONG));
      else resolve(value);
    };
    const onSignal = (signal: NodeJS.Signals) => {
      restore();
      if (signal === "SIGQUIT") process.exit(128 + constants.signals.SIGQUIT);
      process.kill(process.pid, signal);
    };
    const onEnd = () => finish();
    const onError = () => finish(new CliError("Could not read the credential from the terminal. Run the command again."));
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n" || char === "\u0004") return finish();
        if (char === "\u0003") return finish(new CliError("Pairing cancelled.", { exitCode: 130 }));
        // Past the limit the rest is read and dropped up to Enter, so none of it is left for the shell to echo.
        if (tooLong) continue;
        if (char === "\u007f" || char === "\b") value = truncate(value, [...value].length - 1);
        else value += char;
        if (value.length > MAX_INPUT) tooLong = true;
      }
    };
    // The way back is in place before the terminal changes, so a signal at any moment restores it.
    // Restore the terminal before the handler that protects the paste for the rest of pairing.
    PROMPT_SIGNALS.forEach((signal) => process.prependListener(signal, onSignal));
    input.on("error", onError);
    try {
      // Echo goes off before the prompt shows, so nothing typed after it can be seen.
      input.setRawMode(true);
      process.stderr.write(question);
      input.setEncoding("utf8");
      input.on("data", onData);
      input.on("end", onEnd);
      input.resume();
    } catch {
      onError();
    }
  });
}
