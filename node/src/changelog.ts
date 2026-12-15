// The protocol's changelog (spec/changelog.md) as this CLI implements it, and the dates it reads
// (spec/README.md, Dates). A date is never taken from a clock: implementing a new entry adds its
// date here, and from then on the CLI sends it, and writes it when the entry changed the decision rules.

export interface Entry {
  date: string;
  decisionRules: boolean;
}

/** Every entry this CLI implements, oldest first. The first entry counts as one that changed the decision rules. */
export const ENTRIES: readonly Entry[] = [{ date: "2026-12-15", decisionRules: true }];

/** The newest entry implemented: every request says it, as `Briefing-Protocol-Version`. */
export const NEWEST = ENTRIES[ENTRIES.length - 1].date;

/** What every brief's content declares as `protocol`. */
export const WRITES = written(ENTRIES);

/** The date of the rules a writer that implements `entries` writes: the newest that changed the decision rules. */
export function written(entries: readonly Entry[]): string {
  return entries.findLast((entry) => entry.decisionRules)!.date;
}

const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

/** Exactly ten ASCII characters naming a real day of the Gregorian calendar, years 0000 to 9999. */
export function isDate(value: unknown): value is string {
  // [0-9] is ASCII digits alone, so no other script's digits pass, as Unicode's `\d` elsewhere would.
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8));
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const last = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return last !== undefined && day >= 1 && day <= last;
}

/**
 * The entry a brief is read under, given its content's `protocol` (undefined when the content has
 * none), or undefined when its date is unsupported: later than every entry, or not a date at all
 * (spec/protocol.md, The brief's date). Dates are ordered by their bytes, which for ASCII is how
 * strings compare.
 */
export function entryFor(protocol: unknown, entries: readonly Entry[] = ENTRIES): string | undefined {
  if (protocol === undefined) return entries[0].date;
  if (!isDate(protocol) || protocol > entries[entries.length - 1].date) return undefined;
  return (entries.findLast((entry) => entry.date <= protocol) ?? entries[0]).date;
}
