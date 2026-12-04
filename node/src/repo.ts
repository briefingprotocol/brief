import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// The root of the git repository `dir` is in: the nearest directory, from it up, that holds `.git`
// (a directory, or a file in a worktree or a submodule). Undefined outside one. It reads the file
// system only, so the hooks can ask on every stop without starting git. The walk starts from the
// real path, so a symlink into a repository finds the repository the hooks and `brief when` (whose
// working directory is always real) agree on.
export function repositoryRootOf(dir: string): string | undefined {
  let start;
  try {
    start = realpathSync(dir);
  } catch {
    start = resolve(dir);
  }
  for (let at = start; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return undefined;
  }
}

// A line that says only this, in any case, in a repository's root BRIEFING.md turns Briefing Room
// off there: the hooks skip, `brief when` says not to use it, and the skill says not to send briefs.
// Not inside a fenced code block, where a team may show the line without meaning it.
const OPT_OUT = /^[ \t]*brief:[ \t]*off[ \t]*$/i;
export const OPT_OUT_LINE = "brief: off";
// A fence opens with three or more backticks or tildes, indented at most three spaces, and closes
// with at least as many of the same character and nothing else (CommonMark).
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function optsOut(text: string): boolean {
  let fence: string | undefined;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (fence) {
      const closing = CLOSING_FENCE.exec(line)?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = undefined;
      continue;
    }
    fence = FENCE.exec(line)?.[1];
    if (!fence && OPT_OUT.test(line)) return true;
  }
  return false;
}

// Whether the repository `dir` is in opts out. Its root only, never a directory above it.
export function optedOut(dir: string): boolean {
  const root = repositoryRootOf(dir);
  if (!root) return false;
  try {
    return optsOut(readFileSync(join(root, "BRIEFING.md"), "utf8"));
  } catch {
    return false;
  }
}
