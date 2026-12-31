// The welcome brief `brief pair` posts once it has saved the credential (cli/README.md, Commands,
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


// The demo images, one a point, each showing the swipe its point teaches, served by the Briefing Room
// server rather than shipped in the CLI. Only these bytes are used, so a server can't put a picture of
// its own into a brief this computer seals: to change an image, change the server's file, its copy in
// test/ and its hash here together (a test holds them to each other). `file` is also the image's path
// in the brief: its bytes are given to sendBrief from memory, never from a file.
const DEMO_IMAGES = [
  {
    file: "swipe-right.png",
    sha256: "cb29d01ea6b56cf5dbbf0e81ddfb35e6fbee88e190363d581bfa281f1de65a72",
    caption: "A point card swiped right",
  },
  { file: "swipe-left.png", sha256: "c6115961f9b6ccb462ba548b612331fb1d6380ea847a736a5bd9194edb683e61", caption: "A point card swiped left" },
  { file: "swipe-down.png", sha256: "6ed7e0797189a33c94908cfe334ff3ee8922c5f9672631b87da89387140fe49e", caption: "A point card swiped down" },
];
// Well over an image's size, so a server can't make the CLI read much before the hash refuses it.
const DEMO_IMAGE_CAP = 512 * 1024;
// The three fetches together get 10 s, and the fetches and the uploads together 15 s: past that the
// brief goes without.
const DEMO_IMAGES_FETCH_MS = 10_000;
const DEMO_IMAGES_MS = 15_000;

// Checked against the app. The cover and the review share the title (the review shows no body), so
// it is "Swipe right to continue", which holds on both; the cover's body says to drag the review
// "all the way", since the app sends by distance alone, never on a flick. Each point teaches one swipe, and a swipe right
// accepts it: the first two have one recommended option (the second has another, so it shows a
// choice), and the third is a `many` point with two of its three recommended, so it shows that more
// than one can be ticked. Names no computer: the CLI never learns the name the environment was given
// in the app.
export function welcomeBrief(withImages: boolean) {
  const images = (point: number) =>
    withImages ? [{ path: DEMO_IMAGES[point].file, caption: DEMO_IMAGES[point].caption }] : [];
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
          `Swipe right to accept and move on${withImages ? ", as shown in the Approved picture" : ""}. ` +
          "Tapping the option only ticks it; swiping is what moves on.",
        images: images(0),
        options: [{ label: "Swiped right to accept", recommended: true }],
      },
      {
        title: "Put a point aside for later",
        tag: "Swipe left",
        body: "Swipe left for Later to set this aside. When the review shows Continue, swipe right to bring it back, then swipe right to accept.",
        images: images(1),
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
        images: images(2),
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
 * Posts the welcome brief, with its demo images when the server serves exactly them. The images go
 * together or not at all: when one is missing, or an upload fails or runs past DEMO_IMAGES_MS, the
 * brief goes without any. They are a nicety, the brief is not.
 */
export async function sendWelcome(api: Api): Promise<{ brief: Brief; image: boolean }> {
  const started = Date.now();
  const images = await fetchDemoImages(api.server);
  if (images) {
    // An Api of its own, so the deadline bounds the images' uploads and not the brief.
    const uploader = new Api(api.server, api.credential);
    uploader.deadline = started + DEMO_IMAGES_MS;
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
      return { brief: await sendBrief(poster, welcomeBrief(true), imagesInMemory(images)), image: true };
    } catch (err) {
      if (!uploadFailed) throw err;
    }
  }
  return { brief: await sendBrief(api, welcomeBrief(false), imagesInMemory(new Map())), image: false };
}

// Plain GETs of public files, one after another, with no token, no redirect followed, one time limit
// for them all and a cap on each. The first that isn't exactly its bytes ends it: there are no images.
async function fetchDemoImages(server: ApiAddress): Promise<Map<string, Buffer> | undefined> {
  const signal = AbortSignal.timeout(DEMO_IMAGES_FETCH_MS);
  const images = new Map<string, Buffer>();
  try {
    for (const { file, sha256: expected } of DEMO_IMAGES) {
      const res = await fetch(`${server.url}/welcome/${file}`, { redirect: "manual", signal });
      if (res.status !== 200) {
        void res.body?.cancel().catch(() => {});
        return undefined;
      }
      const bytes = await readCapped(res, DEMO_IMAGE_CAP);
      if (!bytes || sha256(bytes).toString("hex") !== expected) return undefined;
      images.set(file, bytes);
    }
    return images;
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
