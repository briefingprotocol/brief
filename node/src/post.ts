import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { Api } from "./api.ts";
import type { Brief } from "./brief.ts";
import { MAX_IMAGE_BYTES } from "./crypto.ts";
import { runChild } from "./child.ts";
import { CliError } from "./errors.ts";
import { truncate } from "./text.ts";
import { TEXT } from "./plaintext.ts";
import { sendBrief as send, type ImageSource } from "./send.ts";

export type { BriefPoster } from "./send.ts";

const MAX_LABEL = TEXT.origin.max;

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

/** The image files of a brief, by paths relative to `dir`. */
export function imagesIn(dir: string): ImageSource {
  return { locate: (path) => resolve(dir, path), read: readImageFile };
}

/** `sendBrief` (send.ts) with the image paths read as files relative to `images`. */
export function sendBrief(api: Parameters<typeof send>[0], input: unknown, images: string | ImageSource): Promise<Brief> {
  return send(api, input, typeof images === "string" ? imagesIn(images) : images);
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
