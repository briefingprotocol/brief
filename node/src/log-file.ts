import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "./state.ts";
import { truncate } from "./text.ts";

// A local log of what the CLI decided and did, so "why didn't that brief reach
// my phone?" has an answer. One line per event:
//
//   <ISO time> <session> <pid> <event> key=value ...
//
// Callers log ids, counts, status codes, durations, reasons and our own error
// messages; never a credential, a token, a secret, a key id, an environment's
// name, or anything the agent or the user wrote (an error that quotes its input
// logs CliError.logMessage instead). Values still pass through clean() in case
// one slips through.
//
// Logging must never change what a command prints or how it exits: every
// failure here is swallowed, and nothing goes to stdout or stderr, which agents
// read (the Stop hook's stderr is its wake message).
//
// Commands log through log.ts, which main.ts points here; code a browser runs logs nowhere.
import type { LogFields } from "./log.ts";

// One old file beside the current one, so the log never grows past ~2 MB.
const MAX_BYTES = 1024 * 1024;
const MAX_VALUE = 300;

// The hooks learn the session from their input; other commands from the variable
// Claude Code sets for the commands its Bash tool runs.
let sessionId: string | undefined;

export function logSession(id: string): void {
  sessionId = id;
}

// Credentials (bpk1_), server tokens (bpa_ for environments, bpp_ for phones) and URL
// passwords, wherever they appear.
function clean(value: string): string {
  const cleaned = value
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1<redacted>@")
    .replace(/(?:bpk1|bp[ap])_[A-Za-z0-9_-]*/g, "<redacted>");
  return truncate(cleaned, MAX_VALUE);
}

function format(value: string | number | boolean): string {
  const text = clean(String(value));
  return text === "" || /[\s"=\\]/.test(text) ? JSON.stringify(text) : text;
}

export function writeLogLine(event: string, fields: LogFields): void {
  try {
    const session = truncate(sessionId || process.env.CLAUDE_CODE_SESSION_ID || "-", 8);
    const pairs = Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => ` ${key}=${format(value!)}`);
    const line = `${new Date().toISOString()} ${format(session)} ${process.pid} ${event}${pairs.join("")}\n`;

    // No state directory (a relative HOME): nothing is logged.
    const dir = stateDir();
    if (dir === undefined) return;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, "brief.log");
    // Not atomic: two processes rotating at once can lose the older file, which is acceptable for a log.
    if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) renameSync(path, `${path}.1`);
    appendFileSync(path, line, { mode: 0o600 });
  } catch {
    // A read-only HOME or a full disk: the command carries on unlogged.
  }
}
