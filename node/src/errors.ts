import type { Said } from "./refusal.ts";

// An error meant for the user or agent running the CLI: main prints the
// message without a stack trace, exits with exitCode and logs it once
// (src/log.ts).
export class CliError extends Error {
  readonly exitCode: number;
  // What the log keeps in place of the message. A message that quotes the
  // brief, an argument or anything else the log must not hold gives one that
  // only names the field; undefined keeps no message at all.
  readonly logMessage: string | undefined;
  // The event was already logged where it happened, so main logs nothing more.
  readonly logged: boolean;
  // The failure of the last poll when a wait gave up on an unreachable server, for a caller that
  // words that ending for the person instead of the agent (terminal-welcome.ts, whyFailed).
  readonly lastFailure: ApiError | undefined;
  constructor(message: string, options: { exitCode?: number; logMessage?: string; logged?: boolean; lastFailure?: ApiError } = {}) {
    super(message);
    this.lastFailure = options.lastFailure;
    this.exitCode = options.exitCode ?? 1;
    this.logMessage = "logMessage" in options ? options.logMessage : message;
    this.logged = options.logged ?? false;
  }
}

// status is 0 when the server could not be reached at all. The message is the
// CLI's own (refusal.ts), and the log keeps the status and code, never the
// server's text: logMessage is ours or nothing.
export class ApiError extends CliError {
  readonly status: number;
  readonly code: string | undefined;
  readonly retryAfterSeconds: number | undefined;
  // The request was refused or stopped by a wait's deadline, not by the server
  // or the network.
  readonly cutShort: boolean;
  // The message without its next step, for a wait that retries by itself
  // (refusal.ts, Said).
  readonly whileRetrying: string;
  constructor(
    message: string | Said,
    status: number,
    options: { code?: string; retryAfterSeconds?: number; logMessage?: string; cutShort?: boolean } = {},
  ) {
    const said = typeof message === "string" ? { message, whileRetrying: message } : message;
    super(said.message, { logMessage: options.logMessage });
    this.status = status;
    this.code = options.code;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.cutShort = options.cutShort ?? false;
    this.whileRetrying = said.whileRetrying;
  }

  // Whether a long wait should keep polling. Only a credential the server does
  // not accept, a request it refuses, a brief that doesn't exist, or a redirect
  // (a wrong URL) can't pass. Each ends the wait as an error, exit 1: a 404 is
  // the server's word alone, so it is never taken for a cancellation.
  get retryable(): boolean {
    return ![401, 403, 404].includes(this.status) && !(this.status >= 300 && this.status < 400);
  }
}
