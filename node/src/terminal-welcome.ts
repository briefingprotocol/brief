// pair's wait for the welcome brief's answer, on a terminal, and the outcome it then attaches.
import { constants } from "node:os";
import { Api } from "./api.ts";
import type { Brief } from "./brief.ts";
import { ApiError, CliError } from "./errors.ts";
import { log } from "./log.ts";
import { waitInTerminal } from "./terminal-wait.ts";
import { STILL_WAITING } from "./wait.ts";
import { welcomeOutcome } from "./welcome.ts";

// How long `pair` waits for the answer: the person is at the terminal with the device in hand.
const ANSWER_SECONDS = 600;

const STOPPED = "Stopped waiting. The welcome brief is on your device; answer it anytime.";

/**
 * On a terminal, after the welcome brief is stored: waits up to ten minutes for the answer and
 * attaches an outcome, as `wait` and `done` do. Pairing has already worked, so nothing here fails
 * `pair`: Ctrl-C and the ten minutes exit 0, and any other failure is a warning.
 */
export async function closeWelcome(api: Api, id: string): Promise<void> {
  const onStop = (signal: NodeJS.Signals) => {
    log("wait stopped", { id, signal });
    process.stdout.write(`\n${STOPPED}\n`);
    // The credential is in memory, so SIGQUIT leaves no core: it exits with the status a death by SIGQUIT gives.
    process.exit(signal === "SIGQUIT" ? 128 + constants.signals.SIGQUIT : 0);
  };
  // Ahead of waitInTerminal's handler (terminal-wait.ts), which would end the process by the signal,
  // and of pairing by QR code's SIGQUIT handler, which would say the welcome brief may not have been
  // sent. And before the line that offers Ctrl-C, so a Ctrl-C as soon as it shows is handled.
  const stops = ["SIGINT", "SIGQUIT"] as const;
  stops.forEach((signal) => process.prependListener(signal, onStop));
  console.log("Waiting for your answer...\n(Ctrl-C to stop waiting; this computer stays paired either way.)");
  let answered: Brief;
  try {
    answered = await waitInTerminal(api, id, { timeoutSeconds: ANSWER_SECONDS });
  } catch (err) {
    if (err instanceof CliError && err.exitCode === STILL_WAITING) {
      console.log(STOPPED);
    } else {
      // A timeout with the server unreachable at the end was logged by the wait itself.
      if (!(err instanceof CliError && err.logged)) log("wait error", { id, ...kindOf(err) });
      console.error(`Warning: stopped waiting for the welcome brief's answer: ${whyFailed(err)}`);
    }
    return;
  } finally {
    stops.forEach((signal) => process.off(signal, onStop));
  }
  // Nothing cancels a welcome brief, but a lying server could say so.
  if (!answered.response) return;
  // "An answer", not "your answer": whoever scanned the code first, if it wasn't the person at this
  // terminal, has the welcome brief and may have answered it (spec/pairing.md, No computer check code).
  console.log("Got an answer to the welcome brief. Agents on this computer can now send briefs.");
  // KNOWN ISSUE: from here the wait's handlers are gone, so Ctrl-C while the outcome is attached ends
  // pair by the signal (and SIGQUIT, after a QR code, says the welcome brief may not have been sent).
  // The computer is paired and the answer was read; only the outcome is lost, so the phone never shows
  // that the answer reached the computer. Only the person can cause it, in the second or two it takes.
  try {
    // A fresh Api: the wait's deadline would cut these requests short.
    const fresh = new Api(api.server, api.credential);
    const { opened } = await fresh.openBrief(id);
    await fresh.attachOutcome(id, welcomeOutcome(answered.response), opened);
    log("done", { id });
  } catch (err) {
    log("done error", { id, ...kindOf(err) });
    console.error(`Warning: could not record the welcome brief's outcome: ${whyFailed(err)}`);
  }
}

// Why the wait or the outcome failed, for the person who has just paired (refusal.ts's sentences for
// these statuses are for an agent). pair never runs with BRIEFING_TOKEN, so the credential is this computer's.
function whyFailed(err: unknown): string {
  const message = (err as Error).message;
  // The wait's own ending when the server could not be reached at the end of the ten minutes.
  if (err instanceof CliError && err.lastFailure) {
    return `gave up after ${ANSWER_SECONDS / 60} minutes, and the server could not be reached at the end. The welcome brief is on your device; answer it anytime.`;
  }
  if (!(err instanceof ApiError)) return message;
  if (err.status === 401) {
    return "the server didn't accept this computer's credential (it may have been removed or replaced in the Briefing Room app). Run brief pair again.";
  }
  if (err.status === 403) {
    return "the server refused this computer's credential (403). It may have been removed or replaced in the Briefing Room app: run brief pair again.";
  }
  // A credential the server accepted, so the computer is paired: only the brief is gone.
  if (err.status === 404) return "the server no longer has it (404). This computer is still paired.";
  if (err.status >= 300 && err.status < 400) return message.charAt(0).toLowerCase() + message.slice(1);
  if (err.status === 0) return "the server could not be reached.";
  return `the server answered ${err.status}.`;
}

// What the log keeps of a failure here: its kind, the status and code for a request, never its text.
function kindOf(err: unknown): Record<string, string | number | undefined> {
  if (err instanceof ApiError) return { kind: "api", status: err.status || "unreachable", code: err.code };
  return { kind: err instanceof CliError ? "cli" : "unexpected" };
}
