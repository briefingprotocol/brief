import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { readCapped } from "./api.ts";
import { TOKEN_VARIABLE, configPath, savedSetting, tokenVariable } from "./config.ts";
import { type DurationForms, parseDuration } from "./delay.ts";
import { readStateFile, writePrivately } from "./local-files.ts";
import { log } from "./log.ts";
import { stateDir } from "./state.ts";

// Whether a newer version of this CLI is published. The answer comes from npm, never from the
// Briefing Room server, which must not be able to tell people to install its code beside their
// credential (../docs/harness.md, "A newer version"). Nothing is ever installed: brief when and
// brief --version only say so, and the person updates it. How often it checks, and how often brief
// when says so, is the interval: BRIEFING_UPDATE_CHECK, then the config file's `updateCheck`, then a day.

// The command the website and the README give. The notice names it with "or however they installed
// it" rather than work out how this copy was installed: the CLI never runs it.
export const UPDATE_COMMAND = "npm install -g @briefingprotocol/brief";
// package.json's version and the commit, put in by build.mjs: "0.1.1 (1f3c9a2)".
declare const BRIEF_VERSION: string;

const PACKAGE = "@briefingprotocol/brief";
const REGISTRY = "https://registry.npmjs.org";
// The hidden command a check runs as, in a process of its own.
export const CHECK_COMMAND = "__check-for-update";
export const UPDATE_CHECK_VARIABLE = "BRIEFING_UPDATE_CHECK";
const DAY_SECONDS = 24 * 60 * 60;
const INTERVAL: DurationForms = { units: "smhd", digits: 8, max: 365 * DAY_SECONDS };
// Below an hour, a check could still be under way when the next starts, and the older answer could
// be saved over the newer; and an agent would be told the same news over and over.
const MIN_INTERVAL_SECONDS = 60 * 60;
const INTERVAL_FORMS =
  "It takes whole seconds (3600), or a number with s, m, h or d (3600s, 90m, 12h, 7d), from 1 hour up to 365 days, or off (or 0) to turn the check off.";
const TIMEOUT_MS = 5_000;
// The reply is {"latest":"0.1.1"} and a few more tags.
const MAX_REPLY = 64 * 1024;

// What the checks write.
interface Cache {
  // When a check last started, so there is at most one an interval, whether or not it got an answer.
  checkedAt?: number;
  latest?: string;
}

// What brief when writes, in a file of its own so neither ever writes over what the other found:
// when it last gave the notice, and of which version, so it gives it once an interval.
interface Notice {
  shownAt?: number;
  shown?: string;
}

export interface UpdateInterval {
  // Between checks, and between notices from brief when; 0 is off.
  seconds: number;
  // A line for brief when, when the one set is not an interval this takes, so the default is used.
  problem?: string;
  invalid?: "variable" | "config";
}

/**
 * The interval, read as the delay is (src/delay.ts): BRIEFING_UPDATE_CHECK when it is set and not
 * empty, then the config file's `updateCheck`, then a day; `off` or 0 turns the check and the notice
 * off. One set to a value it doesn't take is the default, never passed over for the next, and
 * `problem` says so without quoting it. Always off where BRIEFING_TOKEN is set: a cloud environment
 * installs brief afresh every session, so it is always current.
 */
export function updateInterval(): UpdateInterval {
  if (tokenVariable() !== undefined) return { seconds: 0 };
  const variable = process.env[UPDATE_CHECK_VARIABLE];
  const source = variable ? "variable" : "config";
  const value = variable || savedSetting("updateCheck");
  if (value === undefined) return { seconds: DAY_SECONDS };
  if (value === "off") return { seconds: 0 };
  const seconds = parseDuration(value, INTERVAL);
  if (seconds !== undefined && (seconds === 0 || seconds >= MIN_INTERVAL_SECONDS)) return { seconds };
  const where = source === "variable" ? UPDATE_CHECK_VARIABLE : `The "updateCheck" in ${configPath()}`;
  return {
    seconds: DAY_SECONDS,
    problem: `${where} is not an interval brief can use for its update check, so the default of 1 day is used. Tell the user so they can fix it. ${INTERVAL_FORMS}`,
    invalid: source,
  };
}

// The interval in milliseconds, or undefined when the check is off.
function intervalMs(): number | undefined {
  const { seconds } = updateInterval();
  return seconds > 0 ? seconds * 1000 : undefined;
}

// Whether `at` is within the last `span` milliseconds; a time in the future is not.
function within(at: unknown, span: number): boolean {
  const since = Date.now() - (typeof at === "number" ? at : 0);
  return since >= 0 && since < span;
}

// BRIEFING_ROOM_REGISTRY_URL is for tests. What a run with it finds, and the notice of it, are kept
// in files of their own, named for the address, so a registry other than npm can never put a version
// in front of a run without it.
function registry(): { url: string; suffix: string } {
  const override = process.env.BRIEFING_ROOM_REGISTRY_URL;
  if (!override) return { url: REGISTRY, suffix: "" };
  return { url: override, suffix: `-${createHash("sha256").update(override).digest("hex").slice(0, 16)}` };
}

// Only under a state directory (state.ts): with a relative HOME there is none, and so no check and
// no notice.
function statePath(name: "latest" | "notice"): string | undefined {
  const dir = stateDir();
  return dir === undefined ? undefined : join(dir, `npm-${name}${registry().suffix}.json`);
}

// What the file holds, unchecked; readCache and readNotice take only their own fields from it.
function readState(name: "latest" | "notice"): Record<string, unknown> {
  const path = statePath(name);
  const text = path === undefined ? undefined : readStateFile(path);
  if (text === undefined) return {};
  try {
    const value = JSON.parse(text);
    return typeof value === "object" && value !== null ? value : {};
  } catch {
    return {};
  }
}

function writeState(name: "latest" | "notice", value: Cache | Notice): void {
  const path = statePath(name);
  if (!path) throw new Error("no state directory");
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writePrivately(path, JSON.stringify(value));
}

// Each file is written with the fields read from it and nothing else, so another file in its place
// (a link to the config file) never has its contents copied into it.
function readCache(): Cache {
  const { checkedAt, latest } = readState("latest");
  return { checkedAt: typeof checkedAt === "number" ? checkedAt : undefined, latest: parse(latest) ? (latest as string) : undefined };
}

function writeCache({ checkedAt, latest }: Cache): void {
  writeState("latest", { checkedAt, latest });
}

function readNotice(): Notice {
  const { shownAt, shown } = readState("notice");
  return { shownAt: typeof shownAt === "number" ? shownAt : undefined, shown: parse(shown) ? (shown as string) : undefined };
}

// A release version only: a prerelease, or anything else a registry could say, is never offered.
// Each part is a number as semver writes one, so never with a leading zero.
const RELEASE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
function parse(version: unknown): number[] | undefined {
  const match = typeof version === "string" ? RELEASE.exec(version) : null;
  return match ? match.slice(1).map(Number) : undefined;
}

function isNewer(candidate: number[], than: number[]): boolean {
  for (let i = 0; i < 3; i++) if (candidate[i] !== than[i]) return candidate[i] > than[i];
  return false;
}

export function ownVersion(): string {
  return BRIEF_VERSION.split(" ")[0];
}

// Claims a check when none started within the interval: the time it wrote, or undefined when a
// check is not due. Throws when there is no state directory or it can't be written.
// KNOWN ISSUE: the read and the write are separate, so two commands started together can both see
// no claim and both check, which costs one extra request of the registry. Rare, and harmless.
function claimCheck(interval: number): number | undefined {
  const cache = readCache();
  if (within(cache.checkedAt, interval)) return undefined;
  const now = Date.now();
  writeCache({ ...cache, checkedAt: now });
  return now;
}

/**
 * Starts a check in a process of its own, at most once an interval, and returns at once: the command
 * that starts it never waits for npm. The check is claimed before the process starts, so one that
 * fails is tried again an interval later. Never throws.
 */
export function startUpdateCheck(): void {
  try {
    const interval = intervalMs();
    if (interval === undefined) return;
    const claimed = claimCheck(interval);
    if (claimed === undefined) return;
    const { [TOKEN_VARIABLE]: _credential, ...env } = process.env;
    const child = spawn(process.execPath, [process.argv[1], CHECK_COMMAND, String(claimed)], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env,
    });
    child.on("error", () => log("update-check failed", { reason: "spawn" }));
    child.unref();
  } catch {
    // A read-only state directory: no check, and the command carries on.
  }
}

// The check itself: one request to npm, the answer cached for brief when and brief --version. Any
// failure is logged and otherwise silent. `claimed` is the start startUpdateCheck claimed for it;
// run any other way, it keeps to the same rules: nothing when the check is off, and at most once an
// interval.
export async function checkForUpdate(claimed: string | undefined): Promise<void> {
  const interval = intervalMs();
  if (interval === undefined) return;
  try {
    if (claimed === undefined || claimed !== String(readCache().checkedAt)) {
      if (claimCheck(interval) === undefined) return;
    }
  } catch {
    return;
  }
  let reason: string;
  try {
    const reply = await fetch(`${registry().url}/-/package/${PACKAGE.replace("/", "%2f")}/dist-tags`, {
      headers: { accept: "application/json" },
      // Never followed: a redirect is a status that isn't OK, logged as one, as in the native CLI.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = reply.ok ? await readCapped(reply, MAX_REPLY) : null;
    const latest = body ? JSON.parse(body.toString("utf8"))?.latest : undefined;
    if (parse(latest)) {
      writeCache({ ...readCache(), latest });
      log("update-check", { latest });
      return;
    }
    reason = reply.ok ? "unusable-reply" : `status-${reply.status}`;
  } catch (err) {
    reason = (err as Error)?.name === "TimeoutError" ? "timeout" : err instanceof SyntaxError ? "unusable-reply" : "unreachable";
  }
  log("update-check failed", { reason });
}

// The newer version npm has, as the last check found it, which comes from npm and never from the
// server. Undefined when this is the newest, or nothing is known.
function newer(cache: Cache): string | undefined {
  const theirs = parse(cache.latest);
  const own = parse(ownVersion());
  return theirs && own && isNewer(theirs, own) ? cache.latest : undefined;
}

/**
 * For brief --version: the newer version, every time it is asked, since a person asking for the
 * version wants to know, and stderr keeps it out of the way. It doesn't count as brief when's notice.
 */
export function availableUpdate(): string | undefined {
  return intervalMs() === undefined ? undefined : newer(readCache());
}

/**
 * For brief when: the newer version, unless brief when gave the notice of it within the interval, so
 * an agent that runs it every session doesn't tell the user every time. A version newer than the one
 * last given is given at once. Recorded as given, in the notice's own file, when it is returned.
 * KNOWN ISSUE: the read and the write of that record are separate, so two brief when run at the same
 * moment can both give the notice. Rare, and harmless: the user hears the same news twice.
 */
export function updateToAnnounce(): string | undefined {
  const interval = intervalMs();
  if (interval === undefined) return undefined;
  const latest = newer(readCache());
  if (latest === undefined) return undefined;
  const notice = readNotice();
  const shown = parse(notice.shown);
  if (shown && !isNewer(parse(latest)!, shown) && within(notice.shownAt, interval)) return undefined;
  try {
    writeState("notice", { shownAt: Date.now(), shown: latest });
  } catch {
    // A read-only state directory: the notice is given again next time.
  }
  return latest;
}
