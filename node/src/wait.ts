import { setTimeout as sleep } from "node:timers/promises";
import type { Api, OpenedBrief } from "./api.ts";
import type { Brief } from "./brief.ts";
import { ApiError, CliError } from "./errors.ts";
import { log } from "./log.ts";

// The spec's interval, for a wait and for pair. The env override exists so tests don't take minutes.
export const POLL_MS = Number(process.env.BRIEFING_ROOM_POLL_INTERVAL_MS) || 3000;

// A wait's requests get at least this long in all, so --timeout 0 still looks once.
const LEAST_REQUEST_MS = 1_000;

// The statuses a poll waits for: the brief has an answer or a cancellation to fetch.
const FOUND = ["answered", "done", "cancelled"];

export const STILL_WAITING = 2;
export const CANCELLED = 3;

const SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

// A wait killed by a signal says so in the log, then dies of that signal as it
// would have without the handler. Returns the function that removes it.
function logSignals(id: string): () => void {
  const onSignal = (signal: NodeJS.Signals) => {
    log("wait stopped", { id, signal });
    remove();
    process.kill(process.pid, signal);
  };
  const remove = () => SIGNALS.forEach((signal) => process.off(signal, onSignal));
  SIGNALS.forEach((signal) => process.once(signal, onSignal));
  return remove;
}

// Opens the brief record first, then polls until the brief has a response or is cancelled
// (spec/clients.md, An agent-side client, "The brief record first"): a brief of a newer spec version, or a status this
// CLI does not know, in the first metadata or any poll's, stops the wait before it fetches anything
// else. `opened` runs once, the first time a poll has opened the brief record and found the brief
// one this CLI can read: post --wait says it is waiting only then. Agents wait as long as it takes,
// so anything that can pass (no network, a restarting server, a rate limit, a captive portal, a
// reply that is not what it should be) is retried rather than ending the wait. --timeout bounds how
// long the wait waits for an answer, not how long fetching one takes: it is one deadline for the
// polls and the requests in flight, the brief record's while the brief is still waiting included,
// which share the one allowance that lets a short timeout look at all; but once a poll has found
// the answer or cancellation, its records are fetched with only each request's own time limit
// (Api.deadline), so an answer that exists is delivered. No poll starts once the deadline has
// passed, and the last poll that ran says how the wait ends: still waiting (exit 2) if it
// succeeded, the server not reached if it failed.
export async function waitForAnswer(api: Api, id: string, options: { timeoutSeconds?: number; opened?: () => void } = {}): Promise<Brief> {
  const { timeoutSeconds } = options;
  const started = Date.now();
  const timeoutMs = timeoutSeconds === undefined ? Infinity : Math.ceil(timeoutSeconds * 1000);
  const deadline = started + timeoutMs;
  api.deadline = started + Math.max(timeoutMs, LEAST_REQUEST_MS);
  // Whether a poll has run, and the error of the last one if it failed.
  let polled = false;
  let failure: ApiError | undefined;
  // Polls that failed in a row. The log gets the first and the recovery, never every poll.
  let failures = 0;
  let opened: OpenedBrief | undefined;
  // Apart from whether the record is held: a first poll can open it and then fail on the metadata.
  let saidOpened = false;
  // A poll counts as succeeded only once all it fetched has: its metadata, and the brief record or
  // the answer or cancellation it went on to fetch, with the outcome and second look after an answer.
  const succeeded = () => {
    if (failures > 0) log("wait recovered", { id, failures });
    polled = true;
    failures = 0;
    failure = undefined;
  };
  log("wait start", { id });
  const removeSignalLog = logSignals(id);
  const timedOut = (): CliError => {
    // The one line for a timeout: main logs nothing more for these errors.
    log("wait timeout", { id, reachable: failure ? "no" : undefined });
    if (failure) {
      return new CliError(
        `Gave up after ${timeoutSeconds}s, and the server could not be reached at the end: ${failure.message} ` +
          `Brief ${id} may still be waiting; run: brief wait ${id}`,
        { logged: true, lastFailure: failure },
      );
    }
    return new CliError(
      `Brief ${id} is still waiting for an answer after ${timeoutSeconds}s. To keep waiting, run: brief wait ${id}`,
      { exitCode: STILL_WAITING, logged: true },
    );
  };
  try {
    for (;;) {
      let delay = POLL_MS;
      try {
        const kept = await api.getKeptMeta(id);
        // Once: a stored record never changes. One that does not open ends the wait. Until a poll has
        // found an answer or a cancellation, the deadline cuts its fetch as it does a poll's.
        opened ??= await api.openBriefRecord(id, !FOUND.includes(kept.status));
        const meta = api.readable(id, kept, opened);
        if (!saidOpened) {
          saidOpened = true;
          options.opened?.();
        }
        if (meta.status === "waiting") {
          succeeded();
        } else {
          // readable has checked the status is one of the spec's four, so this is answered,
          // done or cancelled; getBrief returns only once that answer or cancellation record has
          // been fetched and opened, and throws if it does not open.
          const letFail = api.fetchesLetFail;
          const brief = await api.getBrief(id, meta, opened);
          // The answer is delivered all the same, but a poll that lost a fetch has not recovered.
          if (api.fetchesLetFail === letFail) succeeded();
          if (brief.status === "cancelled") log("wait cancelled", { id });
          else log("wait answered", { id, seconds: Math.round((Date.now() - started) / 1000) });
          return brief;
        }
      } catch (err) {
        if (!(err instanceof ApiError && err.retryable)) throw err;
        // A poll the deadline cut short did not get to run, so the one before it decides. The
        // first poll always counts.
        if (err.cutShort && polled) throw timedOut();
        if (failures === 0) {
          // Agents read this line too: it must say the wait is still going.
          console.error(`${err.whileRetrying}\nStill waiting for ${id}; retrying.`);
          log("wait retrying", { id, status: err.status || "unreachable" });
        }
        polled = true;
        failures++;
        failure = err;
        delay = Math.max(POLL_MS, (err.retryAfterSeconds ?? 0) * 1000);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timedOut();
      // Decided before sleeping, not by the clock after it: a timer can fire a little early.
      if (delay >= remaining) {
        await sleep(Math.ceil(remaining));
        throw timedOut();
      }
      await sleep(delay);
      // A sleep can end late (a machine that slept, a process stopped and resumed): no poll then.
      if (Date.now() >= deadline) throw timedOut();
    }
  } finally {
    removeSignalLog();
  }
}
