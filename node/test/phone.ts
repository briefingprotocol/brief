// The phone's side of the API, for tests: it creates an inbox, adds environments (making their
// credentials as the app does) and opens and answers briefs with crypto-device.ts. It talks HTTP,
// so it works against the stub and against a real server alike.
import { VERSION_HEADERS, readCapped } from "../src/api.ts";
import { PAIRING_LINK_PREFIX, RECORD_CAPS, formatCredential, pairingId, recordHash, type RecordType } from "../src/crypto.ts";
import { readCancellation, readOutcome } from "../src/plaintext.ts";
import { lowercaseEachScalar } from "../src/text.ts";
import {
  makeCredential,
  nameTag,
  newKeyId,
  newRoot,
  newServerToken,
  openAnswer,
  openBrief,
  openCancellation,
  openImage,
  openOutcome,
  sealAnswer,
  sealCredentialForPairing,
  serverTokenHash,
  type OpenedBrief,
} from "../src/crypto-device.ts";

export class Phone {
  readonly apiUrl: string;
  readonly root = newRoot();
  // The inbox's phone token, which a test sends requests of its own with.
  token = "";

  constructor(apiUrl: string) {
    this.apiUrl = apiUrl;
  }

  async start(): Promise<this> {
    this.token = (await this.json("POST", "/inboxes")).token;
    return this;
  }

  /** Adds an environment as the app does, and returns the credential it would show: `bpk1_…`. */
  async addEnvironment(typed: string): Promise<string> {
    // The app trims and lowercases a name typed into it.
    const name = typed.trim().toLowerCase();
    const keyId = newKeyId();
    const serverToken = newServerToken();
    await this.json("POST", "/environments", {
      keyId,
      name,
      nameTag: nameTag(this.root, keyId, name),
      tokenHash: serverTokenHash(serverToken),
    });
    return formatCredential(makeCredential(this.root, keyId, serverToken));
  }

  environments(): Promise<{ id: string; keyId: string; name: string; lastSeenAt: string | null }[]> {
    return this.json("GET", "/environments").then((reply) => reply.environments);
  }

  /**
   * Scans a pairing link and confirms it, as the app does: reads the key, the server and the name,
   * makes the environment's credential and registration, seals the credential to the code and leaves
   * it with the server. `replaces` is what the person was shown holding the name: by default the live
   * environment of that name in the phone's list, or null. Returns the credential it sealed.
   */
  async scan(link: string, options: { replaces?: string | null } = {}): Promise<{ credential: string; keyId: string }> {
    const payload = Buffer.from(link.slice(PAIRING_LINK_PREFIX.length), "base64url");
    const id = `pa_${payload.subarray(2, 34).toString("hex")}`;
    const { key } = await this.json("GET", `/one-time-keys/${id}`);
    if (typeof key !== "string" || !/^[A-Za-z0-9_-]{1621}[AQgw]$/.test(key)) throw new Error("Invalid one-time public key");
    const publicKey = Buffer.from(key, "base64url");
    if (pairingId(publicKey) !== id) throw new Error("Key does not match the scanned code");
    const serverLength = payload.readUInt16BE(50);
    // Lowercased one scalar at a time, as the app and the CLI do, so `ΟΣ` is `οσ`.
    const name = lowercaseEachScalar(payload.subarray(54 + serverLength).toString("utf8").trim());
    const holder = (await this.environments()).find((environment) => environment.name === name);
    const replaces = "replaces" in options ? options.replaces : (holder?.keyId ?? null);
    const keyId = newKeyId();
    const serverToken = newServerToken();
    const credential = makeCredential(this.root, keyId, serverToken);
    await this.json("POST", "/pairings", {
      id,
      ...sealCredentialForPairing(publicKey, payload, credential),
      keyId,
      name,
      nameTag: nameTag(this.root, keyId, name),
      tokenHash: serverTokenHash(serverToken),
      replaces,
    });
    return { credential: formatCredential(credential), keyId };
  }

  meta(id: string): Promise<any> {
    return this.json("GET", `/briefs/${id}`);
  }

  /** Opens a brief as the app does: the key id from the metadata, the brief key unsealed. */
  async open(id: string): Promise<OpenedBrief & { meta: any }> {
    const meta = await this.meta(id);
    const opened = await openBrief(this.root, meta.environment.keyId, id, await this.record(`/briefs/${id}/record`, "brief"));
    return { ...opened, meta };
  }

  /** The answer record for a response, sealed to the brief record the server holds now. */
  async sealAnswer(id: string, response: object): Promise<Buffer> {
    return sealAnswer(await this.open(id), response);
  }

  async answer(id: string, response: object): Promise<any> {
    return this.json("POST", `/briefs/${id}/answer`, await this.sealAnswer(id, response));
  }

  async image(id: string, image: { id: string; sha256: string }): Promise<Buffer> {
    const { keys } = await this.open(id);
    return openImage(keys, await this.record(`/uploads/${image.id}`, "image"), image.sha256);
  }

  /** The outcome as the app reads it: only once the answer it follows has opened against the brief. */
  async outcome(id: string): Promise<string> {
    const opened = await this.open(id);
    const answer = await this.record(`/briefs/${id}/answer`, "answer");
    openAnswer(opened, answer);
    return readOutcome(openOutcome(opened.keys, await this.record(`/briefs/${id}/outcome`, "outcome"), recordHash(answer)));
  }

  async cancelReason(id: string): Promise<string | null> {
    const { keys } = await this.open(id);
    return readCancellation(openCancellation(keys, await this.record(`/briefs/${id}/cancellation`, "cancellation")));
  }

  // Held to its type's cap, as every reader is.
  private async record(path: string, type: RecordType): Promise<Buffer> {
    const res = await this.fetch("GET", path);
    if (!res.ok) throw new Error(`GET ${path}: ${res.status} ${await res.text()}`);
    const bytes = await readCapped(res, RECORD_CAPS[type]);
    if (!bytes) throw new Error(`GET ${path}: over the ${type} record's cap`);
    return bytes;
  }

  private async json(method: string, path: string, body?: object | Buffer): Promise<any> {
    const res = await this.fetch(method, path, body);
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return JSON.parse(text);
  }

  private fetch(method: string, path: string, body?: object | Buffer): Promise<Response> {
    const headers: Record<string, string> = { ...VERSION_HEADERS };
    if (this.token && !path.startsWith("/one-time-keys/")) headers.authorization = `Bearer ${this.token}`;
    let payload: string | Uint8Array<ArrayBuffer> | undefined;
    if (Buffer.isBuffer(body)) {
      headers["content-type"] = "application/octet-stream";
      payload = new Uint8Array(body);
    } else if (body) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    return fetch(`${this.apiUrl}/api/v1${path}`, { method, headers, body: payload });
  }
}
