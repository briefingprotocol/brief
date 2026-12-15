import { CliError } from "./errors.ts";
import { configPath, savedSetting, setUpLocally } from "./config.ts";
import { log } from "./log.ts";
import { agentSession, readSession, updateSession } from "./state.ts";

// The one timer in Briefing Room: how long an agent waits for a reply in the session
// before the brief goes to the user's phone. BRIEFING_DELAY sets it, then the config file's
// `delay`, then this default; 0 means post at once.
export const DEFAULT_DELAY_SECONDS = 180;
export const DELAY_VARIABLE = "BRIEFING_DELAY";
// The Stop hook's timeout in Claude Code's settings (install.ts) must cover the longest wait.
export const MAX_DELAY_SECONDS = 3600;
// Exit code when brief delay is stopped before it ends.
const STOPPED = 4;

const DELAY_FORMS = "It takes whole seconds (90), seconds or minutes (90s, 5m), or 0 to send briefs at once, up to 60 minutes.";

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 60 * 60, d: 24 * 60 * 60 };

// What one setting takes: the units a number may end in (of s, m, h and d), at most how many digits
// it has, and the most seconds.
export interface DurationForms {
  units: string;
  digits: number;
  max: number;
}

// The delay takes what it always has: up to four digits, seconds or minutes.
const DELAY: DurationForms = { units: "sm", digits: 4, max: MAX_DELAY_SECONDS };

/**
 * A length of time in seconds, from a variable's text or the config file's string or number: whole
 * seconds (90), or a number with one of `forms.units` (90s, 5m, 12h, 7d). Undefined for anything else.
 * The delay and the update check's interval (src/update.ts) are both read with it, each with its own forms.
 */
export function parseDuration(value: unknown, forms: DurationForms): number | undefined {
  let seconds = Infinity;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) seconds = value;
  const match = typeof value === "string" ? new RegExp(`^([0-9]{1,${forms.digits}})([${forms.units}])?$`).exec(value) : null;
  if (match) seconds = Number(match[1]) * UNIT_SECONDS[match[2] ?? "s"];
  return seconds <= forms.max ? seconds : undefined;
}

/** A delay in seconds, from the variable's text or the config file's string or number; undefined for anything else. */
export function parseDelay(value: unknown): number | undefined {
  return parseDuration(value, DELAY);
}

/**
 * The delay: BRIEFING_DELAY when it is set and not empty, then the config file's `delay` (never read
 * with BRIEFING_TOKEN set, as no part of the file is), then the default. `bad` names the one that
 * was set to a value this doesn't take: it is not passed over for the next.
 */
export function delaySetting(): { seconds: number } | { bad: "variable" | "config" } {
  const variable = process.env[DELAY_VARIABLE];
  if (variable) {
    const seconds = parseDelay(variable);
    return seconds === undefined ? { bad: "variable" } : { seconds };
  }
  const saved = savedSetting("delay");
  if (saved === undefined) return { seconds: DEFAULT_DELAY_SECONDS };
  const seconds = parseDelay(saved);
  return seconds === undefined ? { bad: "config" } : { seconds };
}

/**
 * The delay, for brief when and brief delay. One set to a value it doesn't take is the default, as the
 * Stop hook takes it, so the three agree on whether and how long to wait; `problem` is then a line
 * for the agent to pass on to the user, naming where it is set, never quoting it, and `invalid` that
 * place, for the log.
 */
export function configuredDelay(): { seconds: number; problem?: string; invalid?: "variable" | "config" } {
  const setting = delaySetting();
  if ("seconds" in setting) return { seconds: setting.seconds };
  const where = setting.bad === "variable" ? DELAY_VARIABLE : `The "delay" in ${configPath()}`;
  return {
    seconds: DEFAULT_DELAY_SECONDS,
    problem: `${where} is not a delay brief can use, so the default of ${inWords(DEFAULT_DELAY_SECONDS)} is used. Tell the user so they can fix it. ${DELAY_FORMS}`,
    invalid: setting.bad,
  };
}

/** A delay as an agent reads it: "3 minutes", "90 seconds", "1 minute". */
export function inWords(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? "" : "s"}`;
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
}

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

// Resolves after `seconds` unless SIGINT, SIGTERM or SIGHUP (the session or
// terminal closing) comes first, in which case it runs onStop and exits 4.
function holdUnlessStopped(seconds: number, onStop: (signal: NodeJS.Signals) => void): Promise<void> {
  return new Promise((resolve) => {
    const stop = (signal: NodeJS.Signals) => {
      onStop(signal);
      process.exit(STOPPED);
    };
    SIGNALS.forEach((signal) => process.once(signal, stop));
    setTimeout(() => {
      SIGNALS.forEach((signal) => process.off(signal, stop));
      resolve();
    }, Math.ceil(seconds * 1000));
  });
}

// brief delay: the agent starts it in the background as the last thing in a
// turn that ends waiting on the user. It sends nothing; when it finishes, its
// output tells the agent what to do. In a Claude Code session where the
// Briefing Room hooks run, the Stop hook does the waiting, so this only marks the
// turn as waiting and returns; but with a delay of 0 the hook never waits, so
// this stays the timer. `given` is the seconds on the command line, which win over
// BRIEFING_DELAY.
export async function delay(given: number | undefined): Promise<void> {
  if (!setUpLocally()) {
    throw new CliError("Briefing Room is not set up here, so there is nothing to wait for. Carry on without it.");
  }
  const { seconds: setting, problem, invalid } = configuredDelay();
  const seconds = given ?? setting;
  const invalidField = invalid ? { delay: `invalid-${invalid}` } : {};
  // Without a session, this is a plain timer.
  const sessionId = agentSession();
  if (sessionId && setting > 0 && readSession(sessionId).hooksActive) {
    updateSession(sessionId, (record) => {
      record.waitingSince = Date.now();
    });
    log("delay hooks-own-wait", invalidField);
    console.log(
      // No length: an entry from an earlier brief install, until brief install --user or --repo (whichever
      // level it is in) updates it, wakes sooner than the delay (hook.ts, longestSleep).
      "The Briefing Room hook is watching this session and will wake you if the user does not reply. " +
        "End your turn; in this session you only need brief delay when your turn ends waiting on the user without a question.",
    );
    if (problem) console.log(problem);
    return;
  }

  const forget = () => {
    if (sessionId) {
      updateSession(sessionId, (record) => {
        if (record.delayPid === process.pid) delete record.delayPid;
      });
    }
  };
  if (sessionId) {
    // So the UserPromptSubmit hook can stop this timer when the user writes.
    updateSession(sessionId, (record) => {
      record.delayPid = process.pid;
    });
  }
  const length = inWords(seconds);
  log("delay start", { seconds, ...invalidField });
  console.log(`Waiting ${length}. Nothing is sent; stop this process to cancel.`);
  if (problem) console.log(problem);
  await holdUnlessStopped(seconds, (signal) => {
    log("delay stopped", { signal });
    forget();
  });
  forget();
  log("delay done");
  console.log(
    `${length} ${length.startsWith("1 ") ? "has" : "have"} passed. If the user has not replied since you started this, ` +
      "send what you are waiting on as a brief now, following the brief skill (or your Briefing Room instructions), " +
      "and post it with brief post <file> --wait. If they have replied, do nothing.",
  );
}
