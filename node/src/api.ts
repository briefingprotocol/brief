import { z } from "zod";
import { UNKNOWN_STATUS, type Brief, type BriefResponse, type Content, type ListedBrief, type Status } from "./brief.ts";
import type { ApiAddress } from "./server.ts";
import {
  CONTENT_SPEC,
  CryptoError,
  RECORD_CAPS,
  briefKeys,
  isBriefId,
  openAnswer,
  openCancellation,
  openOutcome,
  openOwnBrief,
  recordHash,
  sealCancellation,
  sealOutcome,
  type BriefKeys,
  type Credential,
} from "./crypto.ts";
import { ApiError, CliError } from "./errors.ts";
import { isUploadId, readCancellation, readContent, readOutcome, readResponse } from "./plaintext.ts";
import {
  behind,
  noReplyInTime,
  notWhatItShouldBe,
  outcomeNotFetched,
  recordDidNotOpen,
  refusal,
  tooOldToRead,
  unreachable,
  type Asker,
} from "./refusal.ts";

// The spec version this CLI was built against (spec/README.md, Spec version). Every request says
// it, and every response says the server's.
export const SPEC = 1;
export const SPEC_HEADER = "Briefing-Protocol-Spec";
const BRIEF_SPEC_HEADER = "Briefing-Protocol-Brief-Spec";
const RECORD_TYPE = "application/octet-stream";

// How many briefs list asks for (`GET /briefs?newest=n`), opens and prints.
const LIST_LIMIT = 20;

// Said once per command, however many requests it makes: a wait polls for hours.
let saidBehind = false;

// The CLI and the skill stay as installed, so a newer server is the only sign they are behind.
// stderr only: stdout is what agents parse.
export function sayIfBehind(res: Response): void {
  // Digits only, so what is printed is a number and nothing else the server wrote.
  const header = res.headers.get(SPEC_HEADER) ?? "";
  const server = /^[0-9]{1,9}$/.test(header) ? Number(header) : 0;
  if (saidBehind || server <= SPEC) return;
  saidBehind = true;
  console.error(behind(server, SPEC));
}

// The spec's form, ISO 8601 in UTC with whole seconds, on a date that exists.
const timestamp = z
  .string()
  .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
  .refine((text) => {
    const date = new Date(text);
    return !Number.isNaN(date.getTime()) && date.toISOString() === `${text.slice(0, -1)}.000Z`;
  });

// Every JSON reply is checked against these before anything uses it. One that fails is a reply
// that is not what it should be: a wait retries it like a 5xx, anything else ends with one error
// that quotes nothing of it. Unknown fields are dropped.
const STATUSES: readonly Status[] = ["waiting", "answered", "done", "cancelled"];
const metaSchema = z.object({
  id: z.string().refine(isBriefId),
  status: z.enum(STATUSES),
  spec: z.number().int().positive(),
  environment: z.object({ keyId: z.string(), name: z.string(), nameTag: z.string() }),
  createdAt: timestamp,
  answeredAt: timestamp.nullable(),
  pickedUpAt: timestamp.nullable(),
  doneAt: timestamp.nullable(),
  cancelledAt: timestamp.nullable(),
  outcomeAt: timestamp.nullable(),
});
// The metadata fields every spec version keeps (spec/README.md, Spec version), but `records`, which
// the CLI never reads. Only these are checked before a brief's record has opened, since the rest may
// have another shape in a later spec version, and a later spec version may add a status: so here it is any string.
const keptMetaSchema = metaSchema.pick({ id: true, spec: true, environment: true, createdAt: true }).extend({ status: z.string() });
// The metadata of a listed brief whose sealed content is of a later spec version, or whose status this
// CLI does not know: a timestamp it can't read is null, and the status is any string, which list
// shows as UNKNOWN_STATUS, never as the server wrote it.
const unknownTimestamp = timestamp.nullable().catch(null);
const unfamiliarMetaSchema = metaSchema.extend({
  status: z.string(),
  answeredAt: unknownTimestamp,
  pickedUpAt: unknownTimestamp,
  doneAt: unknownTimestamp,
  cancelledAt: unknownTimestamp,
  outcomeAt: unknownTimestamp,
});
// list checks each row it uses, not the whole reply: see listBriefs.
const listSchema = z.object({ briefs: z.array(z.unknown()) });
// Only the id: a field an older server adds, such as an address to send the bytes to, is dropped unread.
const reservationSchema = z.object({ id: z.string().refine(isUploadId) });
const receiptSchema = z.object({ id: z.string(), size: z.number() });

/** What the server keeps in the clear about a brief (the spec's Brief metadata), as checked. */
export type Meta = z.infer<typeof metaSchema>;
/** Metadata of which only the fields every spec version keeps are checked: its status may be any string. */
export interface KeptMeta {
  status: string;
  createdAt: string;
  reply: unknown;
}
/** A brief record that opened: its bytes, which an answer names, and its content. */
export interface OpenedBrief {
  record: Buffer;
  content: Content;
}

type RecordName = "record" | "answer" | "cancellation" | "outcome";

// The spec's size caps, so a reply is never read past what the record asked for can be.
const CAP: Record<RecordName, number> = {
  record: RECORD_CAPS.brief,
  answer: RECORD_CAPS.answer,
  outcome: RECORD_CAPS.outcome,
  cancellation: RECORD_CAPS.cancellation,
};
// JSON replies and error bodies are small: a list of briefs is a few hundred bytes a brief.
export const JSON_CAP = 1024 * 1024;
// No request runs longer than this but an upload's bytes; a wait's deadline can cut one shorter. The
// upload gets longer, for 10 MB on a slow connection.
export const REQUEST_MS = 60_000;
const UPLOAD_MS = 300_000;
// An error's code is a detail: the status says what happened. Its body gets this long.
const ERROR_DETAILS_MS = 5_000;
// The most of a server's Retry-After that is honoured: past it, a timer overflows and fires at once.
const MAX_RETRY_AFTER_SECONDS = 300;

// The error codes the spec defines. Only one of these, or UNKNOWN_CODE for anything else, is
// kept of an error reply, so the server's own text never reaches the output or the log.
const ERROR_CODES = new Set([
  "unauthorized",
  "forbidden",
  "not_admitted",
  "not_found",
  "invalid",
  "too_large",
  "quota_exceeded",
  "upgrade_required",
  "rate_limited",
  "already_answered",
  "cancelled",
  "not_answered",
  "already_registered",
  "id_taken",
  "method_not_allowed",
  "unavailable",
  "no_pairing",
  "no_key",
  "pairing_used",
  "name_changed",
  "device_removed",
  "no_link",
  "link_used",
  "own_device",
  "push_token_taken",
]);
const UNKNOWN_CODE = "unknown";

export function errorCode(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" && ERROR_CODES.has(value) ? value : UNKNOWN_CODE;
}

/** A reply that is not what it should be: 502, so a wait retries it as a fault that can pass. */
export class MalformedReply extends ApiError {
  constructor(server: ApiAddress) {
    super(notWhatItShouldBe(server), 502, {
      logMessage: "The server sent a reply that is not what it should be.",
    });
  }
}

// Reads a body, cancelling the read once it is past `cap`: null then.
export async function readCapped(res: Response, cap: number): Promise<Buffer | null> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > cap) {
      void reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
}

/**
 * The brief of the spec's "The brief", in its order, from the metadata and the opened records.
 * `id` is the one the command asked for (or made), never the reply's: it is what the agent is told
 * to run `brief done` with.
 */
export function assemble<S extends string = Status>(
  id: string,
  meta: Omit<Meta, "status"> & { status: S },
  content: Content,
  environment: string | undefined,
  opened: Pick<Brief, "cancelReason" | "response" | "outcome"> = { cancelReason: null, response: null, outcome: null },
): Omit<Brief, "status"> & { status: S } {
  return {
    id,
    status: meta.status,
    // The copy inside the record is the one to trust; the server's is what the CLI declared.
    spec: content.spec,
    title: content.title,
    body: content.body,
    repo: content.repo,
    branch: content.branch,
    agent: content.agent,
    // The name this computer saved when it was paired by QR code, never the server's (left out
    // when there is none), which no key the CLI holds can check.
    environment,
    createdAt: meta.createdAt,
    answeredAt: meta.answeredAt,
    pickedUpAt: meta.pickedUpAt,
    doneAt: meta.doneAt,
    cancelledAt: meta.cancelledAt,
    cancelReason: opened.cancelReason,
    points: content.points,
    response: opened.response,
    outcome: opened.outcome,
  };
}

/**
 * An upload's receipt must name the upload completed and the size sent; anything else is a reply
 * that is not what it should be. Exported for other callers that upload as the CLI does.
 */
export function checkReceipt(server: ApiAddress, reply: unknown, id: string, size: number): void {
  const receipt = receiptSchema.safeParse(reply);
  if (!receipt.success || receipt.data.id !== id || receipt.data.size !== size) throw new MalformedReply(server);
}

/**
 * Opens a record: one that does not open is an error that says which and quotes nothing from it.
 * `named` is the brief's id when the agent named it, for the sentence (refusal.ts).
 */
function opening<T>(named: string | undefined, what: string, open: () => T): T {
  try {
    return open();
  } catch (err) {
    if (!(err instanceof CryptoError)) throw err;
    throw new CliError(recordDidNotOpen(named, what, err.message), { logMessage: `The ${what} record did not open (${err.refusal}).` });
  }
}

/**
 * The server, as the commands see it. The brief methods return the brief of the spec's "The
 * brief", put together from the metadata and the records they fetched and opened: every record is
 * opened here, in the spec's order, and a refusal ends the command before anything of it is used.
 */
export class Api {
  readonly server: ApiAddress;
  readonly credential: Credential;
  // Only for messages: whether the credential came from BRIEFING_TOKEN or the config file.
  readonly fromVariable: boolean;
  // The name the person confirmed on the phone when this computer was paired by QR code, saved in
  // the config file; undefined when it was paired by pasting, or for BRIEFING_TOKEN.
  readonly environmentName: string | undefined;
  // When a wait ends, as a time in ms: no metadata request, and no fetch of the brief record while
  // the brief is still waiting, runs past it or starts after it. The answer or cancellation a poll has
  // found, and the brief record when that poll found it, are not cut off: each has only its own time
  // limit, so a record that exists is delivered. An upload is held to it too, its bytes' PUT included:
  // the welcome brief gives its demo image's upload one, so a server that stalls can't hold the brief up.
  deadline = Infinity;
  // Fetches `getBrief` let fail and went on without (an outcome, a second look at the metadata), so
  // a wait does not log a poll that had one as recovered.
  fetchesLetFail = 0;

  constructor(server: ApiAddress, credential: Credential, options: { fromVariable?: boolean; environmentName?: string } = {}) {
    this.server = server;
    this.credential = credential;
    this.fromVariable = options.fromVariable ?? false;
    this.environmentName = options.environmentName;
  }

  /** The brief's metadata. A reply that names any other brief is not what it should be. */
  async getMeta(id: string): Promise<Meta> {
    return this.metaOf(id, await this.request("GET", `/briefs/${encodeURIComponent(id)}`, { about: { briefId: id } }));
  }

  /**
   * The brief's metadata with only the fields every spec version keeps checked, as it must be read
   * before the brief record has said which spec version the brief is of: `readable` checks the rest.
   */
  async getKeptMeta(id: string): Promise<KeptMeta> {
    const reply = await this.request("GET", `/briefs/${encodeURIComponent(id)}`, { about: { briefId: id } });
    const kept = this.check(keptMetaSchema, reply);
    if (kept.id !== id) throw new MalformedReply(this.server);
    return { status: kept.status, createdAt: kept.createdAt, reply };
  }

  /**
   * Fetches and opens the brief record: its bytes, which the answer names, and its content.
   * `heldToDeadline`: the wait's deadline cuts the fetch, as it does a poll.
   */
  async openBriefRecord(id: string, heldToDeadline = false): Promise<OpenedBrief> {
    const record = await this.getRecord(id, "record", true, heldToDeadline);
    return { record, content: opening(id, "brief", () => readContent(openOwnBrief(this.credential, id, record))) };
  }

  /**
   * The rest of the metadata, once the brief record has opened. A brief of a newer spec version, or a
   * status this CLI does not know, stops the command: no rule it knows says what that brief, or its
   * answer, means.
   */
  readable(id: string, kept: KeptMeta, opened: OpenedBrief): Meta {
    if (opened.content.spec > CONTENT_SPEC || !STATUSES.includes(kept.status as Status)) {
      throw new CliError(tooOldToRead(id), { logMessage: "This CLI is too old to read the brief." });
    }
    return this.metaOf(id, kept.reply);
  }

  /**
   * The spec's "The brief record first": the metadata every spec version keeps, then the brief
   * record opened, and only then the rest of the metadata, before any other record is requested.
   */
  async openBrief(id: string): Promise<{ meta: Meta; opened: OpenedBrief }> {
    const kept = await this.getKeptMeta(id);
    const opened = await this.openBriefRecord(id);
    return { meta: this.readable(id, kept, opened), opened };
  }

  /**
   * The whole brief: the opened brief record, and its answer, outcome or cancellation when the
   * metadata says it has one. Fetching the answer of an answered brief makes it done, so the
   * metadata is read again.
   */
  async getBrief(id: string, meta: Meta, opened: OpenedBrief): Promise<Brief> {
    const keys = this.keys(id);
    const { record: briefRecord, content } = opened;
    let response: BriefResponse | null = null;
    let outcome: string | null = null;
    let cancelReason: string | null = null;

    if (meta.status === "answered" || meta.status === "done") {
      const answer = await this.getRecord(id, "answer");
      response = opening(id, "answer", () => readResponse(openAnswer(keys, answer, recordHash(briefRecord)), content));
      if (meta.status === "answered") meta = await this.lookAgain(id, meta);
      if (meta.outcomeAt) outcome = await this.outcomeOf(id, keys, answer);
    } else if (meta.status === "cancelled") {
      const record = await this.getRecord(id, "cancellation");
      cancelReason = opening(id, "cancellation", () => readCancellation(openCancellation(keys, record)));
    }
    return assemble(id, meta, content, this.environmentName, { cancelReason, response, outcome });
  }

  // The outcome attached to an opened answer. The answer is what was asked for, so an outcome that
  // can't be fetched is said and left out rather than losing it; one that doesn't open still ends it.
  private async outcomeOf(id: string, keys: BriefKeys, answer: Buffer): Promise<string | null> {
    let record: Buffer;
    try {
      record = await this.getRecord(id, "outcome");
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      this.fetchesLetFail++;
      console.error(outcomeNotFetched(id, err.message));
      return null;
    }
    return opening(id, "outcome", () => readOutcome(openOutcome(keys, record, recordHash(answer))));
  }

  // The second look after an answer has opened, so the brief shows as done. The answer is in hand,
  // so a second look that fails for any reason (a reply that is not what it should be, a 5xx, no
  // reply in time, no connection), or says anything but done or answered, keeps the first: the
  // server can't turn an opened answer into a cancellation, and one bad moment can't lose it.
  private async lookAgain(id: string, first: Meta): Promise<Meta> {
    try {
      const again = await this.getMeta(id);
      return again.status === "done" || again.status === "answered" ? again : first;
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      this.fetchesLetFail++;
      return first;
    }
  }

  /**
   * The newest briefs this environment stored, of any status, in the order the server gives them,
   * each with its brief record opened. No answers are fetched. A brief from a later spec version has
   * only the fields every spec version keeps, and no points.
   */
  async listBriefs(): Promise<ListedBrief[]> {
    // The plain list holds the briefs that have waited longest before the newest others, so it is
    // not the newest when more than 500 wait: `newest` asks for exactly those.
    const { briefs } = this.check(listSchema, await this.request("GET", `/briefs?newest=${LIST_LIMIT}`));
    // Only the rows printed are checked, however long the reply is: the metadata every spec version keeps
    // before any record is fetched, the rest of a row once its record has opened. The first failure to arrive ends it.
    const rows = briefs.slice(0, LIST_LIMIT).map((row) => ({ row, kept: this.check(keptMetaSchema, row) }));
    return Promise.all(
      rows.map(async ({ row, kept: { id, status } }) => {
        // The id can only come from the reply here; its shape is checked, and the record must open under
        // it. Until it has, no sentence names it.
        const record = await this.getRecord(id, "record", false);
        const content = opening(undefined, "brief", () => readContent(openOwnBrief(this.credential, id, record)));
        // The sealed spec version, never the server's, says how the rest of the metadata is read. A status
        // this CLI does not know is read as a newer spec version's metadata is, and shown as one fixed word.
        const known = STATUSES.includes(status as Status);
        const meta = this.check(known && content.spec <= CONTENT_SPEC ? metaSchema : unfamiliarMetaSchema, row);
        const listed = { ...meta, status: known ? (status as Status) : UNKNOWN_STATUS } satisfies { status: ListedBrief["status"] };
        const { cancelReason, response, outcome, ...rest } = assemble(id, listed, content, this.environmentName);
        return rest;
      }),
    );
  }

  /**
   * Whether the server answers this environment's credential, for `brief when`: the cheapest read
   * there is, the newest brief's metadata, checked only for the list's shape and nothing opened.
   */
  async reach(): Promise<void> {
    this.check(listSchema, await this.request("GET", "/briefs?newest=1"));
  }

  /**
   * Uploads an image record of brief `briefId`, both steps to this server as every other request:
   * create the upload with the record's size, then PUT the record to it. Returns the upload's id once
   * the server's receipt names it and the size sent.
   */
  async uploadRecord(briefId: string, record: Uint8Array): Promise<string> {
    const json = { size: record.byteLength, briefId };
    // Created is 201 and the receipt 200: any other 2xx is a reply that is not what it should be.
    const { id } = this.check(reservationSchema, await this.request("POST", "/uploads", { json, statuses: [201] }));
    const receipt = await this.request("PUT", `/uploads/${encodeURIComponent(id)}`, {
      send: record,
      limitMs: UPLOAD_MS,
      statuses: [200],
      about: { imageBytes: true },
    });
    checkReceipt(this.server, receipt, id, record.byteLength);
    return id;
  }

  /** Stores a sealed brief record under the id the CLI made, declaring its spec version in the clear. */
  async storeBrief(id: string, record: Uint8Array, spec: number): Promise<Meta> {
    // Stored is 201, or 200 for the same bytes again: a 202 or any other 2xx stored nothing the
    // spec promises, so it is a reply that is not what it should be. A refusal names no brief: the
    // agent has not been shown this id yet, and there is nothing of it to check.
    const reply = await this.request("PUT", `/briefs/${encodeURIComponent(id)}`, {
      send: record,
      headers: { [BRIEF_SPEC_HEADER]: String(spec) },
      statuses: [200, 201],
    });
    return this.metaOf(id, reply);
  }

  /** Withdraws a waiting brief. A cancelled brief always has a cancellation record, reason or not. */
  async cancelBrief(id: string, reason: string | null): Promise<Meta> {
    return this.metaOf(
      id,
      await this.request("POST", `/briefs/${encodeURIComponent(id)}/cancellation`, { send: sealCancellation(this.keys(id), { reason }), about: { briefId: id } }),
    );
  }

  /**
   * Attaches an outcome to an answered brief whose brief record has opened, naming the answer record
   * it follows. The answer is fetched and opened again first, so the outcome is bound to the answer
   * the server holds.
   */
  async attachOutcome(id: string, text: string, opened: OpenedBrief): Promise<Meta> {
    const keys = this.keys(id);
    const answer = await this.getRecord(id, "answer");
    opening(id, "answer", () => readResponse(openAnswer(keys, answer, recordHash(opened.record)), opened.content));
    return this.metaOf(
      id,
      await this.request("POST", `/briefs/${encodeURIComponent(id)}/outcome`, { send: sealOutcome(keys, recordHash(answer), { text }), about: { briefId: id } }),
    );
  }

  private keys(id: string): BriefKeys {
    // Commands check the id's shape first, so this can't refuse it.
    return briefKeys(this.credential, id);
  }

  private check<T>(schema: z.ZodType<T>, reply: unknown): T {
    const parsed = schema.safeParse(reply);
    if (!parsed.success) throw new MalformedReply(this.server);
    return parsed.data;
  }

  private metaOf(id: string, reply: unknown): Meta {
    const meta = this.check(metaSchema, reply);
    if (meta.id !== id) throw new MalformedReply(this.server);
    return meta;
  }

  // `named`: the agent named this brief, so a refusal may name it (list's ids are the server's).
  private async getRecord(id: string, name: RecordName, named = true, heldToDeadline = false): Promise<Buffer> {
    const about = named ? { briefId: id, record: name === "record" ? ("brief" as const) : name } : undefined;
    return (await this.request("GET", `/briefs/${encodeURIComponent(id)}/${name}`, { returns: name, about, heldToDeadline })) as Buffer;
  }

  /**
   * One API request. With `returns`, the reply is that record's bytes, read up to its cap;
   * otherwise it is JSON, unchecked: callers check its shape. Reading the body is part of the
   * request, so a connection cut mid-body, or a reply past the time limit, is a server that can't
   * be reached. A status that is not a success is the result as soon as it is known: what its body
   * adds is detail, and a body that stalls or breaks only leaves the detail out. `about` is the brief
   * the agent named and the record of it the request is for, for the sentence a refusal gets.
   */
  private async request(
    method: string,
    path: string,
    options: {
      json?: unknown;
      send?: Uint8Array;
      headers?: Record<string, string>;
      returns?: RecordName;
      // A record request that the wait's deadline cuts too, as every JSON request's is.
      heldToDeadline?: boolean;
      // The request's own time limit, when it is not REQUEST_MS.
      limitMs?: number;
      statuses?: number[];
      about?: Pick<Asker, "briefId" | "record" | "imageBytes">;
    } = {},
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      [SPEC_HEADER]: String(SPEC),
      authorization: `Bearer ${this.credential.serverToken}`,
      ...options.headers,
    };
    let body: string | Uint8Array<ArrayBuffer> | undefined;
    if (options.send) {
      headers["content-type"] = RECORD_TYPE;
      body = new Uint8Array(options.send);
    } else if (options.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(options.json);
    }

    // Whole milliseconds, as timers take them. A record is held to the wait's deadline only when asked (above).
    const untilDeadline = options.returns && !options.heldToDeadline ? Infinity : Math.ceil(this.deadline - Date.now());
    const ownLimit = options.limitMs ?? REQUEST_MS;
    const limit = Math.min(ownLimit, untilDeadline);
    const byDeadline = untilDeadline < ownLimit;
    if (limit <= 0) throw this.unreachable(true, true);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limit);
    try {
      let res: Response;
      try {
        // A redirect could carry the token somewhere else, so it is never followed.
        res = await fetch(`${this.server.url}/api/v1${path}`, { method, headers, body, redirect: "manual", signal: controller.signal });
      } catch {
        throw this.unreachable(controller.signal.aborted, byDeadline);
      }
      sayIfBehind(res);
      if (res.status >= 300 && res.status < 400) {
        void res.body?.cancel().catch(() => {});
        throw this.failure(res, undefined, options.about);
      }
      if (!res.ok) throw this.failure(res, await errorCodeOf(res, () => controller.abort()), options.about);
      if (options.statuses && !options.statuses.includes(res.status)) {
        void res.body?.cancel().catch(() => {});
        throw new MalformedReply(this.server);
      }

      let bytes: Buffer | null;
      try {
        bytes = await readCapped(res, options.returns ? CAP[options.returns] : JSON_CAP);
      } catch {
        throw this.unreachable(controller.signal.aborted, byDeadline);
      }
      // A captive portal's page, a record over its cap or a body that is not JSON: all can pass.
      if (bytes === null) throw new MalformedReply(this.server);
      if (options.returns) {
        if (mediaType(res.headers.get("content-type")) !== RECORD_TYPE) throw new MalformedReply(this.server);
        return bytes;
      }
      const json = parseJson(bytes);
      if (json === undefined) throw new MalformedReply(this.server);
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  // cutShort when the time that ran out was the wait's deadline, not the request's own limit.
  private unreachable(timedOut: boolean, byDeadline: boolean): ApiError {
    return new ApiError(
      timedOut ? noReplyInTime(this.server) : unreachable(this.server),
      0,
      { logMessage: timedOut ? "The server did not reply in time." : "Can't reach the server.", cutShort: timedOut && byDeadline },
    );
  }

  // A status that is not a success, in the CLI's own words (refusal.ts). Of the reply only the
  // status, a code from the spec's list and a bounded Retry-After are used.
  private failure(res: Response, code: string | undefined, about: Pick<Asker, "briefId" | "record" | "imageBytes"> = {}): ApiError {
    const retryAfterSeconds = res.status === 429 ? retryAfter(res) : undefined;
    const message = refusal(res.status, code, { server: this.server, fromVariable: this.fromVariable, ...about, retryAfterSeconds });
    const logMessage =
      res.status === 401
        ? `The server did not accept the credential${this.fromVariable ? " in BRIEFING_TOKEN" : ""}.`
        : res.status >= 300 && res.status < 400
          ? "The server redirected."
          : res.status === 403
            ? "The server refused the credential."
            : res.status === 429
              ? "Too many attempts."
              : undefined;
    return new ApiError(message, res.status, { code, retryAfterSeconds, logMessage });
  }
}

/**
 * A 429's Retry-After as HTTP's delay-seconds, digits only, with no upper bound: a date or anything
 * else is as if absent. Each caller bounds it.
 */
export function delaySeconds(res: Response): number | undefined {
  const value = res.headers.get("retry-after");
  return value !== null && /^[0-9]+$/.test(value) ? Number(value) : undefined;
}

/** A 429's Retry-After in whole seconds, clamped; undefined when it gives none. */
function retryAfter(res: Response): number | undefined {
  // Digits too many for a number are Infinity, which is clamped like any other large value.
  const seconds = delaySeconds(res);
  return seconds ? Math.min(seconds, MAX_RETRY_AFTER_SECONDS) : undefined;
}

// An error body's code, if it arrives whole, in time and as JSON with a string `error.code`: that
// code when the spec defines it, UNKNOWN_CODE when it doesn't. Undefined otherwise, and the rest
// of the body is abandoned. Nothing else of the body leaves here.
export async function errorCodeOf(res: Response, abandon: () => void): Promise<string | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const bytes = await Promise.race([
    readCapped(res, JSON_CAP).catch(() => null),
    new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ERROR_DETAILS_MS))),
  ]);
  clearTimeout(timer);
  if (!bytes) {
    abandon();
    return undefined;
  }
  const error = (parseJson(bytes) as { error?: unknown } | undefined)?.error;
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" ? errorCode(code) : undefined;
}

// A Content-Type's type and subtype, which are not case-sensitive, without its parameters. Only
// HTTP's white space, space and tab, is trimmed: not all that JavaScript's trim() takes.
function mediaType(header: string | null): string | undefined {
  return header?.split(";")[0].replace(/^[ \t]+|[ \t]+$/g, "").toLowerCase();
}

// ignoreBOM keeps a leading byte order mark as U+FEFF, which JSON.parse refuses: strict UTF-8 does not
// begin with one.
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// undefined for an empty body or one that is not JSON in strict UTF-8, a success's or an error's: a
// lenient decoder would put U+FFFD in place of a bad byte and hand on a value, a status say, that was
// never sent.
export function parseJson(bytes: Buffer): unknown {
  try {
    return bytes.length ? JSON.parse(UTF8.decode(bytes)) : undefined;
  } catch {
    return undefined;
  }
}
