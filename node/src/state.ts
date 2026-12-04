import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runChild } from "./child.ts";

// One small record per Claude Code session, shared by the hooks and
// `brief delay`. It lives under the user's state directory, never in a
// repository, and every reader treats a missing or broken record as empty.
export interface SessionRecord {
  // The Briefing Room hooks have run in this session, so they own the wait.
  hooksActive?: boolean;
  // When the user last wrote (from the UserPromptSubmit hook) or answered a
  // brief this session read.
  promptAt?: number;
  // The Stop hook's pending wait, and a token that says which wait is current.
  waitPid?: number;
  waitToken?: string;
  // When the pending wait began and when it wakes the agent; a stop that
  // replaces it keeps both, so the user gets the delay from the first.
  waitStartedAt?: number;
  waitUntil?: number;
  // An agent-started `brief delay` timer, so a prompt can stop it.
  delayPid?: number;
  // `brief delay` asked for a wait at the end of this turn; the next stop takes it.
  waitingSince?: number;
  // When the hook last woke the agent; at most one wake per user message.
  wokeAt?: number;
  // When the session last posted a brief or waited on one, and a
  // `brief post --wait` or `brief wait` running in it: a wait that wakes stays
  // quiet for either, since a brief is already out.
  briefOutAt?: number;
  briefPid?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// What Briefing Room keeps on this computer besides its configuration: the
// session records and the log (src/log.ts).
export function stateDir(): string {
  const base = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(base, "briefingroom");
}

export function sessionsDir(): string {
  return join(stateDir(), "sessions");
}

function recordPath(sessionId: string): string | undefined {
  // Session ids come from Claude Code; anything that isn't a plain id is ignored.
  return /^[A-Za-z0-9_-]{1,128}$/.test(sessionId) ? join(sessionsDir(), `${sessionId}.json`) : undefined;
}

export function readSession(sessionId: string): SessionRecord {
  const path = recordPath(sessionId);
  if (!path) return {};
  try {
    const record = JSON.parse(readFileSync(path, "utf8"));
    return typeof record === "object" && record !== null ? record : {};
  } catch {
    return {};
  }
}

// Read, change and write back. A rename makes each write atomic; two pieces
// writing at once can still lose one update, which the readers tolerate.
export function updateSession(sessionId: string, change: (record: SessionRecord) => void): SessionRecord {
  const path = recordPath(sessionId);
  const record = readSession(sessionId);
  change(record);
  if (!path) return record;
  mkdirSync(sessionsDir(), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 });
  renameSync(temporary, path);
  return record;
}

// The user has taken their turn, by writing in the session or by answering a
// brief the session read, so any pending wait is over and the hook may wake
// the agent again. Returns what it stopped, for the log: "wait", "delay",
// "wait,delay" or "none".
export function heardFromUser(sessionId: string): string {
  const before = readSession(sessionId);
  updateSession(sessionId, (record) => {
    record.promptAt = Date.now();
    forgetWait(record);
    delete record.delayPid;
    delete record.waitingSince;
  });
  const stopped = [stopProcess(before.waitPid, "hook stop") && "wait", stopProcess(before.delayPid, "delay") && "delay"];
  return stopped.filter(Boolean).join(",") || "none";
}

// The pending wait is over, whoever ended it.
export function forgetWait(record: SessionRecord): void {
  delete record.waitPid;
  delete record.waitToken;
  delete record.waitStartedAt;
  delete record.waitUntil;
}

// The session a command run by the agent belongs to, from the variable its
// harness sets for the commands it runs; undefined outside one.
export function agentSession(): string | undefined {
  return process.env.CLAUDE_CODE_SESSION_ID || undefined;
}

// brief post and brief wait: a brief is out in this session, so a pending
// wait that wakes stays quiet. With `waiting`, this process waits on it too;
// what it returns forgets that once the wait ends. Hook state must never
// change what a command prints or how it exits, so every failure is swallowed.
export function briefOut(sessionId: string | undefined, waiting: boolean): () => void {
  if (!sessionId) return () => {};
  try {
    updateSession(sessionId, (record) => {
      record.briefOutAt = Date.now();
      if (waiting) record.briefPid = process.pid;
    });
  } catch {
    // The hooks tolerate a missed update.
  }
  if (!waiting) return () => {};
  return () => {
    try {
      updateSession(sessionId, (record) => {
        if (record.briefPid === process.pid) delete record.briefPid;
      });
    } catch {
      // As above.
    }
  };
}

// Claude Code runs every Stop hook the settings give it, so with the hooks installed both for the
// user and in the repository, two run on each stop with the same input. The first to claim the stop
// handles it and the other is a duplicate. A claim counts for a minute, and not past the user
// writing or brief delay marking the turn since it was made: an identical input after that is a stop
// of its own. Returns whether this process claimed it.
const CLAIM_MS = 60_000;
export function claimStop(sessionId: string, input: string): boolean {
  if (!recordPath(sessionId)) return true;
  const claim = join(sessionsDir(), `${sessionId}.stop-${createHash("sha256").update(input).digest("hex").slice(0, 16)}`);
  mkdirSync(sessionsDir(), { recursive: true, mode: 0o700 });
  const create = () => {
    try {
      writeFileSync(claim, "", { flag: "wx", mode: 0o600 });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw err;
    }
  };
  if (create()) return true;
  let claimedAt: number;
  try {
    claimedAt = statSync(claim).mtimeMs;
  } catch {
    claimedAt = 0;
  }
  const { promptAt = 0, waitingSince = 0 } = readSession(sessionId);
  if (Date.now() - claimedAt < CLAIM_MS && claimedAt >= Math.max(promptAt, waitingSince)) return false;
  // An old claim is moved aside before a new one is made, and only one process can move it: two
  // duplicates that both found it old must not both take the stop.
  const aside = `${claim}.${process.pid}`;
  try {
    renameSync(claim, aside);
  } catch {
    return create(); // Another process moved it, and may have made the new claim already.
  }
  if (statSync(aside).mtimeMs !== claimedAt) {
    // What was moved is the new claim another process made after moving the old one.
    renameSync(aside, claim);
    return false;
  }
  unlinkSync(aside);
  return create();
}

// Records older than a day belong to finished sessions.
export function pruneSessions(now = Date.now()): void {
  try {
    for (const name of readdirSync(sessionsDir())) {
      const path = join(sessionsDir(), name);
      if (now - statSync(path).mtimeMs > DAY_MS) unlinkSync(path);
    }
  } catch {
    // Nothing to prune, or nothing we can do about it.
  }
}

// For install --remove-hooks: every session forgets the hooks.
export function clearSessions(): void {
  try {
    for (const name of readdirSync(sessionsDir())) unlinkSync(join(sessionsDir(), name));
  } catch {
    // Nothing recorded.
  }
}

// The processes a session record points at: the Stop hook's wait, an
// agent-started timer, and a brief being waited on ("post|wait").
export type RecordedCommand = "hook stop" | "delay" | "post|wait";

// A recorded pid may be stale and reused by an unrelated process, so only a
// live process running that brief command counts as ours. Its command line is
// `node <dir>/brief delay` when installed, `node <dir>/dist/brief.mjs delay`
// from a checkout; a file or folder merely named brief doesn't match.
export function isBriefingRoomProcess(pid: number | undefined, recorded: RecordedCommand): pid is number {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    const command = runChild("ps", ["-p", String(pid), "-o", "command="]);
    return new RegExp(`(^|[\\s/])brief(\\.mjs)? (${recorded})(\\s|$)`).test(command);
  } catch {
    return false;
  }
}

// Whether it sent the signal.
export function stopProcess(pid: number | undefined, recorded: RecordedCommand): boolean {
  if (!isBriefingRoomProcess(pid, recorded)) return false;
  try {
    process.kill(pid, "SIGTERM");
    return true;
  } catch {
    return false; // Already gone.
  }
}
