// The welcome brief `brief pair` posts once it has saved the credential (spec/clients.md, An agent-side client,
// `pair --token` and Saving): a tutorial of the swipes, posted by both ways of pairing, which then
// waits on a terminal for the answer and attaches an outcome, so the person sees the loop close.
import { createHash } from "node:crypto";
import { constants } from "node:os";
import { Api, readCapped } from "./api.ts";
import type { Brief, BriefResponse } from "./brief.ts";
import type { ApiAddress } from "./config.ts";
import { ApiError, CliError } from "./errors.ts";
import { log } from "./log.ts";
import { sendBrief, type BriefPoster } from "./post.ts";
import { scalarLength, truncate } from "./text.ts";
import { checkOutcomeText } from "./validate.ts";
import { STILL_WAITING, waitForAnswer } from "./wait.ts";

// The demo image on the first point, served by the Briefing Room server rather than shipped in the
// CLI. Only these bytes are used, so a server can't put a picture of its own into a brief this
// computer seals: to change the image, change the server's file, test/swipe-right.png and this hash
// together (a test holds them to each other).
const DEMO_IMAGE_PATH = "/welcome/swipe-right.png";
const DEMO_IMAGE_SHA256 = "cb29d01ea6b56cf5dbbf0e81ddfb35e6fbee88e190363d581bfa281f1de65a72";
// Well over the image's size, so a server can't make the CLI read much before the hash refuses it.
const DEMO_IMAGE_CAP = 512 * 1024;
// The fetch gets 10 s, and the fetch and the upload together 15 s: past that the brief goes without.
const DEMO_IMAGE_FETCH_MS = 10_000;
const DEMO_IMAGE_MS = 15_000;
// The image's path in the brief: its bytes are given to sendBrief from memory, never from a file.
const DEMO_IMAGE_PATH_IN_BRIEF = "swipe-right.png";

// How long `pair` waits for the answer: the person is at the terminal with the device in hand.
const ANSWER_SECONDS = 600;

const STOPPED = "Stopped waiting. The welcome brief is on your device; answer it anytime.";

// Checked against the app. The cover and the review share the title (the review shows no body), so
// it is "Swipe right to continue", which holds on both; the cover's body says to drag the review
// "all the way", since the app sends by distance alone, never on a flick. Each point teaches one swipe, and a swipe right
// accepts it: the first two have one recommended option (the second has another, so it shows a
// choice), and the third is a `many` point with two of its three recommended, so it shows that more
// than one can be ticked. Names no computer: the CLI never learns the name the environment was given
// in the app.
export function welcomeBrief(image?: string) {
  return {
    title: "Swipe right to continue",
    body:
      "Tap this card, or swipe right, to get to the points. When all three are decided, this card comes back; " +
      "drag it all the way right, or hold **Send**, to send.\n\nThis is just practice. All this computer does is read your answer.",
    agent: "Briefing Room",
    points: [
      {
        title: "Accept the recommendation",
        tag: "Swipe right",
        body:
          `Swipe right to accept and move on${image ? ", as shown in the Approved picture" : ""}. ` +
          "Tapping the option only ticks it; swiping is what moves on.",
        images: image ? [{ path: image, caption: "A point card swiped right" }] : [],
        options: [{ label: "Swiped right to accept", recommended: true }],
      },
      {
        title: "Put a point aside for later",
        tag: "Swipe left",
        body: "Swipe left for Later to set this aside. When the review shows Continue, swipe right to bring it back, then swipe right to accept.",
        options: [
          { label: "Tried Later, then accepted", recommended: true },
          { label: "Accepted without trying Later" },
        ],
      },
      {
        title: "Go back up to the brief",
        tag: "Swipe down",
        body:
          "Swipe down to go back up to the brief card. Swipe right on Continue for the next open point, which may be this one or one you set aside. " +
          "You can tick more than one option here; a swipe right accepts the recommended ones.",
        select: "many",
        options: [
          { label: "Went back up to the brief", recommended: true },
          { label: "Came back with Continue", recommended: true },
          { label: "Ticked this one too" },
        ],
      },
    ],
  };
}

/**
 * Posts the welcome brief, with the demo image when the server serves exactly it. Without it, or when
 * its upload fails or runs past DEMO_IMAGE_MS, the brief goes without the image: the image is a
 * nicety, the brief is not.
 */
export async function sendWelcome(api: Api): Promise<{ brief: Brief; image: boolean }> {
  const started = Date.now();
  const image = await fetchDemoImage(api.server);
  if (image) {
    // An Api of its own, so the deadline bounds the image's upload and not the brief.
    const uploader = new Api(api.server, api.credential);
    uploader.deadline = started + DEMO_IMAGE_MS;
    let uploadFailed = false;
    const poster: BriefPoster = {
      server: api.server,
      credential: api.credential,
      storeBrief: (...args) => api.storeBrief(...args),
      uploadRecord: async (briefId, record) => {
        try {
          return await uploader.uploadRecord(briefId, record);
        } catch (err) {
          uploadFailed = true;
          throw err;
        }
      },
    };
    try {
      const images = new Map([[DEMO_IMAGE_PATH_IN_BRIEF, image]]);
      return { brief: await sendBrief(poster, welcomeBrief(DEMO_IMAGE_PATH_IN_BRIEF), images), image: true };
    } catch (err) {
      if (!uploadFailed) throw err;
    }
  }
  return { brief: await sendBrief(api, welcomeBrief(), new Map()), image: false };
}

// A plain GET of a public file, with no token, no redirect followed, a time limit and a cap; anything
// but those exact bytes is no image.
async function fetchDemoImage(server: ApiAddress): Promise<Buffer | undefined> {
  try {
    const res = await fetch(`${server.url}${DEMO_IMAGE_PATH}`, { redirect: "manual", signal: AbortSignal.timeout(DEMO_IMAGE_FETCH_MS) });
    if (res.status !== 200) {
      void res.body?.cancel().catch(() => {});
      return undefined;
    }
    const bytes = await readCapped(res, DEMO_IMAGE_CAP);
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== DEMO_IMAGE_SHA256) return undefined;
    return bytes;
  } catch {
    return undefined;
  }
}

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
  // Ahead of waitForAnswer's handler, which would end the process by the signal, and of pairing by QR
  // code's SIGQUIT handler, which would say the welcome brief may not have been sent. And before the
  // line that offers Ctrl-C, so a Ctrl-C as soon as it shows is handled.
  const stops = ["SIGINT", "SIGQUIT"] as const;
  stops.forEach((signal) => process.prependListener(signal, onStop));
  console.log("Waiting for your answer...\n(Ctrl-C to stop waiting; this computer stays paired either way.)");
  let answered: Brief;
  try {
    answered = await waitForAnswer(api, id, { timeoutSeconds: ANSWER_SECONDS });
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

// The note quoted in the outcome is cut to this many scalars.
const QUOTED = 100;

/** What `pair` reports on the welcome brief: the answers change nothing, so it claims nothing. */
export function welcomeOutcome(response: BriefResponse): string {
  const sentences = [
    "Your answer reached this computer, and it's all set up.",
    "Agents on this computer can now send briefs like this one, and you'll answer them the same way.",
  ];
  const note = [...response.points.map((point) => point.note), response.note].find((text) => text.trim());
  if (note) {
    const flat = note.trim().replace(/\s+/g, " ");
    const quoted = scalarLength(flat) > QUOTED ? `${truncate(flat, QUOTED).trimEnd()}…` : flat;
    sentences.push(`Your note reached it too: “${quoted}”.`);
  }
  return checkOutcomeText(sentences.join(" "));
}
