// Checking, encrypting and storing a brief, wherever its images come from: files for `brief post`
// (post.ts), bytes in memory for the welcome brief. Nothing here touches a file or the terminal, so a
// browser sends the welcome brief with this same code.
import { MalformedReply, assemble, type Api } from "./api.ts";
import type { Brief, Content, Image } from "./brief.ts";
import { WRITES } from "./changelog.ts";
import { MAX_IMAGE_BYTES, RECORD_CAPS, briefKeys, newBriefId, recordHash, sealBrief, sealImage, sha256 } from "./crypto.ts";
import { ApiError, CliError } from "./errors.ts";
import { inspectImage } from "./image.ts";
import { pixelsWithin, type ImageType } from "./plaintext.ts";
import { checkBrief, specFor, type BriefDraft } from "./validate.ts";

// What is kept of an image file between its check and its sealing: not its bytes, which are read
// again then, so a brief with many large images is never all in memory at once.
interface CheckedImage {
  field: string;
  path: string;
  file: string;
  size: number;
  sha256: string;
  type: ImageType;
  width: number;
  height: number;
}

/**
 * What `sendBrief` needs of the server, and nothing more: the CLI's `Api`, or another caller's
 * stand-in that stores the same records without HTTP.
 */
export type BriefPoster = Pick<Api, "server" | "credential" | "uploadRecord" | "storeBrief"> & Partial<Pick<Api, "environmentName">>;

/** Where a brief's image paths are read. */
export interface ImageSource {
  /** What a path names: a file's absolute path, or the path itself. Messages quote it. */
  locate(path: string): string;
  /** The bytes of what `locate` named, never more than the limit and one byte. */
  read(file: string): Buffer | "missing" | "not a file";
}

/** Images held in memory by path, for `pair`'s welcome brief, whose demo image never touches a disk. */
export function imagesInMemory(images: ReadonlyMap<string, Buffer>): ImageSource {
  return { locate: (path) => path, read: (path) => images.get(path) ?? "missing" };
}

/**
 * Checks, encrypts and stores a brief, in the spec's order: every rule and every image file is
 * checked and the brief id made before any request; then each image is sealed and uploaded, the
 * content is sealed into the brief record, and the record is stored under the id. `pair`'s welcome
 * brief comes through here too.
 */
export async function sendBrief(api: BriefPoster, input: unknown, images: ImageSource): Promise<Brief> {
  const draft = checkBrief(input);
  const checked = checkImages(draft, images);
  const id = newBriefId();
  const keys = briefKeys(api.credential, id);

  const uploaded = new Map<string, Image>();
  // Each image is its own upload: two listing one would leave one of them unreadable on the phone.
  const uploads = new Set<string>();
  for (const image of checked) {
    const record = sealImage(keys, readCheckedImage(image, images));
    let upload: string;
    try {
      upload = await api.uploadRecord(id, record);
      if (uploads.has(upload)) throw new MalformedReply(api.server);
      uploads.add(upload);
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401) {
        throw new ApiError(`Uploading ${image.path} (\`${image.field}\`) failed: ${err.message}`, err.status, {
          code: err.code,
          logMessage: [`Uploading \`${image.field}\` failed.`, err.logMessage].filter(Boolean).join(" "),
        });
      }
      throw err;
    }
    const { type, width, height, size } = image;
    uploaded.set(image.field, { id: upload, sha256: recordHash(record).toString("hex"), type, width, height, bytes: size, caption: "" });
  }

  const content: Content = {
    spec: specFor(draft),
    title: draft.title,
    body: draft.body,
    repo: draft.repo,
    branch: draft.branch,
    agent: draft.agent,
    points: draft.points.map((point, p) => ({
      ...point,
      images: point.images.map((image, i) => ({ ...uploaded.get(`points[${p}].images[${i}]`)!, caption: image.caption })),
    })),
  };
  // The date is the record's alone: the brief object has none (spec/format.md, The brief).
  const { spec, ...rest } = content;
  const record = await sealBrief(api.credential, id, { spec, protocol: WRITES, ...rest });
  // No brief within the Limits seals to more than about 4.04 million bytes, so this is a guard on
  // the limits rather than something a brief is expected to reach.
  if (record.length > RECORD_CAPS.brief) {
    throw new CliError("The brief is over the server's limit of 4 MiB once encrypted. Shorten its text.");
  }
  return assemble(id, await api.storeBrief(id, record, content.spec), content, api.environmentName);
}

// Every file is checked before anything is sent, so a typo doesn't leave orphan uploads. One at a
// time, keeping only what the content needs and the file's hash.
function checkImages(draft: BriefDraft, source: ImageSource): CheckedImage[] {
  return draft.points.flatMap((point, p) =>
    point.images.map(({ path }, i) => {
      const field = `points[${p}].images[${i}]`;
      const file = source.locate(path);
      const read = source.read(file);
      if (read === "missing" || read === "not a file") {
        const what = read === "missing" ? "does not exist" : "is not a regular file";
        throw new CliError(`\`${field}.path\` is ${path}, which ${what} (looked for ${file}).`, {
          logMessage: `\`${field}.path\` ${what}.`,
        });
      }
      if (read.length > MAX_IMAGE_BYTES) {
        throw new CliError(`\`${field}.path\` is ${path}, which is over 10 MB, the limit.`, {
          logMessage: `\`${field}.path\` is over 10 MB.`,
        });
      }
      const image = inspectImage(read);
      if (!image) {
        throw new CliError(`\`${field}.path\` is ${path}, which is not a PNG, JPEG, WebP or GIF image.`, {
          logMessage: `\`${field}.path\` is not a PNG, JPEG, WebP or GIF image.`,
        });
      }
      // Counted from the dimensions the file reports, so nothing that expands enormously is sent.
      if (!pixelsWithin(image.width, image.height)) {
        throw new CliError(`\`${field}.path\` is ${path}, which is over 50,000,000 pixels, the limit.`, {
          logMessage: `\`${field}.path\` is over 50,000,000 pixels.`,
        });
      }
      return { field, path, file, size: read.length, sha256: sha256(read).toString("hex"), ...image };
    }),
  );
}

// The file again, as it is sealed: refused if it is no longer the file that was checked.
function readCheckedImage(image: CheckedImage, source: ImageSource): Buffer {
  const bytes = source.read(image.file);
  if (typeof bytes === "string" || bytes.length !== image.size || sha256(bytes).toString("hex") !== image.sha256) {
    throw new CliError(`\`${image.field}.path\` is ${image.path}, which changed while the brief was being sent. Post it again.`, {
      logMessage: `\`${image.field}.path\` changed while the brief was being sent.`,
    });
  }
  return bytes;
}
