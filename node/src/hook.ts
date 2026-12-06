import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setUpLocally } from "./config.ts";
import { DEFAULT_DELAY_SECONDS, delaySetting, inWords } from "./delay.ts";
import { log, type LogFields } from "./log.ts";
import { logSession } from "./log-file.ts";
import { optedOut } from "./repo.ts";
import { claimStop, forgetWait, heardFromUser, isBriefingRoomProcess, pruneSessions, readSession, stopProcess, updateSession } from "./state.ts";

// Claude Code hooks. They never send anything, make no network calls, print
// nothing the model would see unless they mean to, and must never break a
// session: anything unexpected means exit 0 silently.
//
// With the hooks installed they own the wait: `hook stop` (an asyncRewake Stop
// hook) sleeps for the delay (BRIEFING_DELAY, 3 minutes by default), or as long as its time limit
// allows, after a turn that ends waiting on the user and wakes the agent if nobody replied; `hook prompt` (the UserPromptSubmit hook)
// cancels that wait as soon as the user writes.

// A brief is already out: posted, or being waited on after a post without --wait.
const RUNNING_BRIEF = /(^|[\s;&|(])brief\s+(post|wait)\b/;
const RUNNING_DELAY = /(^|[\s;&|(])brief\s+delay\b/;
// How much of the end of the message may hold the question: enough for a
// question followed by a short list of options.
export const QUESTION_WINDOW = 300;

// The Stop entry passes the time limit Claude Code gives it (its `timeout`, install.ts), and the
// hook never sleeps past it less this margin, which covers its own start and wake: Claude Code kills
// a hook at its limit, and a killed hook wakes nobody. An entry without the flag is from an install
// before it, whose timeout was 210.
export const LIMIT_FLAG = "limit";
const EARLIER_LIMIT_SECONDS = 210;
const LIMIT_MARGIN_SECONDS = 20;
/** The longest a hook given `limit` (undefined for an earlier entry) sleeps, in seconds. */
export const longestSleep = (limit: number | undefined) => Math.max(0, (limit ?? EARLIER_LIMIT_SECONDS) - LIMIT_MARGIN_SECONDS);

const wakeMessage = (seconds: number) =>
  `The user has not replied for ${inWords(seconds)}. If you are waiting on them, send it as a brief now, following the brief ` +
  "skill (or your Briefing Room instructions), and post it with brief post <file> --wait. If you are not waiting on them, do nothing.";

interface HookInput {
  session_id?: unknown;
  cwd?: unknown;
  stop_hook_active?: unknown;
  background_tasks?: unknown;
  last_assistant_message?: unknown;
  prompt?: unknown;
}

// The input, and its text, which tells one stop from another. Undefined for anything but an object
// with a session id. A parse error is swallowed here because its message quotes the input, which
// the log must not.
function readInput(): { input: HookInput & { session_id: string }; text: string } | undefined {
  let text;
  let input;
  try {
    text = readFileSync(0, "utf8");
    input = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof input !== "object" || input === null || typeof input.session_id !== "string") return undefined;
  logSession(input.session_id);
  return { input, text };
}

// Why Briefing Room is off for this session, if it is: not set up on this computer (no
// BRIEFING_TOKEN and no saved credential), or the repository the session runs in opts out (repo.ts).
// Hooks are installed for the user, so they run in every session; this reads a file or two and starts
// nothing, so a session without Briefing Room costs next to nothing.
function offHere(cwd: unknown): "not-set-up" | "opted-out" | undefined {
  if (!setUpLocally()) return "not-set-up";
  if (optedOut(typeof cwd === "string" ? cwd : process.cwd())) return "opted-out";
  return undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function running(tasks: unknown, pattern: RegExp): boolean {
  return Array.isArray(tasks) && tasks.some((task) => typeof task?.command === "string" && pattern.test(task.command));
}

// Mechanical and cheap: drop code, URLs and quoted text, whose question marks
// aren't the agent asking (a button's label, a brief's title), then look for
// the last question mark. Quotes count on one line: double quotes, straight
// or curly, and single quotes only where they can't be an apostrophe, opening
// after a space or bracket and closing before one or punctuation. chars is
// the prose's length and mark how far from its end that question mark is
// (undefined for none): numbers for the log, which must not hold the message.
function messageShape(message: string): { chars: number; mark: number | undefined } {
  const prose = message
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/"[^"\n]*"/g, " ")
    .replace(/\u201c[^\u201d\n]*\u201d/g, " ")
    .replace(/(^|[\s([])'[^'\n]*'(?=$|[\s.,;:!?)\]])/gm, "$1 ")
    .trimEnd();
  const at = prose.lastIndexOf("?");
  return { chars: prose.length, mark: at === -1 ? undefined : prose.length - 1 - at };
}

// Claude Code also runs UserPromptSubmit for turns nobody typed: a background
// command finishing or this Stop hook's own wake (a task notification), and a
// background subagent's report or another session's message (an agent
// message). Those must not count as the user replying, or a subagent reporting
// back would cancel the wait and every wake would re-arm the hook at once.
function notTyped(prompt: unknown): "task-notification" | "agent-message" | undefined {
  if (typeof prompt !== "string") return undefined;
  const start = prompt.trimStart();
  if (start.startsWith("<task-notification>")) return "task-notification";
  if (start.startsWith("Another Claude session sent a message") || start.startsWith("<agent-message")) return "agent-message";
  return undefined;
}

// brief hook prompt: the user has written, so any pending wait is over.
export function promptHook(): void {
  try {
    const { input } = readInput() ?? {};
    if (!input) return;
    const off = offHere(input.cwd);
    if (off) {
      log("prompt skip", { reason: off });
      return;
    }
    const sessionId = input.session_id;
    updateSession(sessionId, (record) => {
      record.hooksActive = true;
    });
    const kind = notTyped(input.prompt);
    if (kind) log(`prompt ${kind}`);
    else log("prompt user", { stopped: heardFromUser(sessionId) });
    pruneSessions();
  } catch (err) {
    // Never in the user's way.
    log("prompt error", { message: errorMessage(err) });
  }
}

// brief hook stop: returns the exit code. 2 wakes the agent with the
// message on stderr; anything else is silent. Every run logs what it decided.
// `limit` is the entry's --limit, undefined without one or for a value it can't use.
export async function stopHook(limit: number | undefined): Promise<number> {
  // A delay the hook can't use (BRIEFING_DELAY's or the config file's) is the default, never in the
  // user's way, and said in the log.
  const setting = delaySetting();
  const seconds = "seconds" in setting ? setting.seconds : DEFAULT_DELAY_SECONDS;
  const delayField = "bad" in setting ? { delay: `invalid-${setting.bad}` } : {};
  const skip = (reason: string, fields: LogFields = {}) => {
    log("stop skip", { reason, ...fields, ...delayField });
    return 0;
  };
  try {
    const { input, text } = readInput() ?? {};
    if (!input || text === undefined) return skip("bad-input");
    const off = offHere(input.cwd);
    if (off) return skip(off);
    const sessionId = input.session_id;
    if (!claimStop(sessionId, text)) return skip("duplicate");
    updateSession(sessionId, (r) => {
      r.hooksActive = true;
    });
    if (input.stop_hook_active === true) return skip("stop-hook-active");
    // A delay of 0 told the agent to post at once, so there is no wait to keep.
    if (seconds === 0) return skip("no-delay");
    // brief delay's mark is for the end of the turn it ran in, so this stop
    // takes it whatever it decides.
    let marked = false;
    const record = updateSession(sessionId, (r) => {
      marked = r.waitingSince !== undefined;
      delete r.waitingSince;
    });
    if (running(input.background_tasks, RUNNING_BRIEF) || isBriefingRoomProcess(record.briefPid, "post|wait")) {
      // A brief being out settles a wait an earlier stop left pending, whose
      // wake would look only at the session record, which may not know of it.
      updateSession(sessionId, (r) => {
        if (r.waitToken === record.waitToken) forgetWait(r);
      });
      return skip("brief-running", { ended: stopProcess(record.waitPid, "hook stop") ? "wait" : undefined });
    }

    const message = input.last_assistant_message;
    const shape = typeof message === "string" ? messageShape(message) : undefined;
    const asked = shape?.mark !== undefined && shape.mark < QUESTION_WINDOW;
    const shapeFields = shape && { chars: shape.chars, mark: shape.mark ?? "none" };
    const pending = isBriefingRoomProcess(record.waitPid, "hook stop");
    // A turn that asks nothing leaves a pending wait alone. The user's prompt
    // ends one, so this turn is one nobody typed (a subagent's report, a task
    // finishing), and the question that armed the wait is still open.
    if (!asked && !marked) return shape ? skip("no-question", shapeFields) : skip("no-message");
    // At most one wake per user message, so an agent that answers a wake with
    // another question isn't woken after every delay.
    if (record.wokeAt !== undefined && !(record.promptAt !== undefined && record.promptAt > record.wokeAt)) {
      return skip("already-woke", { asked: asked ? "yes" : "no" });
    }
    // An agent-started timer is already waiting.
    if (isBriefingRoomProcess(record.delayPid, "delay") || running(input.background_tasks, RUNNING_DELAY)) {
      return skip("delay-running", { asked: asked ? "yes" : "no" });
    }

    // A live wait means the user hasn't written since it began (a prompt ends
    // it), so this one takes over its deadline rather than starting the delay
    // again.
    const now = Date.now();
    const keep = pending && record.waitStartedAt !== undefined && record.waitUntil !== undefined;
    const startedAt = keep ? record.waitStartedAt! : now;
    const until = keep ? record.waitUntil! : now + Math.ceil(seconds * 1000);
    const token = randomUUID();
    updateSession(sessionId, (r) => {
      r.waitPid = process.pid;
      r.waitToken = token;
      r.waitStartedAt = startedAt;
      r.waitUntil = until;
    });
    const replaced = stopProcess(record.waitPid, "hook stop");

    // The prompt hook (the user wrote), a newer stop, a stop that finds a brief
    // running, or the session or terminal closing (SIGHUP) ends this wait. The log is written synchronously, so the
    // line lands before the exit.
    const stopped = (signal: NodeJS.Signals) => {
      log("stop stopped", { signal });
      process.exit(0);
    };
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.once(signal, stopped);
    const longest = longestSleep(limit) * 1000;
    const capped = until - now > longest;
    const left = Math.max(0, capped ? longest : until - now);
    log("stop wait", {
      seconds: Math.round(left / 100) / 10,
      asked: asked ? "yes" : "delay",
      ...shapeFields,
      replaced: replaced ? "yes" : undefined,
      deadline: keep ? "kept" : undefined,
      capped: capped ? "yes" : undefined,
      limit: capped ? (limit ?? EARLIER_LIMIT_SECONDS) : undefined,
      ...delayField,
    });
    await new Promise((resolve) => setTimeout(resolve, left));

    // A newer stop or a prompt may have taken over while this slept, and a
    // brief may have gone out: posted, or waited on, by the agent or a
    // command it left running.
    const after = readSession(sessionId);
    if (after.waitToken !== token) {
      log("stop superseded");
      return 0;
    }
    const out = (after.briefOutAt ?? 0) >= startedAt ? "brief-sent" : isBriefingRoomProcess(after.briefPid, "post|wait") ? "brief-running" : undefined;
    updateSession(sessionId, (r) => {
      if (r.waitToken !== token) return;
      forgetWait(r);
      if (!out) r.wokeAt = Date.now();
    });
    if (out) {
      log("stop quiet", { reason: out });
      return 0;
    }
    log("stop wake");
    // How long the user has had, which a capped wait makes shorter than the delay.
    process.stderr.write(wakeMessage(Math.round((now + left - startedAt) / 1000)) + "\n");
    return 2;
  } catch (err) {
    log("stop error", { message: errorMessage(err) });
    return 0;
  }
}
