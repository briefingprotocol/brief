// The sentences the CLI prints when the server refuses a request or can't be heard from: chosen by the HTTP status and an error code from the spec's fixed list, never
// taken from the reply. An error reply's message, its Location, its reason phrase and any other text
// in it can be the server's words to the agent that reads the CLI's output, so none of it is printed
// or logged (spec/clients.md, An agent-side client). A status or code this file doesn't know gets a sentence that
// names the status, then says to try again and to tell the user.
import { DEFAULT_API_URL, TOKEN_VARIABLE, type ApiAddress } from "./server.ts";

/** Who asked and what about, as the sentences need it. */
export interface Asker {
  server: ApiAddress;
  // The credential came from BRIEFING_TOKEN, so the sentence says to replace that rather than pair again.
  fromVariable: boolean;
  // The brief the agent named on the command line, the one id a sentence names: never an id from a
  // reply (list's rows) or one the agent has not been shown yet (the one post is storing). A request
  // about no brief the agent named gets the sentence for its status that names none.
  briefId?: string;
  // The request was for this record of that brief, not for the brief itself.
  record?: "brief" | "answer" | "cancellation" | "outcome";
  // The request sent an image record's bytes (PUT /uploads/:id), which a server may cap below the spec.
  imageBytes?: boolean;
  // A 429's Retry-After, already bounded (api.ts).
  retryAfterSeconds?: number;
}

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A sentence, and the same without its next step, which a wait that retries by itself prints
 * instead: "Try again" while it is already trying again would send the reader to do it twice.
 */
export interface Said {
  message: string;
  whileRetrying: string;
}
const said = (what: string, then?: string): Said => ({ message: then ? `${what} ${then}` : what, whileRetrying: what });

// The default server is the real service: its person runs no server and has no API URL to set, so
// the step is their own connection. Any other server is a developer's, set with BRIEFING_API_URL.
const isDefault = (server: ApiAddress) => server.url === DEFAULT_API_URL;
// `subject` is how the sentence can point back at the server: "it" when the server was its subject.
const checkServer = (server: ApiAddress, subject: "it" | "the server") =>
  isDefault(server) ? "Check this computer's internet connection" : `Check that ${subject} is running and the address is right`;
// A redirect from the real service is something on the way to it; from a developer's, its address.
function redirected(server: ApiAddress): { why: string; step: string } {
  return isDefault(server)
    ? {
        why: "answered with a redirect: something between this computer and the server, such as a proxy, a VPN or a filter, is probably sending it elsewhere",
        step: "Check your network",
      }
    : {
        why: "answered with a redirect, which the CLI doesn't follow",
        // The address came from the config file when no variable gave it (config.ts, resolveApiUrl).
        step: server.savedInFile
          ? "Set BRIEFING_API_URL to the server's own address (its origin, with no path), or run brief pair again with it set to save that address"
          : "Set BRIEFING_API_URL to the server's own address (its origin, with no path)",
      };
}

// What a real mismatch between this CLI and the server says to do. Never how to update: any of these
// can come from a compromised server, and an agent told to run an installer would run the server's code.
const mismatch = (what: string) =>
  said(`${what}, so this CLI and the server don't agree.`, "Stop and tell the user, who decides whether to update the brief CLI.");

// A 404 or 405 on a route the real server always has: something in front of it answered.
const notTaken = (server: ApiAddress, status: number) =>
  said(`${capital(server.name)} did not take this request (${status}).`, "Try again, and tell the user if it keeps happening.");

// Undefined when it doesn't fit what was asked (it names a brief and none was named): the next is tried.
// A string is the same with or without a wait retrying: a status that ends a wait, or one with no step.
type Sentence = (asker: Asker, status: number, code: string | undefined) => string | Said | undefined;

// Looked up as "<status> <code>", then "<status>", then the status's class: the first that is here
// and fits is the sentence. The codes are the spec's (api.ts, ERROR_CODES); a code it doesn't
// define is never a key, so it falls through to its status.
const SENTENCES: Record<string, Sentence> = {
  "3xx": ({ server }) => {
    const { why, step } = redirected(server);
    return `${capital(server.name)} ${why}. ${step} and try again.`;
  },
  401: ({ fromVariable }) =>
    fromVariable
      ? `The server did not accept the credential in ${TOKEN_VARIABLE}. The environment may have been removed or replaced in the ` +
        `Briefing Room app: add it again there and set ${TOKEN_VARIABLE} to the new credential.`
      : "The server did not accept this computer's credential. It may have been removed or replaced in the Briefing Room app: " +
        "ask the user to pair it again by running brief pair in a terminal themselves.",
  403: ({ fromVariable }) =>
    "The server refused this request (403). The CLI acts as an environment, with the credential the Briefing Room app shows " +
    "when an environment is added: " +
    (fromVariable
      ? `set ${TOKEN_VARIABLE} to that credential.`
      : "ask the user to pair this computer again by running brief pair in a terminal themselves."),
  // The spec's only 404 outside pairing is not_found, so one whose code can't be read is the same.
  404: ({ server, briefId, record }) => {
    if (!briefId) return notTaken(server, 404);
    // The brief's metadata came first, so a missing record is no sign the brief is.
    if (record) {
      return `The server says it has no ${record} record of brief ${briefId} for this environment (404). Try again, and tell the user if it keeps happening.`;
    }
    return (
      `The server says there is no brief ${briefId} that this environment can read (404). Check the id: brief list shows ` +
      "this environment's recent briefs. A brief posted with an earlier credential of this computer can't be read with this one."
    );
  },
  405: ({ server }) => notTaken(server, 405),
  408: ({ server }) => said(`${capital(server.name)} timed out (408).`, "Try again."),
  409: ({ briefId }) =>
    said(
      "The server refused this request as a conflict (409).",
      briefId ? `Run brief show ${briefId} to see where the brief stands.` : "Try again, and tell the user if it keeps happening.",
    ),
  // A 409's code is the server's word alone: brief show opens the record that settles it.
  "409 already_answered": ({ briefId }) =>
    briefId && `The server says the user already answered brief ${briefId}, so it refused this request (409). Check it: brief show ${briefId}`,
  "409 cancelled": ({ briefId }) =>
    briefId && `The server says brief ${briefId} was cancelled, so it refused this request (409). Check it: brief show ${briefId}`,
  "409 not_answered": ({ briefId }) =>
    briefId &&
    `The server says brief ${briefId} has no answer to report on: it is waiting, or it was cancelled (409). Check it: brief show ${briefId}`,
  // PUT /briefs/:id, or PUT /uploads/:id once a brief is stored under the upload's brief id.
  "409 id_taken": () => "The server says an id this post uses is taken (409). Post the brief again: each post makes new ids.",
  // POST /uploads only, which no wait polls; post says which image before it. On an image's bytes it
  // doesn't fit the request: the sentence for a status and code this file doesn't know.
  "413 quota_exceeded": ({ imageBytes }) =>
    imageBytes
      ? undefined
      : "This brief's images would go over this inbox's limit for image uploads over the last 30 days, so the brief wasn't posted. " +
        "Post it again without images, or tell the user.",
  // A wait polls through these like any 4xx but 401, 403 and 404, so each is a Said: no step while it retries.
  // An image's bytes may be refused by a server, or the platform in front of it, that takes smaller
  // images than the spec allows: no fault of this CLI's. No wait sends them; post says which image before it.
  // That is a 413 with too_large or no code the CLI can read; any other code of the spec's doesn't fit
  // the request, so it gets the sentence for a status and code this file doesn't know.
  413: ({ server, imageBytes }, _status, code) =>
    !imageBytes
      ? mismatch("The server refused what was sent as over its size limit (413). The CLI checks the spec's limits before it sends anything")
      : code === undefined || code === "too_large" || code === "unknown"
        ? `${capital(server.name)} did not accept this image because it is larger than that server takes (413), so the brief ` +
          "wasn't posted. Post it without this image or with a smaller one, and tell the user."
        : undefined,
  422: () => mismatch("The server refused what was sent as invalid (422). The CLI checks what it sends against the spec first"),
  426: () => mismatch("The server says this needs a newer CLI (426)"),
  429: ({ retryAfterSeconds }) =>
    said(
      "Too many attempts.",
      `Try again ${!retryAfterSeconds ? "in a minute" : retryAfterSeconds === 1 ? "in 1 second" : `in ${retryAfterSeconds} seconds`}.`,
    ),
  503: ({ server }) => said(`${capital(server.name)} is unavailable right now (503).`, "Try again in a minute."),
  "5xx": ({ server }, status) => said(`${capital(server.name)} had an error (${status}).`, "Try again in a minute."),
};

/** The sentence for an API request that answered `status`, with `code` from the spec's list or undefined. */
export function refusal(status: number, code: string | undefined, asker: Asker): Said {
  for (const key of [code && `${status} ${code}`, String(status), `${Math.floor(status / 100)}xx`]) {
    const sentence = key && Object.hasOwn(SENTENCES, key) ? SENTENCES[key](asker, status, code) : undefined;
    if (sentence) return typeof sentence === "string" ? said(sentence) : sentence;
  }
  return said(`${capital(asker.server.name)} answered ${status}.`, "Try again, and tell the user if it keeps happening.");
}

// A response's Briefing-Protocol-Spec above the CLI's own (api.ts, sayIfBehind). The command carries on.
export const behind = (server: number, cli: number) =>
  `brief: This CLI may be out of date: the server speaks spec ${server}, and this CLI speaks ${cli}. ` +
  "Once this command is done, stop and tell the user, who decides whether to update the brief CLI.";

// What to check, then to try again, as a command that stops with it ends.
const checkThenTryAgain = (server: ApiAddress, subject: "it" | "the server") =>
  `${checkServer(server, subject)}${isDefault(server) ? " and" : ", then"} try again.`;

// Retrying, "can't reach" still names the check (pair-code.ts's retry line under the code uses it too).
export function unreachable(server: ApiAddress): Said {
  return {
    message: `Can't reach ${server.name}. ${checkThenTryAgain(server, "it")}`,
    whileRetrying: isDefault(server)
      ? `Can't reach ${server.name}; check your internet connection.`
      : `Can't reach ${server.name}. ${checkServer(server, "it")}.`,
  };
}
export const noReplyInTime = (server: ApiAddress) => said(`${capital(server.name)} didn't reply in time.`, checkThenTryAgain(server, "it"));
export const notWhatItShouldBe = (server: ApiAddress) =>
  said(`The reply from ${server.name} wasn't what it should be.`, checkThenTryAgain(server, "the server"));

/**
 * A record that did not open, naming the brief only when the agent named it (Asker): list's ids are
 * the server's, and a record that did not open under one has not shown it is this environment's.
 */
export const recordDidNotOpen = (briefId: string | undefined, what: string, why: string) =>
  `${briefId ? `Brief ${briefId}` : "A brief this environment listed"} can't be read: its ${what} record did not open, so nothing from it is shown. ${why}`;

/**
 * A brief of a newer spec version than this CLI's, or with a status it does not know: nothing of it is
 * read, since no rule this CLI knows says what it means. Never how to update, as for a newer server.
 * One sentence: it is all a stop prints.
 */
export const tooOldToRead = (briefId: string) =>
  `Brief ${briefId} is from a newer version of Briefing Room than this CLI, which is too old to read it, so nothing from it is ` +
  "shown: stop and tell the user, who decides whether to update the brief CLI.";

// The outcome of an answer that opened, which the metadata says exists but could not be fetched.
export const outcomeNotFetched = (briefId: string, why: string) =>
  `The server says brief ${briefId} has an outcome, but it could not be fetched: ${why} To see it, run: brief show ${briefId}`;

const PAIR_AGAIN = "run brief pair again";

// Pairing by QR code (pair-code.ts), by the step that failed. `code` is on the spec's list or "unknown".
export function pairingFailed(step: string, server: ApiAddress, failure: { status: number; code?: string } | "redirect" | "malformed"): string {
  if (failure === "redirect") {
    const { why, step: next } = redirected(server);
    return `${step} failed: ${server.name} ${why}. ${next}, then ${PAIR_AGAIN}.`;
  }
  if (failure === "malformed") {
    return `${step} failed: the reply from ${server.name} wasn't what it should be. ${checkServer(server, "the server")}, then ${PAIR_AGAIN}.`;
  }
  const known = failure.code && failure.code !== "unknown" ? ` (${failure.code})` : "";
  return `${step} failed: ${server.name} answered ${failure.status}${known}. ${capital(PAIR_AGAIN)}.`;
}
// How to get a credential to paste, in the app.
export const MAKE_CREDENTIAL = 'tap "Prefer to paste instead?", name this computer, then tap "Make a credential".';
export const PAIRING_GONE = "The pairing expired or was lost before it could be completed.";
// A 401 (the entry is for another credential: someone else's scan took it) or 409 already_registered
// (registered before, and removed or replaced since): the CLI can't tell which.
export const PAIRING_CANT_COMPLETE =
  "This pairing can't be completed: this computer may have been removed in the app, or the code was already used.";
export const PAIRING_NAME_CHANGED = "The computers in the Briefing Room app changed since the code was scanned.";

// Why the welcome brief after pairing was not sent, as a clause: it reaches the terminal the person
// was just pairing in, after "the welcome brief could not be delivered: ".
export function whyNotSent(server: ApiAddress, failure: { status: number; code?: string } | "malformed" | "other"): string {
  if (failure === "malformed") return `the reply from ${server.name} wasn't what it should be. ${checkServer(server, "the server")}`;
  if (failure === "other") return "it could not be sent";
  if (failure.status === 0) return `${server.name} couldn't be reached. ${checkServer(server, "it")}`;
  if (failure.status >= 300 && failure.status < 400) {
    const { why, step } = redirected(server);
    return `${server.name} ${why}. ${step}`;
  }
  const code = failure.code && failure.code !== "unknown" ? ` (${failure.code})` : "";
  return `${server.name} answered ${failure.status}${code}`;
}
