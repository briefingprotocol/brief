// Where the CLI's events go: the log file (log-file.ts, which says what may be logged), once main.ts
// has said so. Nothing here touches a file, so the code a browser runs (pairing, the welcome brief,
// waiting) can log the same events, which then go nowhere.

export type LogFields = Record<string, string | number | boolean | undefined>;

let writer: ((event: string, fields: LogFields) => void) | undefined;

export function logTo(write: (event: string, fields: LogFields) => void): void {
  writer = write;
}

export function log(event: string, fields: LogFields = {}): void {
  writer?.(event, fields);
}
