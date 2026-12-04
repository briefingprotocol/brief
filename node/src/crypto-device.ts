// The device's side of spec/format.md's encryption: everything that needs the inbox root. The
// iOS app is the real implementation of this side. This one exists for the test vectors
// (scripts/crypto-vectors.ts), the tests, and scripts that act as a phone.
// Nothing under src/main.ts imports it, so a root-handling function never ships in brief.mjs.
import { xwing } from "./xwing.ts";
import { createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, timingSafeEqual } from "node:crypto";
import {
  CryptoError,
  LABELS,
  checkBriefRecord,
  deriveKey,
  formatCredential,
  holdToCap,
  isBriefId,
  isKeyId,
  pairingSealInfo,
  pairingCodeTag,
  randomId,
  recordHash,
  sealRecord,
  type BriefKeys,
  type Credential,
} from "./crypto.ts";
import type { BriefResponse, Content } from "./brief.ts";
import { openAnswer as openAnswerBytes } from "./crypto.ts";
import { readContent, readResponse } from "./plaintext.ts";

// A device reads every record of a brief. Outcomes and cancellations come back as bytes, for
// plaintext.ts's readers, as they do to the environment.
export { openCancellation, openImage, openOutcome } from "./crypto.ts";

/**
 * Opens an answer record as a device does whenever it opens one rather than showing a response it
 * holds (the spec's The answer record): bound to the brief record it holds, and the response
 * read against that brief's content, as the environment reads every answer.
 */
export function openAnswer(brief: OpenedBrief, record: Uint8Array): BriefResponse {
  return readResponse(openAnswerBytes(brief.keys, record, brief.recordHash), brief.content);
}

/** A new inbox root: 32 random bytes, from which every other key of the inbox derives. */
export function newRoot(): Buffer {
  return randomBytes(32);
}

/** A new key id for an environment. Made by the device, never reused. */
export function newKeyId(): string {
  return randomId("ek", 25);
}

/** A new server token for an environment: `bpa_` and 32 random bytes. It derives from nothing. */
export function newServerToken(): string {
  return `bpa_${randomBytes(32).toString("base64url")}`;
}

/** What the server stores for a token and is sent in its place: the hex SHA-256 of the token's text. */
export function serverTokenHash(serverToken: string): string {
  return createHash("sha256").update(serverToken, "ascii").digest("hex");
}

/** Everything derived from the root alone. */
export interface InboxKeys {
  /** X-Wing seed and public key. The seed opens the brief key sealed in every brief record. */
  privateKey: Buffer;
  publicKey: Buffer;
  /** ML-DSA-87 seed and public key. Every credential carries the hash of the public key. */
  signingPrivateKey: Buffer;
  signingPublicKey: Buffer;
  /** Nothing uses it yet. */
  signInSecret: Buffer;
  /** HMAC key that vouches for environment names. */
  namesKey: Buffer;
}

// RFC 9881 seed-only PKCS #8 for id-ml-dsa-87. Node accepts DER for this import.
function signingPublicKey(seed: Buffer): Buffer {
  const der = Buffer.concat([Buffer.from("3034020100300b060960864801650304031304228020", "hex"), seed]);
  try {
    const key = createPrivateKey({ key: der, type: "pkcs8", format: "der" });
    const spki = createPublicKey(key).export({ type: "spki", format: "der" });
    return spki.subarray(-2592);
  } finally {
    der.fill(0);
  }
}

export function deriveInboxKeys(root: Uint8Array): InboxKeys {
  const privateKey = deriveKey(root, LABELS.inboxEncryption);
  const signingPrivateKey = deriveKey(root, LABELS.inboxSigning);
  return {
    privateKey,
    publicKey: Buffer.from(xwing().xwing_public_key(privateKey)),
    signingPrivateKey,
    signingPublicKey: signingPublicKey(signingPrivateKey),
    signInSecret: deriveKey(root, LABELS.inboxSignIn),
    namesKey: deriveKey(root, LABELS.inboxNames),
  };
}

/** An environment's secret. A device stores none: it derives one from the root whenever it needs it. */
export function deriveEnvironmentSecret(root: Uint8Array, keyId: string): Buffer {
  if (!isKeyId(keyId)) throw new CryptoError("key-id", "That is not a key id.");
  return deriveKey(root, LABELS.environmentSecret(keyId));
}

/** The credential for a new environment. `formatCredential` turns it into the `bpk1_` string. */
export function makeCredential(root: Uint8Array, keyId: string, serverToken: string): Credential {
  const inbox = deriveInboxKeys(root);
  return {
    keyId,
    secret: deriveEnvironmentSecret(root, keyId),
    serverToken,
    inboxPublicKey: inbox.publicKey,
    inboxSigningPublicKeyHash: createHash("sha256").update(inbox.signingPublicKey).digest(),
  };
}

// A lone surrogate has no UTF-8 form: Node would quietly encode U+FFFD in its place, and tag that.
// A name over 65,535 bytes has no length prefix, so no tag.
function utf8(name: string): Buffer | undefined {
  const bytes = Buffer.from(name, "utf8");
  return bytes.toString("utf8") === name && bytes.length <= 0xffff ? bytes : undefined;
}

/** The 43-character tag that vouches for an environment's name: HMAC over the key id and the name, each with its length. */
export function nameTag(root: Uint8Array, keyId: string, name: string): string {
  if (!isKeyId(keyId)) throw new CryptoError("key-id", "That is not a key id.");
  const text = utf8(name);
  if (!text) throw new CryptoError("malformed", "That name is not valid Unicode, or is too long to tag.");
  const length = (bytes: Buffer) => {
    const prefix = Buffer.alloc(2);
    prefix.writeUInt16BE(bytes.length);
    return prefix;
  };
  const id = Buffer.from(keyId, "ascii");
  return createHmac("sha256", deriveKey(root, LABELS.inboxNames))
    .update(Buffer.concat([length(id), id, length(text), text]))
    .digest("base64url");
}

/**
 * Whether the server's name for a key id is the one a device gave it. When false, show no name of
 * the server's. The server's tag is compared as text with the 43 characters computed here, never
 * decoded, so a tag spelled any other way does not verify. Never throws.
 */
export function nameTagMatches(root: Uint8Array, keyId: string, name: string, tag: string): boolean {
  if (!isKeyId(keyId) || !utf8(name) || typeof tag !== "string") return false;
  const expected = Buffer.from(nameTag(root, keyId, name), "ascii");
  const given = Buffer.from(tag, "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** A brief record a device has opened. */
export interface OpenedBrief {
  /** The content, read as every reader reads it (plaintext.ts), with the `spec` the device trusts. */
  content: Content;
  /** For the brief's images, answer, outcome and cancellation. */
  keys: BriefKeys;
  /** SHA-256 of the brief record: what the answer names. */
  recordHash: Buffer;
}

/**
 * Opens a brief record as a device does. `keyId` is the one the server gave for the brief and
 * `briefId` the one asked for; a record that names either differently is refused. Then the sender
 * tag is checked under that environment's secret, the brief key is unsealed with the inbox's
 * private key, and the content is decrypted.
 */
export async function openBrief(root: Uint8Array, keyId: string, briefId: string, record: Uint8Array): Promise<OpenedBrief> {
  holdToCap(record, "brief");
  if (!isKeyId(keyId)) throw new CryptoError("key-id", "That is not a key id.");
  if (!isBriefId(briefId)) throw new CryptoError("brief-id", "That is not a brief id.");
  // Authentication, opening and hashing must see the same bytes, even for a shared input buffer.
  const own = Buffer.from(record);
  const checked = checkBriefRecord(deriveEnvironmentSecret(root, keyId), keyId, briefId, own);
  // The unsealed key is used as it is, never compared with one derived from the environment's secret.
  let briefKey: Buffer;
  try {
    const seed = deriveKey(root, LABELS.inboxEncryption);
    briefKey = Buffer.from(xwing().open(seed, checked.header, checked.sealedBriefKey));
  } catch {
    throw new CryptoError("authentication", "That brief record's key was not sealed to this inbox for this brief.");
  }
  return { content: readContent(checked.openContent(briefKey)), keys: { keyId, briefId, briefKey }, recordHash: recordHash(own) };
}

/** Seals the response to an opened brief. The answer names that exact brief record. */
export function sealAnswer(brief: Pick<OpenedBrief, "keys" | "recordHash">, response: object): Buffer {
  return sealRecord("answer", brief.keys, Buffer.from(JSON.stringify(response), "utf8"), brief.recordHash);
}

/**
 * Seals a credential to a pairing link's one-time key, as the app does once the person confirms a
 * scanned code: the credential's 1,344 bytes, with the label and the link's whole payload as `info`.
 * Returns the base64url sealed credential and its code tag for `POST /pairings`.
 */
export function sealCredentialForPairing(publicKey: Uint8Array, payload: Uint8Array, credential: Credential) {
  const plaintext = Buffer.from(formatCredential(credential).slice("bpk1_".length), "base64url");
  const sealed = xwing().seal(publicKey, pairingSealInfo(payload), plaintext);
  return { sealedCredential: Buffer.from(sealed).toString("base64url"), codeTag: pairingCodeTag(payload, sealed).toString("hex") };
}
