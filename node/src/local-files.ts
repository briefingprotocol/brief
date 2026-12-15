import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { CliError } from "./errors.ts";

// Where the CLI keeps its files on this computer, the config file and the state directory, and how
// it writes them.

/**
 * Whether `dir` names the same place from any directory a command runs in, and on Windows from any
 * drive: there `\Users\alex` is absolute to isAbsolute() but on the current drive, and `C:Users` is
 * relative to C:'s current directory, so only a drive with its root (`C:\`, `C:/`) or a share on a
 * server (`\\server\share`, either slash) counts, as in the native CLI (config::fully_qualified). A
 * path that isn't could be a directory whose files someone else put there. A server without its
 * share would put the config file in that server's `.config` share, and the `\\?\` and `\\.\` forms
 * have spellings that do the same (`\\?\UNC\server\.`), so neither is taken: `.`, `..` and `?` are
 * never a server or a share.
 */
export function fullyQualified(dir: string, paths: path.PlatformPath = path): boolean {
  if (paths.sep !== "\\") return paths.isAbsolute(dir);
  if (/^[A-Za-z]:[\\/]/.test(dir)) return true;
  const unc = /^[\\/]{2}([^\\/]+)[\\/]([^\\/]+)/.exec(dir);
  return unc !== null && unc.slice(1).every((part) => ![".", "..", "?"].includes(part));
}

/** The home directory (HOME, or USERPROFILE on Windows), or undefined where it isn't fully qualified. */
export function homeDir(): string | undefined {
  let dir: string;
  try {
    dir = homedir();
  } catch {
    return undefined;
  }
  return fullyQualified(dir) ? dir : undefined;
}

/** The home directory; throws where there is none to use. */
export function requireHome(): string {
  const dir = homeDir();
  if (dir === undefined) throw new CliError("Could not determine the home directory. Set HOME to its absolute path.");
  return dir;
}

/**
 * Writes `text` as the file at `file`, never through whatever is at a name beside it and never
 * readable by anyone else, not even for a moment: a new file with a random name is created at mode
 * 600, only where nothing is (so never through a link put there), and renamed over the old one,
 * which replaces a link at `file` rather than following it.
 */
export function writePrivately(file: string, text: string): void {
  // KNOWN ISSUE: on Windows the mode sets no ACL. The file inherits its folder's, under the profile
  // folder, which Windows makes owner-only; a profile an administrator opened to other users would
  // let them read the config file and its credential.
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  // Only a file this call created is removed: one already at the name (EEXIST) is someone else's.
  const fd = openSync(temporary, "wx", 0o600);
  let renamed = false;
  try {
    try {
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, file);
    renamed = true;
  } finally {
    if (!renamed) rmSync(temporary, { force: true });
  }
}

// The state files are a few dozen bytes: a bigger one is none that brief wrote.
const MAX_STATE_FILE = 4 * 1024;

/**
 * The text of one of the state files (the update check's, the notice's, a session record), or
 * undefined unless a regular file of at most 4 KiB is there, as when none is. It is opened without
 * blocking and checked once open, so a FIFO put at its name can't stall the command, and nothing can
 * be swapped in between a check and the open. Windows has no FIFOs, nor the flag.
 */
export function readStateFile(file: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    return undefined;
  }
  try {
    if (!fstatSync(fd).isFile()) return undefined;
    const buffer = Buffer.alloc(MAX_STATE_FILE + 1);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, null);
      if (n === 0) break;
      length += n;
    }
    return length > MAX_STATE_FILE ? undefined : buffer.toString("utf8", 0, length);
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}
