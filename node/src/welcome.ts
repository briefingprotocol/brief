// The welcome brief `brief pair` posts once it has saved the credential (spec/clients.md, An agent-side client,
// `pair --token` and Saving): a tutorial of the swipes, posted by both ways of pairing, which then
// waits on a terminal for the answer and attaches an outcome (terminal-welcome.ts), so the person
// sees the loop close. Nothing here needs a terminal or a file, so a browser posts the same brief.
import { Api, readCapped } from "./api.ts";
import type { Brief, BriefResponse } from "./brief.ts";
import { sha256 } from "./crypto.ts";
import type { ApiAddress } from "./server.ts";
import { imagesInMemory, sendBrief, type BriefPoster } from "./send.ts";
import { scalarLength, truncate } from "./text.ts";
import { checkOutcomeText } from "./validate.ts";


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
      const images = imagesInMemory(new Map([[DEMO_IMAGE_PATH_IN_BRIEF, image]]));
      return { brief: await sendBrief(poster, welcomeBrief(DEMO_IMAGE_PATH_IN_BRIEF), images), image: true };
    } catch (err) {
      if (!uploadFailed) throw err;
    }
  }
  return { brief: await sendBrief(api, welcomeBrief(), imagesInMemory(new Map())), image: false };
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
    if (!bytes || sha256(bytes).toString("hex") !== DEMO_IMAGE_SHA256) return undefined;
    return bytes;
  } catch {
    return undefined;
  }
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
