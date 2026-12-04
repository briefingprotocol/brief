import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { MalformedReply, assemble, type Api } from "./api.ts";
import type { Brief, Content, Image } from "./brief.ts";
import { MAX_IMAGE_BYTES, RECORD_CAPS, briefKeys, newBriefId, recordHash, sealBrief, sealImage } from "./crypto.ts";
import { runChild } from "./child.ts";
import { ApiError, CliError } from "./errors.ts";
import { inspectImage } from "./image.ts";
import { truncate } from "./text.ts";
import { TEXT, pixelsWithin, type ImageType } from "./plaintext.ts";
import { checkBrief, specFor, type BriefDraft } from "./validate.ts";

const MAX_LABEL = TEXT.origin.max;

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

// Reads a brief file (or stdin for "-"), fills repo, branch and agent where the file leaves them out,
// and sends it. A value the file gives, whatever it is, goes to the checks as it is. The agent is
// --agent, then the file's, then BRIEFING_AGENT, then "Claude Code" inside Claude Code.
export async function post(api: Api, source: string, flags: { agent?: string }): Promise<Brief> {
  const { brief, baseDir } = readBrief(source);
  const missing = (field: string) => !Object.hasOwn(brief, field);
  if (missing("repo") || missing("branch")) {
    // Truncated because a long branch name must not make every post fail.
    const git = gitInfo();
    if (missing("repo") && git.repo) brief.repo = truncate(git.repo, MAX_LABEL);
    if (missing("branch") && git.branch) brief.branch = truncate(git.branch, MAX_LABEL);
  }
  if (flags.agent !== undefined) brief.agent = flags.agent;
  else if (missing("agent")) {
    const agent = process.env.BRIEFING_AGENT || (process.env.CLAUDECODE ? "Claude Code" : undefined);
    if (agent !== undefined) brief.agent = agent;
  }
  return sendBrief(api, brief, baseDir);
}

/**
 * What `sendBrief` needs of the server, and nothing more: the CLI's `Api`, or another caller's
 * stand-in that stores the same records without HTTP.
 */
export type BriefPoster = Pick<Api, "server" | "credential" | "uploadRecord" | "storeBrief"> & Partial<Pick<Api, "environmentName">>;

/**
 * Where a brief's image paths are read: files, relative to a directory, or bytes already in memory by
 * path, for `pair`'s welcome brief, whose demo image never touches the disk.
 */
export type ImageSource = string | ReadonlyMap<string, Buffer>;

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
  const record = await sealBrief(api.credential, id, content);
  // No brief within the Limits seals to more than about 4.04 million bytes, so this is a guard on
  // the limits rather than something a brief is expected to reach.
  if (record.length > RECORD_CAPS.brief) {
    throw new CliError("The brief is over the server's limit of 4 MiB once encrypted. Shorten its text.");
  }
  return assemble(id, await api.storeBrief(id, record, content.spec), content, api.environmentName);
}

function readBrief(source: string): { brief: Record<string, unknown>; baseDir: string } {
  const fromStdin = source === "-";
  const name = fromStdin ? "stdin" : source;
  let text: string;
  try {
    text = readFileSync(fromStdin ? 0 : source, "utf8");
  } catch {
    throw new CliError(`Can't read the brief file ${source}.`, { logMessage: "Can't read the brief file." });
  }
  let brief: unknown;
  try {
    brief = JSON.parse(text);
  } catch (err) {
    throw new CliError(`The brief in ${name} is not valid JSON: ${(err as Error).message}`, {
      logMessage: "The brief is not valid JSON.",
    });
  }
  if (typeof brief !== "object" || brief === null || Array.isArray(brief)) {
    throw new CliError(`The brief in ${name} must be a JSON object. See: brief post --help`, {
      logMessage: "The brief is not a JSON object.",
    });
  }
  return { brief: brief as Record<string, unknown>, baseDir: fromStdin ? process.cwd() : dirname(resolve(source)) };
}

// Every file is checked before anything is sent, so a typo doesn't leave orphan uploads. One at a
// time, keeping only what the content needs and the file's hash.
function checkImages(draft: BriefDraft, source: ImageSource): CheckedImage[] {
  return draft.points.flatMap((point, p) =>
    point.images.map(({ path }, i) => {
      const field = `points[${p}].images[${i}]`;
      const file = typeof source === "string" ? resolve(source, path) : path;
      const read = readImage(source, file);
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
      return { field, path, file, size: read.length, sha256: sha256(read), ...image };
    }),
  );
}

// The file again, as it is sealed: refused if it is no longer the file that was checked.
function readCheckedImage(image: CheckedImage, source: ImageSource): Buffer {
  const bytes = readImage(source, image.file);
  if (typeof bytes === "string" || bytes.length !== image.size || sha256(bytes) !== image.sha256) {
    throw new CliError(`\`${image.field}.path\` is ${image.path}, which changed while the brief was being sent. Post it again.`, {
      logMessage: `\`${image.field}.path\` changed while the brief was being sent.`,
    });
  }
  return bytes;
}

function readImage(source: ImageSource, file: string): Buffer | "missing" | "not a file" {
  return typeof source === "string" ? readImageFile(file) : (source.get(file) ?? "missing");
}

// An image file's bytes, never more than the limit and one byte, so a file over it is seen to be
// without being read whole. It is opened without blocking and must be a regular file, so a FIFO or
// a device in its place can't stall the post.
function readImageFile(file: string): Buffer | "missing" | "not a file" {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return "missing";
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return "not a file";
    const buffer = Buffer.alloc(Math.min(stat.size, MAX_IMAGE_BYTES) + 1);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, null);
      if (n === 0) break;
      length += n;
    }
    return buffer.subarray(0, length);
  } catch {
    return "not a file";
  } finally {
    closeSync(fd);
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function gitInfo(): { repo?: string; branch?: string } {
  const git = (...args: string[]) => {
    try {
      return runChild("git", args).trim() || undefined;
    } catch {
      return undefined;
    }
  };
  // The origin's name survives worktrees and odd checkout folder names; the
  // top-level folder is the fallback for repos without a remote.
  const remote = git("remote", "get-url", "origin");
  const top = git("rev-parse", "--show-toplevel");
  const repo = remote ? basename(remote).replace(/\.git$/, "") : top ? basename(top) : undefined;
  const branch = git("symbolic-ref", "--short", "-q", "HEAD");
  return { repo, branch };
}
