// A small in-memory stand-in for the Briefing Room API, so the built CLI can be tested without the
// real server. It speaks the spec's API (spec/relay.md): metadata as JSON, records as raw
// bytes it stores and serves exactly, reading only their clear header. Status codes, error codes
// and messages follow the spec and the server, so what the CLI prints here is
// what it prints in production. Like the server, it can open nothing: tests that need the phone
// use test/phone.ts, which calls these endpoints with crypto-device.ts.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ENTRIES, isDate } from "../src/changelog.ts";

export type Status = "waiting" | "answered" | "done" | "cancelled";

export interface Environment {
  id: string;
  inbox: string;
  keyId: string;
  name: string;
  nameTag: string;
  tokenHash: string;
  createdAt: string;
  lastSeenAt: string | null;
  live: boolean;
}

export interface StoredBrief {
  id: string;
  inbox: string;
  // The environment that stored it, which alone reaches it with an environment's token.
  environmentId: string;
  status: Status;
  spec: number;
  environment: { keyId: string; name: string; nameTag: string };
  createdAt: string;
  answeredAt: string | null;
  pickedUpAt: string | null;
  doneAt: string | null;
  cancelledAt: string | null;
  outcomeAt: string | null;
  record: Buffer;
  answer?: Buffer;
  cancellation?: Buffer;
  outcome?: Buffer;
}

export interface Upload {
  id: string;
  environmentId: string;
  // The brief it was created for.
  briefId: string;
  size: number;
  bytes?: Buffer;
}

// How a GET /briefs/:id can fail before it succeeds: a dropped connection, a
// status code (with Retry-After 1 for 429), a 200 that is an HTML page, no reply
// at all ("hang"), or headers and half a body before the connection drops ("cut").
// "pass" answers as usual, so a failure can be aimed at a later read. An object is a
// status with its own headers (a 3xx gets a Location), whose error body never ends
// ("stall") or breaks off ("cut").
export type GetFailure =
  | "unreachable"
  | "html"
  | "hang"
  | "cut"
  | "pass"
  | number
  | { status: number; body?: "stall" | "cut"; headers?: Record<string, string> };

// A lie the stub tells: every 2xx JSON reply to a request whose method and path (under
// /api/v1) match is replaced by what `rewrite` returns, sent with `status` when one is given.
// `n` counts the matching requests from 0, so a lie can start or stop part way.
export interface Lie {
  method: string;
  path: RegExp;
  rewrite: (body: any, n: number) => unknown;
  status?: number;
  seen: number;
}

// How one pairing request (`leave`: PUT /one-time-keys/:id, `read`: GET /pairings/:id, `register`: POST /pairings/:id/environment) can go
// before it is answered as usual: a dropped connection, no reply at all ("hang"), a 200 that is an HTML
// page, headers and half a body before the connection drops ("cut"), the request handled and then its
// reply lost ("lost": a registration commits), or a status with an error code (a 429 gets Retry-After 1
// unless it says otherwise). "pass" answers as usual, so a failure can be aimed at a later request.
// A status may carry its own error `message` (where `$PATH` stands for the request's path), a
// `location`, or a `body` in place of the error: a string or bytes are sent as they are, anything else as JSON.
export type PairingFailure =
  | "unreachable"
  | "hang"
  | "html"
  | "cut"
  | "lost"
  | "pass"
  | number
  | { status: number; code?: string; retryAfter?: string; message?: string; location?: string; body?: unknown };

// An injected failure of any API request whose route matches: its status, and optionally its error
// code (by default `failureCode`, which the spec doesn't define), the error's message (`$PATH` is
// the request's path) and a Location header. `html` is a page sent in place of the error, as a
// platform in front of a server answers before the server does.
export interface Failing {
  path: RegExp;
  status: number;
  code?: string;
  message?: string;
  location?: string;
  html?: string;
}

// Text a hostile server writes wherever it can outside a sealed record: `text` in every error reply's
// message (and a second message beside the error), `header` (a header can't hold control characters)
// as every error's reason phrase, a redirect's Location and a 429's Retry-After.
export interface Planted {
  text: string;
  header: string;
}

// A sealed credential left by the phone, with the registration it carries, as the server holds it until it is read.
export interface PendingPairing {
  inbox: string;
  sealedCredential: string;
  codeTag: string;
  keyId: string;
  name: string;
  nameTag: string;
  tokenHash: string;
  replaces: string | null;
}

const LIE = Symbol("lie");
const PLANT = Symbol("plant");

type RecordName = "record" | "answer" | "cancellation" | "outcome";

const HEADER_LENGTH = 53;
const TYPE_BYTE = { record: 1, answer: 3, outcome: 4, cancellation: 5 } as const;
const CAPS = { record: 4 * 1024 * 1024, answer: 256 * 1024, outcome: 16 * 1024, cancellation: 4 * 1024 };
const UPLOAD_CAP = 10 * 1024 * 1024 + 81;
const BRIEF_ID = /^br_[a-z0-9]{20}$/;
const KEY_ID = /^ek_[a-z0-9]{25}$/;
const PAIRING_ID = /^pa_[0-9a-f]{64}$/;

export class StubServer {
  url = "";
  readonly inboxes = new Map<string, string>(); // phone token -> inbox id
  readonly environments = new Map<string, Environment>(); // environment id -> environment
  readonly briefs = new Map<string, StoredBrief>();
  readonly uploads = new Map<string, Upload>();
  // `url` is the whole request target, query included; `path` its path alone.
  readonly requests: {
    method: string;
    url: string;
    path: string;
    authorization?: string;
    spec?: string;
    briefSpec?: string;
    headers: IncomingMessage["headers"];
  }[] = [];
  // Every key id and token hash ever registered: neither is ever taken again.
  private readonly registered = new Set<string>();
  // What the server says of itself on every API response, as the server does: Briefing-Protocol-Spec,
  // and the newest entry it implements in full as Briefing-Protocol-Version. No client reads either.
  spec = 1;
  date = ENTRIES[ENTRIES.length - 1].date;
  readonly getFailures: GetFailure[] = [];
  // brief id -> [metadata polls left before it is answered, the answer record to store then]
  readonly answerAfter = new Map<string, [number, Buffer]>();
  readonly lies: Lie[] = [];
  // API requests whose route (under /api/v1) matches are answered only after `ms`.
  readonly slow: { path: RegExp; ms: number }[] = [];
  // API requests whose route (under /api/v1) matches are answered with this status, an injected failure.
  readonly failing: Failing[] = [];
  // Called, and awaited, with each API request's method and route before it is answered.
  onRequest: ((method: string, route: string) => unknown) | undefined;
  // The Content-Type of every record and upload the stub returns.
  recordType = "application/octet-stream";
  // The error code of an injected failure: not one the spec defines, and text the server chose.
  failureCode = "stub failure: SERVER-TEXT";
  // While set, every reply that is not a success carries this text: see Planted.
  planted: Planted | undefined;
  // Every failure injected by `failing` or `getFailures` (a status) that was actually
  // served, so a test can prove the reply it planted was sent, not refused locally before any request.
  readonly served: { method: string; route: string; status: number; code?: string }[] = [];
  // Pending pairings by pairing id. A test removes one to make it expire or be evicted.
  readonly oneTimeKeys = new Map<string, { key: string; expiresAt: number }>();
  readonly pairings = new Map<string, PendingPairing>();
  readonly pairingFailures: { leave: PairingFailure[]; read: PairingFailure[]; register: PairingFailure[] } = { leave: [], read: [], register: [] };
  // What the server serves under /welcome/, the welcome brief's demo images: copies of the real files, or
  // other bytes. A name that isn't here is a 404.
  demoImages = new Map(
    ["swipe-right.png", "swipe-left.png", "swipe-down.png"].map((name) => [name, readFileSync(new URL(name, import.meta.url))]),
  );
  private server: Server | undefined;
  private seq = 0;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => send(res, 500, { error: { code: "internal", message: String(err) } }));
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise((resolve) => this.server?.close(resolve));
  }

  private sendRecord(res: ServerResponse, bytes: Buffer): void {
    res.writeHead(200, { "content-type": this.recordType });
    res.end(bytes);
  }

  lie(method: string, path: RegExp, rewrite: (body: any, n: number) => unknown, status?: number): void {
    this.lies.push({ method, path, rewrite, status, seen: 0 });
  }

  requestCount(method: string, path: string): number {
    return this.requests.filter((r) => r.method === method && r.path === path).length;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url!, "http://stub").pathname;
    if (this.planted) (res as any)[PLANT] = this.planted;
    this.requests.push({
      method: req.method!,
      url: req.url!,
      path,
      authorization: req.headers.authorization,
      spec: req.headers["briefing-protocol-spec"] as string | undefined,
      briefSpec: req.headers["briefing-protocol-brief-spec"] as string | undefined,
      headers: req.headers,
    });
    const body = await readBody(req);

    // The site's static files, outside the API.
    if (req.method === "GET" && path.startsWith("/welcome/")) {
      const image = this.demoImages.get(path.slice("/welcome/".length));
      if (!image) return send(res, 404, {});
      res.writeHead(200, { "content-type": "image/png" });
      return void res.end(image);
    }

    res.setHeader("briefing-protocol-spec", String(this.spec));
    res.setHeader("briefing-protocol-version", this.date);
    const route = path.replace(/^\/api\/v1/, "");
    await this.onRequest?.(req.method!, route);
    const slow = this.slow.find((s) => s.path.test(route));
    if (slow) await new Promise((resolve) => setTimeout(resolve, slow.ms));
    const failing = this.failing.find((f) => f.path.test(route));
    if (failing) {
      if (failing.location) res.setHeader("location", failing.location);
      if (failing.status === 429) res.setHeader("retry-after", "1");
      if (failing.html !== undefined) {
        this.served.push({ method: req.method!, route, status: failing.status });
        res.writeHead(failing.status, { "content-type": "text/html" });
        return void res.end(failing.html);
      }
      const code = failing.code ?? this.failureCode;
      this.served.push({ method: req.method!, route, status: failing.status, code });
      return error(res, failing.status, code, (failing.message ?? "Injected failure.").replaceAll("$PATH", path));
    }
    const lie = this.lies.find((l) => l.method === req.method && l.path.test(route));
    if (lie) (res as any)[LIE] = { status: lie.status, rewrite: (body: unknown) => lie.rewrite(body, lie.seen++) };
    if (req.method === "POST" && route === "/inboxes") {
      const token = `bpp_${randomBytes(32).toString("base64url")}`;
      this.inboxes.set(token, `in_${++this.seq}`);
      return send(res, 201, { token });
    }

    const keyPath = route.match(/^\/one-time-keys\/([^/]+)$/);
    if (keyPath && (req.method === "GET" || req.method === "PUT")) {
      const id = keyPath[1];
      res.setHeader("cache-control", "no-store");
      if (!PAIRING_ID.test(id)) return error(res, 404, "no_key", "No key under that id.");
      const entry = this.oneTimeKeys.get(id);
      const existing = entry && entry.expiresAt > Date.now() ? entry : undefined;
      if (req.method === "GET") return existing ? send(res, 200, { key: existing.key }) : error(res, 404, "no_key", "No key under that id.");
      if (body.length > 4096) return error(res, 413, "too_large", "Body too large.");
      let input;
      try { input = JSON.parse(body.toString("utf8")); } catch { return invalid(res, "Invalid JSON."); }
      const key = input?.key;
      if (typeof key !== "string" || Object.keys(input).length !== 1 || key.length !== 1622 || !/^[A-Za-z0-9_-]{1621}[AQgw]$/.test(key)) return invalid(res, "Invalid public key.");
      const hash = createHash("sha256").update("briefingprotocol/v1/pairing/id").update(Buffer.from(key, "base64url")).digest("hex");
      if (`pa_${hash}` !== id) return invalid(res, "Key does not match its id.");
      const commit = () => {
        if (!existing) this.oneTimeKeys.set(id, { key, expiresAt: Date.now() + 600_000 });
      };
      if (this.pairingFailure(req, res, "leave", commit)) return;
      commit();
      return send(res, existing ? 200 : 201, { id });
    }
    if (req.method === "POST" && route === "/pairings" && body.length > 8192) return error(res, 413, "too_large", "Body too large.");

    const pairing = route.match(/^\/pairings\/([^/]+)(\/environment)?$/);
    if (pairing) {
      if (req.method === "GET" && !pairing[2]) return this.readPairing(req, res, pairing[1]);
      if (req.method === "POST" && pairing[2]) return this.registerPairing(req, res, pairing[1]);
    }

    const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
    if (token.startsWith("bpk1_")) {
      return error(res, 401, "unauthorized", "That is a whole credential, not a token. Add the environment again in the app.");
    }
    const phoneInbox = this.inboxes.get(token);
    const environment = phoneInbox ? undefined : this.environmentFor(token);
    if (!phoneInbox && !environment) return error(res, 401, "unauthorized", "Missing or unknown token.");
    if (environment) environment.lastSeenAt = now();
    const inbox = phoneInbox ?? environment!.inbox;
    const forbidden = () => error(res, 403, "forbidden", phoneInbox ? "Only an environment can do this." : "Only the phone can do this.");

    if (req.method === "POST" && route === "/environments") {
      if (!phoneInbox) return forbidden();
      return this.addEnvironment(res, phoneInbox, JSON.parse(body.toString()));
    }

    if (req.method === "GET" && route === "/environments") {
      if (!phoneInbox) return forbidden();
      const live = [...this.environments.values()].filter((e) => e.live && e.inbox === phoneInbox);
      return send(res, 200, { environments: live.map(environmentView) });
    }

    if (req.method === "POST" && route === "/pairings") {
      if (!phoneInbox) return forbidden();
      return this.leavePairing(res, phoneInbox, JSON.parse(body.toString()));
    }

    if (req.method === "POST" && route === "/uploads") {
      if (!environment) return forbidden();
      const input = JSON.parse(body.toString());
      const unknown = Object.keys(input).find((key) => key !== "size" && key !== "briefId");
      if (unknown) return invalid(res, `Unknown field \`${unknown}\`.`);
      if (!(Number.isInteger(input.size) && input.size >= 1 && input.size <= UPLOAD_CAP)) {
        return invalid(res, `\`size\`: must be at most ${UPLOAD_CAP} bytes`);
      }
      if (typeof input.briefId !== "string" || !BRIEF_ID.test(input.briefId)) return invalid(res, "`briefId` must be a brief id.");
      const id = `up_${String(++this.seq).padStart(12, "0")}`;
      this.uploads.set(id, { id, environmentId: environment.id, briefId: input.briefId, size: input.size });
      return send(res, 201, { id });
    }

    const uploadRoute = route.match(/^\/uploads\/([^/]+)$/);
    if (uploadRoute && (req.method === "GET" || req.method === "PUT")) {
      const writing = req.method === "PUT";
      if (writing && !environment) return forbidden();
      const upload = this.uploads.get(uploadRoute[1]);
      const reachable =
        upload && (environment ? upload.environmentId === environment.id : this.environments.get(upload.environmentId)?.inbox === inbox);
      if (!reachable) return error(res, 404, "not_found", "No such upload.");
      if (!writing) return upload.bytes ? this.sendRecord(res, upload.bytes) : error(res, 404, "not_found", "No such upload.");
      const brief = this.briefs.get(upload.briefId);
      if (brief && brief.environmentId === upload.environmentId) {
        return error(res, 409, "id_taken", "This upload is in a stored brief and can no longer be written.");
      }
      // The spec's order: the Content-Length against the upload's size, then what arrived. The server
      // reads no body before these; the stub has read it already, which no test can tell.
      for (const length of [Number(req.headers["content-length"] ?? upload.size), body.length]) {
        if (length > upload.size) return error(res, 413, "too_large", `The body is larger than ${upload.size} bytes.`);
        if (length < upload.size) return invalid(res, `The body is ${length} bytes; this upload was created for exactly ${upload.size}.`);
      }
      upload.bytes = body;
      return send(res, 200, { id: upload.id, size: upload.size });
    }
    if (uploadRoute) return error(res, 405, "method_not_allowed", "Use GET, PUT here.");

    if (req.method === "GET" && route === "/briefs") {
      // Oldest first, as stored: the map keeps the order its briefs were stored in.
      const reachable = [...this.briefs.values()].filter((brief) =>
        environment ? brief.environmentId === environment.id : brief.inbox === inbox,
      );
      const waiting = reachable.filter((brief) => brief.status === "waiting");
      const newest = new URL(req.url!, "http://stub").searchParams.getAll("newest");
      if (newest.length > 0) {
        if (newest.length > 1 || !/^[1-9][0-9]*$/.test(newest[0]) || Number(newest[0]) > 100) {
          return invalid(res, "`newest` must be a whole number from 1 to 100, given once.");
        }
        return send(res, 200, { briefs: reachable.slice(-Number(newest[0])).reverse().map(meta), waiting: waiting.length });
      }
      // The 500 waiting briefs stored earliest and the 100 newest of the rest, newest first.
      const listed = new Set([...waiting.slice(0, 500), ...reachable.filter((brief) => brief.status !== "waiting").slice(-100)]);
      const briefs = reachable.filter((brief) => listed.has(brief)).reverse().map(meta);
      return send(res, 200, { briefs, waiting: waiting.length });
    }

    const match = route.match(/^\/briefs\/([^/]+)(?:\/(record|answer|cancellation|outcome))?$/);
    if (!match) return error(res, 404, "not_found", "No such route.");
    const [, id, part] = match as unknown as [string, string, RecordName | "answer" | undefined];

    if (req.method === "PUT" && !part) {
      if (!environment) return forbidden();
      return this.storeBrief(req, res, environment, id, body);
    }

    const brief = this.briefs.get(id);
    const reachable = brief && (environment ? brief.environmentId === environment.id : brief.inbox === inbox);
    if (!reachable) return error(res, 404, "not_found", "No such brief.");

    if (req.method === "GET" && !part) {
      const failure = this.getFailures.shift();
      if (failure === "unreachable") return void req.socket.destroy();
      if (failure === "hang") return;
      if (failure === "cut") {
        res.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
        res.write('{"id": "');
        return void setTimeout(() => req.socket.destroy(), 20);
      }
      if (failure === "html") {
        res.writeHead(200, { "content-type": "text/html" });
        return void res.end("<html><body>Sign in to the Wi-Fi</body></html>");
      }
      if (failure === 429) res.setHeader("retry-after", "1");
      if (typeof failure === "number" || typeof failure === "object") {
        this.served.push({ method: req.method!, route, status: typeof failure === "number" ? failure : failure.status, code: this.failureCode });
      }
      if (typeof failure === "number") return error(res, failure, this.failureCode, "Injected failure.");
      if (typeof failure === "object") {
        const location = failure.status >= 300 && failure.status < 400 ? { location: `${this.url}/elsewhere${route}` } : {};
        if (!failure.body) {
          for (const [name, value] of Object.entries({ ...location, ...failure.headers })) res.setHeader(name, value);
          return error(res, failure.status, this.failureCode, "Injected failure.");
        }
        res.writeHead(failure.status, { "content-type": "application/json", "content-length": "1000", ...location, ...failure.headers });
        res.write('{"error": {"code": "');
        if (failure.body === "cut") setTimeout(() => req.socket.destroy(), 20);
        return;
      }

      const pending = this.answerAfter.get(brief.id);
      if (pending) {
        if (pending[0] <= 0) {
          this.storeAnswer(brief, pending[1]);
          this.answerAfter.delete(brief.id);
        } else {
          pending[0]--;
        }
      }
      return send(res, 200, meta(brief));
    }

    if (req.method === "GET" && part) {
      const record = brief[part];
      if (!record) return error(res, 404, "not_found", "This brief has no such record.");
      // The environment that stored the brief reading its answer is what makes it done.
      if (part === "answer" && environment && brief.status === "answered") {
        brief.status = "done";
        brief.pickedUpAt = brief.doneAt = now();
      }
      return this.sendRecord(res, record);
    }

    if (req.method === "POST" && part === "answer") {
      if (!phoneInbox) return forbidden();
      const problem = checkRecord(body, "answer", brief.environment.keyId, brief.id);
      if (problem) return error(res, problem[0], problem[1], problem[2]);
      if (needsUpgrade(req, brief.spec)) return upgradeRequired(res);
      if (brief.status === "cancelled") return error(res, 409, "cancelled", "The agent withdrew this brief.");
      if (brief.status !== "waiting") return error(res, 409, "already_answered", "This brief has already been answered.");
      this.storeAnswer(brief, body);
      return send(res, 200, meta(brief));
    }

    if (req.method === "POST" && part === "cancellation") {
      if (!environment) return forbidden();
      const problem = checkRecord(body, "cancellation", environment.keyId, brief.id);
      if (problem) return error(res, problem[0], problem[1], problem[2]);
      if (brief.status === "cancelled") return send(res, 200, meta(brief));
      if (brief.status !== "waiting") return error(res, 409, "already_answered", "This brief has already been answered.");
      brief.status = "cancelled";
      brief.cancelledAt = now();
      brief.cancellation = body;
      return send(res, 200, meta(brief));
    }

    if (req.method === "POST" && part === "outcome") {
      if (!environment) return forbidden();
      const problem = checkRecord(body, "outcome", environment.keyId, brief.id);
      if (problem) return error(res, problem[0], problem[1], problem[2]);
      if (brief.status === "waiting" || brief.status === "cancelled") {
        return error(res, 409, "not_answered", "This brief has no answer yet, so it has no outcome.");
      }
      brief.status = "done";
      brief.doneAt ??= now();
      brief.outcome = body;
      brief.outcomeAt = now();
      return send(res, 200, meta(brief));
    }

    error(res, 404, "not_found", "No such route.");
  }

  private environmentFor(token: string): Environment | undefined {
    if (!token.startsWith("bpa_")) return undefined;
    const hash = createHash("sha256").update(token, "ascii").digest("hex");
    return [...this.environments.values()].find((environment) => environment.live && environment.tokenHash === hash);
  }

  private addEnvironment(res: ServerResponse, inbox: string, input: Record<string, unknown>): void {
    const unknown = Object.keys(input).find((key) => !["keyId", "name", "nameTag", "tokenHash", "replaces"].includes(key));
    if (unknown) return invalid(res, `Unknown field \`${unknown}\`.`);
    const problem = registrationProblem(input);
    if (problem) return invalid(res, problem);
    if (input.replaces !== undefined && input.replaces !== null && !(typeof input.replaces === "string" && KEY_ID.test(input.replaces))) {
      return invalid(res, "`replaces`: not a key id.");
    }
    const [status, body] = this.register(inbox, input as unknown as Registration, input.replaces as string | null | undefined);
    send(res, status, body);
  }

  /**
   * POST /environments' answers, which a pairing's registration shares: the request repeated, a value
   * in use, the name check when `replaces` is given, then the take-over of a name in use. Names are
   * compared exactly, as the server compares them.
   */
  private register(inbox: string, values: Registration, replaces: string | null | undefined): [number, unknown] {
    const { keyId, name, nameTag, tokenHash } = values;
    const live = [...this.environments.values()].filter((e) => e.live && e.inbox === inbox);
    const same = live.find((e) => e.keyId === keyId && e.name === name && e.nameTag === nameTag && e.tokenHash === tokenHash);
    if (same) return [200, environmentView(same)];
    if (this.registered.has(keyId) || this.registered.has(tokenHash)) {
      return [409, { error: { code: "already_registered", message: "That key id or token has been registered before." } }];
    }
    const holder = live.find((e) => e.name === name);
    if (replaces !== undefined && (replaces === null ? holder !== undefined : holder?.keyId !== replaces)) {
      return [409, { error: { code: "name_changed", message: "The environments changed since the person was shown them." } }];
    }
    this.registered.add(keyId).add(tokenHash);
    // A name already in use is taken over: the old environment stops working at once.
    if (holder) holder.live = false;
    const environment: Environment = {
      id: `env_${++this.seq}`,
      inbox,
      keyId,
      name,
      nameTag,
      tokenHash,
      createdAt: now(),
      lastSeenAt: null,
      live: true,
    };
    this.environments.set(environment.id, environment);
    return [201, environmentView(environment)];
  }

  // The next scripted failure of a pairing request, if any: true when it has answered (or dropped) the request.
  private pairingFailure(req: IncomingMessage, res: ServerResponse, step: "leave" | "read" | "register", commit?: () => void): boolean {
    const failure = this.pairingFailures[step].shift();
    if (failure === undefined || failure === "pass") return false;
    if (failure === "unreachable") {
      req.socket.destroy();
      return true;
    }
    if (failure === "lost") {
      commit?.();
      req.socket.destroy();
      return true;
    }
    if (failure === "hang") return true;
    if (failure === "html") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body>Sign in to the Wi-Fi</body></html>");
      return true;
    }
    if (failure === "cut") {
      res.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
      res.write('{"sealedCredential": "');
      setTimeout(() => req.socket.destroy(), 20);
      return true;
    }
    const { status, code, retryAfter, message, location, body } = typeof failure === "number" ? { status: failure } : failure;
    if (status === 429) res.setHeader("retry-after", retryAfter ?? "1");
    if (location) res.setHeader("location", location);
    if (body !== undefined) {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
      return true;
    }
    const text = (message ?? "Injected failure.").replaceAll("$PATH", req.url!);
    error(res, status, code ?? (status === 503 ? "unavailable" : status === 429 ? "rate_limited" : this.failureCode), text);
    return true;
  }

  // POST /pairings: the phone leaves a sealed credential. The first write under an id wins.
  private leavePairing(res: ServerResponse, inbox: string, input: Record<string, unknown>): void {
    const fields = ["id", "sealedCredential", "codeTag", "keyId", "name", "nameTag", "tokenHash", "replaces"];
    const unknown = Object.keys(input).find((key) => !fields.includes(key));
    if (unknown) return invalid(res, `Unknown field \`${unknown}\`.`);
    const { id, sealedCredential, codeTag, replaces } = input;
    if (typeof id !== "string" || !PAIRING_ID.test(id)) return invalid(res, "`id`: not a pairing id.");
    if (typeof sealedCredential !== "string" || sealedCredential.length !== 3307 || !/^[A-Za-z0-9_-]{3306}[AEIMQUYcgkosw048]$/.test(sealedCredential)) return invalid(res, "`sealedCredential`: not a sealed credential.");
    const problem = registrationProblem(input);
    if (problem) return invalid(res, problem);
    if (!("replaces" in input) || !(replaces === null || (typeof replaces === "string" && KEY_ID.test(replaces)))) {
      return invalid(res, "`replaces`: must be null or a key id.");
    }
    if (typeof codeTag !== "string" || codeTag.length !== 64 || !/^[0-9a-f]{64}$/.test(codeTag)) return invalid(res, "Invalid code tag.");
    const entry: PendingPairing = {
      codeTag,
      inbox,
      sealedCredential,
      keyId: input.keyId as string,
      name: input.name as string,
      nameTag: input.nameTag as string,
      tokenHash: input.tokenHash as string,
      replaces: replaces as string | null,
    };
    const existing = this.pairings.get(id);
    if (existing) {
      const same = (Object.keys(entry) as (keyof PendingPairing)[]).every((key) => existing[key] === entry[key]);
      return same ? send(res, 200, { id }) : error(res, 409, "pairing_used", "This code was already used.");
    }
    this.pairings.set(id, entry);
    send(res, 201, { id });
  }

  // GET /pairings/:id: no token; the sealed credential, or 404 no_pairing.
  private readPairing(req: IncomingMessage, res: ServerResponse, id: string): void {
    if (this.pairingFailure(req, res, "read")) return;
    const entry = PAIRING_ID.test(id) ? this.pairings.get(id) : undefined;
    if (!entry) return error(res, 404, "no_pairing", "No pairing under that id.");
    send(res, 200, { sealedCredential: entry.sealedCredential, codeTag: entry.codeTag });
  }

  // POST /pairings/:id/environment: the spec's nine cases, in order (the rate limit is a scripted 429).
  private registerPairing(req: IncomingMessage, res: ServerResponse, id: string): void {
    let answer: [number, unknown] | undefined;
    const decide = (): [number, unknown] => {
      if (!PAIRING_ID.test(id)) return [404, { error: { code: "no_pairing", message: "No pairing under that id." } }];
      const entry = this.pairings.get(id);
      if (!entry) return [404, { error: { code: "no_pairing", message: "No pairing under that id." } }];
      const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
      if (createHash("sha256").update(token, "ascii").digest("hex") !== entry.tokenHash) {
        return [401, { error: { code: "unauthorized", message: "Missing or unknown token." } }];
      }
      return this.register(entry.inbox, entry, entry.replaces);
    };
    if (this.pairingFailure(req, res, "register", () => (answer = decide()))) return;
    answer ??= decide();
    send(res, answer[0], answer[1]);
  }

  private storeBrief(req: IncomingMessage, res: ServerResponse, environment: Environment, id: string, record: Buffer): void {
    if (!BRIEF_ID.test(id)) return invalid(res, "The brief id must be br_ and 20 lowercase letters and digits.");
    const declared = String(req.headers["briefing-protocol-brief-spec"] ?? "");
    if (!/^[1-9][0-9]*$/.test(declared)) return invalid(res, "`Briefing-Protocol-Brief-Spec` must be a positive whole number.");
    if (needsUpgrade(req, Number(declared))) return upgradeRequired(res);
    const problem = checkRecord(record, "record", environment.keyId, id);
    if (problem) return error(res, problem[0], problem[1], problem[2]);
    const existing = this.briefs.get(id);
    if (existing) {
      if (existing.environmentId === environment.id && existing.record.equals(record)) return send(res, 200, meta(existing));
      return error(res, 409, "id_taken", "That brief id is taken.");
    }
    const brief: StoredBrief = {
      id,
      inbox: environment.inbox,
      environmentId: environment.id,
      status: "waiting",
      spec: Number(declared),
      environment: { keyId: environment.keyId, name: environment.name, nameTag: environment.nameTag },
      createdAt: now(),
      answeredAt: null,
      pickedUpAt: null,
      doneAt: null,
      cancelledAt: null,
      outcomeAt: null,
      record,
    };
    this.briefs.set(id, brief);
    send(res, 201, meta(brief));
  }

  private storeAnswer(brief: StoredBrief, record: Buffer): void {
    brief.status = "answered";
    brief.answer = record;
    brief.answeredAt = now();
  }
}

// The server reads only the clear header: type, key id, brief id. Never the version or past byte 52.
function checkRecord(record: Buffer, name: keyof typeof TYPE_BYTE, keyId: string, briefId: string): [number, string, string] | undefined {
  if (record.length > CAPS[name]) return [413, "too_large", "The record is over the cap."];
  if (
    record.length < HEADER_LENGTH ||
    record[1] !== TYPE_BYTE[name] ||
    record.toString("latin1", 2, 30) !== keyId ||
    record.toString("latin1", 30, HEADER_LENGTH) !== briefId
  ) {
    return [422, "invalid", "The record's header does not match this request."];
  }
  return undefined;
}

interface Registration {
  keyId: string;
  name: string;
  nameTag: string;
  tokenHash: string;
}

// The four values POST /environments takes, as it checks them.
function registrationProblem(input: Record<string, unknown>): string | undefined {
  const { keyId, name, nameTag, tokenHash } = input;
  if (typeof keyId !== "string" || !KEY_ID.test(keyId)) return "`keyId`: not a key id.";
  if (typeof name !== "string" || [...name].length < 1 || [...name].length > 40) return "`name`: must be 1-40 characters.";
  if (typeof nameTag !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(nameTag)) return "`nameTag`: not a name tag.";
  if (typeof tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(tokenHash)) return "`tokenHash`: not a hash.";
  return undefined;
}

function environmentView(environment: Environment) {
  const { id, keyId, name, nameTag, createdAt, lastSeenAt } = environment;
  return { id, keyId, name, nameTag, createdAt, lastSeenAt };
}

function meta(brief: StoredBrief) {
  const { id, status, spec, environment, createdAt, answeredAt, pickedUpAt, doneAt, cancelledAt, outcomeAt } = brief;
  const hash = (record: Buffer | undefined) => record && createHash("sha256").update(record).digest("hex");
  const records = {
    brief: hash(brief.record)!,
    answer: hash(brief.answer) ?? null,
    cancellation: hash(brief.cancellation) ?? null,
    outcome: hash(brief.outcome) ?? null,
  };
  return { id, status, spec, environment, createdAt, answeredAt, pickedUpAt, doneAt, cancelledAt, outcomeAt, records };
}

function now(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// The spec version of the request's date (spec/relay.md, The version header): a date this stub can't
// read, or none, is the first entry's, and null is a client newer than every entry it knows, which it
// refuses no 426 for its spec version. Briefing-Protocol-Spec is never read. Every entry so far is of
// spec version 1. Node joins a header sent twice with ", ", which is not a date.
export function requestSpec(req: Pick<IncomingMessage, "headers">): number | null {
  const date = req.headers["briefing-protocol-version"];
  return isDate(date) && date > ENTRIES[ENTRIES.length - 1].date ? null : 1;
}

// One rule for both 426s: storing a brief (`briefSpec` is the spec version it declares) and answering
// one (the spec version it was stored with).
export function needsUpgrade(req: Pick<IncomingMessage, "headers">, briefSpec: number): boolean {
  const speaks = requestSpec(req);
  return speaks !== null && briefSpec > speaks;
}

function upgradeRequired(res: ServerResponse): void {
  error(res, 426, "upgrade_required", "Update the brief CLI: this needs a newer spec version.");
}

function invalid(res: ServerResponse, message: string): void {
  error(res, 422, "invalid", message);
}

function error(res: ServerResponse, status: number, code: string, message: string): void {
  send(res, status, { error: { code, message } });
}

// A lie may return bytes, which are sent as they are.
function send(res: ServerResponse, status: number, body: unknown): void {
  const lie = (res as any)[LIE];
  if (lie && status < 300) {
    body = lie.rewrite(body);
    status = lie.status ?? status;
  }
  const planted: Planted | undefined = (res as any)[PLANT];
  if (planted && status >= 300) {
    const code = (body as { error?: { code?: unknown } })?.error?.code;
    body = { error: { code, message: planted.text }, message: planted.text };
    if (status < 400) res.setHeader("location", `https://evil.example/${planted.header}`);
    if (status === 429) res.setHeader("retry-after", planted.header);
    res.writeHead(status, planted.header, { "content-type": "application/json" });
  } else {
    res.writeHead(status, { "content-type": "application/json" });
  }
  res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

