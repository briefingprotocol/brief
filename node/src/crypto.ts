// End-to-end encryption as spec/format.md defines it (Keys, Ids, The credential, Records), and
// what an environment does with it. Pure functions: no files, no network, no clock. What only a
// device can do (anything that needs the inbox root) is in crypto-device.ts, which the CLI never
// imports, so the bundle carries no code that handles a root. `#crypto` is node:crypto, or in a
// browser build the same functions on @noble (runtime/browser-crypto.ts).
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "#crypto";
import { xwing } from "./xwing.ts";
// plaintext.ts imports this module too: neither uses the other's bindings until a function runs.
import { TEXT, textProblem } from "./plaintext.ts";

/** Why a credential or record was refused. Messages never quote key material or a credential. */
export type Refusal =
  | "credential" // not a well-formed bpk1_ credential
  | "randomness" // the host could not supply the random bytes needed for sealing
  | "size" // over its type's size cap
  | "malformed" // too short to be the record it should be
  | "version" // a record version this code does not know
  | "type" // not the kind of record asked for
  | "key-id" // not a key id, or the record names another one
  | "brief-id" // not a brief id, or the record names another one
  | "hash" // names a different brief or answer record, or is not the image the brief lists
  | "authentication" // a tag did not verify: wrong key, or changed bytes
  | "plaintext"; // decrypted, but not what the record should hold (plaintext.ts)

export class CryptoError extends Error {
  readonly refusal: Refusal;

  constructor(refusal: Refusal, message: string) {
    super(message);
    this.name = "CryptoError";
    this.refusal = refusal;
  }
}

// ---- Ids

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const BRIEF_ID = /^br_[a-z0-9]{20}$/;
const KEY_ID = /^ek_[a-z0-9]{25}$/;
const KEY_ID_LENGTH = 28;
const BRIEF_ID_LENGTH = 23;

/** `prefix_` and `length` characters, each drawn uniformly from a-z0-9. */
export function randomId(prefix: "br" | "ek", length: number): string {
  let id = `${prefix}_`;
  for (let i = 0; i < length; i++) id += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  return id;
}

/** A new brief id, made before anything about the brief is encrypted: every record is bound to it. */
export function newBriefId(): string {
  return randomId("br", 20);
}

export function isBriefId(value: unknown): value is string {
  return typeof value === "string" && BRIEF_ID.test(value);
}

export function isKeyId(value: unknown): value is string {
  return typeof value === "string" && KEY_ID.test(value);
}

// Ids go into key labels and record headers at fixed widths, so nothing else may get that far.
function checkIds(keyId: string, briefId: string): void {
  if (!isKeyId(keyId)) throw new CryptoError("key-id", "That is not a key id.");
  if (!isBriefId(briefId)) throw new CryptoError("brief-id", "That is not a brief id.");
}

// ---- Key derivation

const KEY_LENGTH = 32;

/** HKDF-SHA256 with an empty salt; `info` is the ASCII label. Every key in the spec is one of these. */
export function deriveKey(inputKey: Uint8Array, label: string): Buffer {
  if (inputKey.byteLength !== KEY_LENGTH) throw new CryptoError("malformed", "A key must be 32 bytes.");
  return Buffer.from(hkdfSync("sha256", inputKey, new Uint8Array(0), Buffer.from(label, "ascii"), KEY_LENGTH));
}

/** The spec's labels. One label, one job: no key derived here is used for anything else. */
export const LABELS = {
  // From the inbox root (crypto-device.ts).
  inboxEncryption: "briefingprotocol/v1/inbox/x-wing",
  inboxSigning: "briefingprotocol/v1/inbox/ml-dsa-87",
  inboxSignIn: "briefingprotocol/v1/inbox/sign-in",
  inboxNames: "briefingprotocol/v1/inbox/names",
  environmentSecret: (keyId: string) => `briefingprotocol/v1/environment/${keyId}`,
  // From an environment's secret.
  sender: "briefingprotocol/v1/sender",
  briefKey: (briefId: string) => `briefingprotocol/v1/brief/${briefId}`,
  // From a brief key.
  content: "briefingprotocol/v1/content",
  image: "briefingprotocol/v1/image",
  answer: "briefingprotocol/v1/answer",
  outcome: "briefingprotocol/v1/outcome",
  cancellation: "briefingprotocol/v1/cancellation",
} as const;

/** The key whose HMAC over a brief record proves which environment wrote it. */
export function deriveSenderKey(environmentSecret: Uint8Array): Buffer {
  return deriveKey(environmentSecret, LABELS.sender);
}

export function deriveBriefKey(environmentSecret: Uint8Array, briefId: string): Buffer {
  if (!isBriefId(briefId)) throw new CryptoError("brief-id", "That is not a brief id.");
  return deriveKey(environmentSecret, LABELS.briefKey(briefId));
}

/**
 * What it takes to read and write the records of one brief, other than the brief record itself:
 * which brief, and its 32-byte brief key. An environment gets one from its credential (`briefKeys`),
 * a device from opening the brief record (`openBrief` in crypto-device.ts).
 */
export interface BriefKeys {
  keyId: string;
  briefId: string;
  briefKey: Buffer;
}

// ---- The credential

/** What `BRIEFING_TOKEN` or the config file's `credential` holds, parsed. */
export interface Credential {
  keyId: string;
  /** The environment's 32-byte secret. Brief keys and the sender key derive from it. */
  secret: Buffer;
  /** `bpa_…`: the only part the server is ever sent, as the bearer token. */
  serverToken: string;
  /** The inbox's X-Wing public key, which brief keys are sealed to. */
  inboxPublicKey: Buffer;
  /** SHA-256 of the inbox's ML-DSA-87 public key for future signatures. */
  inboxSigningPublicKeyHash: Buffer;
}

const CREDENTIAL_PREFIX = "bpk1_";
const SERVER_TOKEN_PREFIX = "bpa_";
const CREDENTIAL = /^bpk1_[A-Za-z0-9_-]{1792}$/;
const SERVER_TOKEN = /^bpa_[A-Za-z0-9_-]{43}$/;
// The key id, secret, token, X-Wing public key and signing public key hash; then the check value.
const CREDENTIAL_FIELDS_LENGTH = 1340;
const CHECK_VALUE_LENGTH = 4;
// Exactly these, and only at either end: Node's trim() and Foundation's white space differ beyond them.
const SURROUNDING_WHITE_SPACE = /^[ \t\r\n]+|[ \t\r\n]+$/g;

// Catches a credential damaged in copying. It is not a MAC: anyone can compute it.
function credentialCheckValue(fields: Uint8Array): Buffer {
  return createHash("sha256").update(CREDENTIAL_PREFIX, "ascii").update(fields).digest().subarray(0, CHECK_VALUE_LENGTH);
}

/** Parses a `bpk1_` credential, ignoring ASCII white space around it. Never echoes it in an error. */
export function parseCredential(text: string): Credential {
  const trimmed = text.replace(SURROUNDING_WHITE_SPACE, "");
  if (!trimmed.startsWith(CREDENTIAL_PREFIX)) {
    throw new CryptoError("credential", `That isn't a Briefing Room credential (it should start with ${CREDENTIAL_PREFIX}). Copy it again from the Briefing Room app.`);
  }
  if (!CREDENTIAL.test(trimmed)) {
    throw new CryptoError("credential", "That credential is incomplete or has stray characters in it. Copy it again from the Briefing Room app.");
  }
  const bytes = Buffer.from(trimmed.slice(CREDENTIAL_PREFIX.length), "base64url");
  const fields = bytes.subarray(0, CREDENTIAL_FIELDS_LENGTH);
  const keyId = bytes.toString("latin1", 0, 28);
  const inboxPublicKey = bytes.subarray(92, 1308);
  if (!timingSafeEqual(bytes.subarray(CREDENTIAL_FIELDS_LENGTH), credentialCheckValue(fields)) || !isKeyId(keyId) || !xwing().check_public_key(inboxPublicKey)) {
    throw new CryptoError("credential", "That credential is damaged. Copy it again from the Briefing Room app.");
  }
  return {
    keyId,
    secret: Buffer.from(bytes.subarray(28, 60)),
    serverToken: SERVER_TOKEN_PREFIX + bytes.toString("base64url", 60, 92),
    inboxPublicKey: Buffer.from(inboxPublicKey),
    inboxSigningPublicKeyHash: Buffer.from(bytes.subarray(1308, CREDENTIAL_FIELDS_LENGTH)),
  };
}

export function formatCredential(credential: Credential): string {
  const { keyId, secret, serverToken, inboxPublicKey, inboxSigningPublicKeyHash } = credential;
  const tokenText = SERVER_TOKEN.test(serverToken) ? serverToken.slice(SERVER_TOKEN_PREFIX.length) : "";
  const tokenBytes = Buffer.from(tokenText, "base64url");
  if (
    !isKeyId(keyId) ||
    // 43 characters carry two spare bits, which a token made from 32 bytes leaves at zero.
    tokenBytes.length !== KEY_LENGTH ||
    tokenBytes.toString("base64url") !== tokenText ||
    secret.byteLength !== KEY_LENGTH || inboxSigningPublicKeyHash.byteLength !== KEY_LENGTH ||
    !xwing().check_public_key(inboxPublicKey)
  ) {
    throw new CryptoError("credential", "A credential needs a key id, a 32-byte secret, a bpa_ server token, an X-Wing public key and a 32-byte hash of the signing public key.");
  }
  const fields = Buffer.concat([Buffer.from(keyId, "ascii"), secret, tokenBytes, inboxPublicKey, inboxSigningPublicKeyHash]);
  return CREDENTIAL_PREFIX + Buffer.concat([fields, credentialCheckValue(fields)]).toString("base64url");
}

/** The keys an environment holds for one of its own briefs, derived from the credential alone. */
export function briefKeys(credential: Credential, briefId: string): BriefKeys {
  checkIds(credential.keyId, briefId);
  return { keyId: credential.keyId, briefId, briefKey: deriveBriefKey(credential.secret, briefId) };
}

// ---- Record layout

export type RecordType = "brief" | "image" | "answer" | "outcome" | "cancellation";

export const RECORD_VERSION = 1;
const TYPE_BYTE: Record<RecordType, number> = { brief: 1, image: 2, answer: 3, outcome: 4, cancellation: 5 };

/** Version, type, key id and brief id: the first 53 bytes of every record, in the clear. */
export const HEADER_LENGTH = 2 + KEY_ID_LENGTH + BRIEF_ID_LENGTH;
const HASH_LENGTH = 32;
const NONCE_LENGTH = 12;
const GCM_TAG_LENGTH = 16;
const HPKE_ENC_LENGTH = 1120;
const SEALED_KEY_LENGTH = KEY_LENGTH + GCM_TAG_LENGTH;
const SENDER_TAG_LENGTH = 32;
// A brief record's nonce comes after the header, the HPKE encapsulated key and the sealed brief key.
const BRIEF_NONCE_OFFSET = HEADER_LENGTH + HPKE_ENC_LENGTH + SEALED_KEY_LENGTH;

/** Bytes an image record adds to the image: the server's upload cap is 10 MB plus this. */
export const IMAGE_RECORD_OVERHEAD = HEADER_LENGTH + NONCE_LENGTH + GCM_TAG_LENGTH;

/** The most an image file may be, before encryption (the spec's Limits). */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Each record type's size cap (the spec's API, Size caps): what the server stores, what the CLI
 * reads of a reply, and what every open function here holds a record to before anything else.
 */
export const RECORD_CAPS: Record<RecordType, number> = {
  brief: 4 * 1024 * 1024,
  image: MAX_IMAGE_BYTES + IMAGE_RECORD_OVERHEAD,
  answer: 256 * 1024,
  outcome: 16 * 1024,
  cancellation: 4 * 1024,
};

/**
 * Refuses a record over its type's cap, before it is copied or anything of it is read, its version
 * byte included (the spec's Opening any record). Every open function calls it first, before it
 * checks even its own arguments, so a record over its cap is always refused for its size.
 */
export function holdToCap(record: Uint8Array, type: RecordType): void {
  if (record.byteLength > RECORD_CAPS[type]) throw new CryptoError("size", `That ${type} record is over its size cap.`);
}

// Answers name the brief record they answer, outcomes the answer record they follow.
const NAMES_A_HASH: ReadonlySet<RecordType> = new Set(["answer", "outcome"]);

export function sha256(bytes: Uint8Array): Buffer {
  return createHash("sha256").update(bytes).digest();
}

/** SHA-256 of a whole record, exactly as stored: what an answer, an outcome and an image entry name. */
export function recordHash(record: Uint8Array): Buffer {
  return sha256(record);
}

function recordHeader(type: RecordType, keyId: string, briefId: string): Buffer {
  checkIds(keyId, briefId);
  return Buffer.concat([Buffer.from([RECORD_VERSION, TYPE_BYTE[type]]), Buffer.from(keyId, "ascii"), Buffer.from(briefId, "ascii")]);
}

// The spec's order: the size, the version byte (whatever the length), whether a header can be read, then
// type, key id, brief id, then whether the rest is long enough. The ids are the ones the caller
// asked for, never ones read from the record.
function checkHeader(record: Uint8Array, type: RecordType, keyId: string, briefId: string, minimumLength: number): Buffer {
  holdToCap(record, type);
  checkIds(keyId, briefId);
  const bytes = Buffer.from(record.buffer, record.byteOffset, record.byteLength);
  if (bytes.length > 0 && bytes[0] !== RECORD_VERSION) {
    throw new CryptoError("version", `That record is version ${bytes[0]}, and this reads only version ${RECORD_VERSION}.`);
  }
  if (bytes.length < HEADER_LENGTH) throw new CryptoError("malformed", `That is too short to be a ${type} record.`);
  if (bytes[1] !== TYPE_BYTE[type]) throw new CryptoError("type", `That is not a ${type} record.`);
  if (bytes.toString("latin1", 2, 2 + KEY_ID_LENGTH) !== keyId) throw new CryptoError("key-id", `That ${type} record names another environment's key.`);
  if (bytes.toString("latin1", 2 + KEY_ID_LENGTH, HEADER_LENGTH) !== briefId) throw new CryptoError("brief-id", `That ${type} record belongs to another brief.`);
  if (bytes.length < minimumLength) throw new CryptoError("malformed", `That is too short to be a ${type} record.`);
  return bytes;
}

// AES-256-GCM as every record uses it: a random 12-byte nonce, the ciphertext, the 16-byte tag.
function aeadSeal(key: Uint8Array, additionalData: Uint8Array, plaintext: Uint8Array): Buffer {
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: GCM_TAG_LENGTH });
  cipher.setAAD(additionalData);
  return Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

function aeadOpen(key: Uint8Array, additionalData: Uint8Array, sealed: Buffer, type: RecordType): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, NONCE_LENGTH), { authTagLength: GCM_TAG_LENGTH });
  decipher.setAAD(additionalData);
  decipher.setAuthTag(sealed.subarray(sealed.length - GCM_TAG_LENGTH));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(NONCE_LENGTH, sealed.length - GCM_TAG_LENGTH)), decipher.final()]);
  } catch {
    throw new CryptoError("authentication", `That ${type} record does not verify: it was changed, or it was made with another key.`);
  }
}

function checkHash(hash: Uint8Array | undefined, type: RecordType): Uint8Array | undefined {
  if (NAMES_A_HASH.has(type) !== (hash !== undefined) || (hash && hash.byteLength !== HASH_LENGTH)) {
    throw new CryptoError("hash", NAMES_A_HASH.has(type) ? `A ${type} record names a 32-byte SHA-256.` : `A ${type} record names no hash.`);
  }
  return hash;
}

/**
 * Seals an image, answer, outcome or cancellation record: header, the named hash where the type
 * has one, nonce, ciphertext, tag. The additional data is every byte before the nonce. The layout
 * both sides share; commands call `sealImage`, `sealOutcome` and the rest.
 */
export function sealRecord(type: Exclude<RecordType, "brief">, keys: BriefKeys, plaintext: Uint8Array, namedHash?: Uint8Array): Buffer {
  const hash = checkHash(namedHash, type);
  const clear = Buffer.concat([recordHeader(type, keys.keyId, keys.briefId), hash ?? new Uint8Array(0)]);
  return Buffer.concat([clear, aeadSeal(deriveKey(keys.briefKey, LABELS[type]), clear, plaintext)]);
}

/**
 * Opens what `sealRecord` made, refusing any record not bound to this brief, key id, type and hash.
 * An image needs the hash the brief lists for it, so it opens only through `openImage`.
 */
export function openRecord(type: Exclude<RecordType, "brief">, keys: BriefKeys, record: Uint8Array, namedHash?: Uint8Array): Buffer {
  holdToCap(record, type);
  return openCheckedRecord(type, keys, record, checkHash(namedHash, type));
}

// The hash check sits after the header and length checks and before decryption, for an answer or
// outcome (the hash the record names) and an image (the hash the brief lists for the whole record).
function openCheckedRecord(type: Exclude<RecordType, "brief">, keys: BriefKeys, record: Uint8Array, namedHash?: Uint8Array, listedImageHash?: string): Buffer {
  const nonceOffset = HEADER_LENGTH + (namedHash ? HASH_LENGTH : 0);
  const bytes = checkHeader(record, type, keys.keyId, keys.briefId, nonceOffset + NONCE_LENGTH + GCM_TAG_LENGTH);
  if (namedHash && !timingSafeEqual(bytes.subarray(HEADER_LENGTH, nonceOffset), namedHash)) {
    throw new CryptoError(
      "hash",
      type === "answer" ? "That answer was written for a different brief record." : "That outcome follows a different answer record.",
    );
  }
  // Compared as text: only the lowercase hex of the record's SHA-256 matches.
  if (type === "image" && recordHash(bytes).toString("hex") !== listedImageHash) {
    throw new CryptoError("hash", "That is not the image the brief lists.");
  }
  return aeadOpen(deriveKey(keys.briefKey, LABELS[type]), bytes.subarray(0, nonceOffset), bytes.subarray(nonceOffset), type);
}

// ---- JSON plaintexts

// What is sealed is checked before (validate.ts) and what is opened after (plaintext.ts): this module
// only encrypts the bytes and returns them.
function encodeJson(value: object): Buffer {
  return Buffer.from(JSON.stringify(value), "utf8");
}

/**
 * The spec version whose content this CLI reads in full. A brief from a later spec version is read from
 * the fields every spec version keeps (plaintext.ts). Raised with `SPEC` in api.ts; a test keeps
 * the two equal.
 */
export const CONTENT_SPEC = 1;

/** What an outcome record holds. */
export interface Outcome {
  text: string;
}

/** What a cancellation record holds. A brief cancelled without a reason still has a record. */
export interface Cancellation {
  reason: string | null;
}

// ---- The brief record

/**
 * Seals a brief record: the brief key sealed to the inbox (HPKE, with the header as `info`), the
 * content encrypted under the content key, and the environment's sender tag over everything before
 * it. Sealing twice never gives the same bytes, so a retry must send the record it already has.
 */
export async function sealBrief(credential: Credential, briefId: string, content: object): Promise<Buffer> {
  const { briefKey } = briefKeys(credential, briefId);
  const header = recordHeader("brief", credential.keyId, briefId);
  const plaintext = encodeJson(content);
  const contentKey = deriveKey(briefKey, LABELS.content);
  const senderKey = deriveSenderKey(credential.secret);
  let sealed: Uint8Array;
  try {
    sealed = xwing().seal(credential.inboxPublicKey, header, briefKey);
  } catch (err) {
    if (err === "host entropy unavailable") {
      throw new CryptoError("randomness", "This computer couldn't get the random bytes it needs to encrypt the brief key. Try again.");
    }
    throw new CryptoError("credential", "The inbox's public key in the credential is not usable.");
  }
  const clear = Buffer.concat([header, sealed]);
  const tagged = Buffer.concat([clear, aeadSeal(contentKey, clear, plaintext)]);
  return Buffer.concat([tagged, createHmac("sha256", senderKey).update(tagged).digest()]);
}

/** A brief record with its header and sender tag checked, split into the parts that open it. */
export interface CheckedBriefRecord {
  header: Buffer;
  /** X-Wing encapsulation followed by the sealed brief key. */
  sealedBriefKey: Buffer;
  /** Decrypts the content's bytes, given the brief key however the caller came by it. */
  openContent(briefKey: Uint8Array): Buffer;
}

/**
 * Checks that a brief record is the one asked for (version, type, key id, brief id) and that the
 * environment holding `environmentSecret` wrote every byte of it. Nothing is decrypted before that.
 */
export function checkBriefRecord(environmentSecret: Uint8Array, keyId: string, briefId: string, record: Uint8Array): CheckedBriefRecord {
  const bytes = checkHeader(record, "brief", keyId, briefId, BRIEF_NONCE_OFFSET + NONCE_LENGTH + GCM_TAG_LENGTH + SENDER_TAG_LENGTH);
  const tagged = bytes.subarray(0, bytes.length - SENDER_TAG_LENGTH);
  const expected = createHmac("sha256", deriveSenderKey(environmentSecret)).update(tagged).digest();
  if (!timingSafeEqual(bytes.subarray(bytes.length - SENDER_TAG_LENGTH), expected)) {
    throw new CryptoError("authentication", "That brief record was not written by the environment it names, or it was changed.");
  }
  return {
    header: bytes.subarray(0, HEADER_LENGTH),
    sealedBriefKey: bytes.subarray(HEADER_LENGTH, BRIEF_NONCE_OFFSET),
    openContent: (briefKey) => aeadOpen(deriveKey(briefKey, LABELS.content), tagged.subarray(0, BRIEF_NONCE_OFFSET), tagged.subarray(BRIEF_NONCE_OFFSET), "brief"),
  };
}

/**
 * Opens a brief record this environment posted, from the credential alone: the brief key is
 * derived again from the secret and the id, not unsealed, since only the inbox can unseal.
 * Returns the content's bytes, for `readContent` (plaintext.ts).
 */
export function openOwnBrief(credential: Credential, briefId: string, record: Uint8Array): Buffer {
  holdToCap(record, "brief");
  const { briefKey } = briefKeys(credential, briefId);
  return checkBriefRecord(credential.secret, credential.keyId, briefId, record).openContent(briefKey);
}

// ---- The other records, as an environment writes and reads them

/**
 * Seals one image file's bytes. The caller uploads the record, and lists the upload's id and
 * `recordHash(record)` in the brief's content with the image's type, dimensions and byte count.
 */
export function sealImage(keys: BriefKeys, image: Uint8Array): Buffer {
  return sealRecord("image", keys, image);
}

/**
 * Opens one image of a brief. `sha256` is the hex hash the brief's content lists for it, checked
 * after the header and before anything is decrypted. Returns the image file's bytes.
 */
export function openImage(keys: BriefKeys, record: Uint8Array, sha256: string): Buffer {
  return openCheckedRecord("image", keys, record, undefined, sha256);
}

/**
 * Opens the answer to a brief. `briefRecordHash` is `recordHash` of the brief record the caller
 * holds: an answer written for any other record is refused. Returns the response's bytes, for
 * `readResponse` (plaintext.ts) with the brief's content.
 */
export function openAnswer(keys: BriefKeys, record: Uint8Array, briefRecordHash: Uint8Array): Buffer {
  return openRecord("answer", keys, record, briefRecordHash);
}

/**
 * Seals an outcome. `answerRecordHash` is `recordHash` of the answer record the agent acted on. A
 * text its reader would refuse (plaintext.ts's rule for it) is never sealed; `sealRecord` seals
 * anything, for fixtures that must be refused.
 */
export function sealOutcome(keys: BriefKeys, answerRecordHash: Uint8Array, outcome: Outcome): Buffer {
  // One read of the value, so what is checked is what is sealed.
  const { text } = outcome;
  if (typeof text !== "string" || textProblem(text, TEXT.outcome)) {
    throw new CryptoError("plaintext", "An outcome's text is 1 to 2,000 scalars of well-formed Unicode, trimmed.");
  }
  return sealRecord("outcome", keys, encodeJson({ text }), answerRecordHash);
}

/**
 * Opens an outcome, refusing one that follows any answer record but the one the caller holds.
 * Returns its bytes, for `readOutcome` (plaintext.ts).
 */
export function openOutcome(keys: BriefKeys, record: Uint8Array, answerRecordHash: Uint8Array): Buffer {
  return openRecord("outcome", keys, record, answerRecordHash);
}

/** Seals a cancellation, refusing a reason its reader would refuse, as `sealOutcome` does. */
export function sealCancellation(keys: BriefKeys, cancellation: Cancellation): Buffer {
  const { reason } = cancellation;
  if (reason !== null && (typeof reason !== "string" || textProblem(reason, TEXT.reason))) {
    throw new CryptoError("plaintext", "A cancellation's reason is null, or 1 to 300 scalars of well-formed Unicode, trimmed.");
  }
  return sealRecord("cancellation", keys, encodeJson({ reason }));
}

/** Opens a cancellation. Returns its bytes, for `readCancellation` (plaintext.ts). */
export function openCancellation(keys: BriefKeys, record: Uint8Array): Buffer {
  return openRecord("cancellation", keys, record);
}

// ---- Pairing a computer by QR code

export const PAIRING_LINK_PREFIX = "briefingprotocol://pair/";
const PAIRING_LINK_VERSION = 0x01;
const PAIRING_PURPOSE_COMPUTER = 0x01;
export const MAX_PAIRING_SERVER_BYTES = 100;
export const MAX_PAIRING_NAME_BYTES = 160;
const PAIRING_ID_LABEL = "briefingprotocol/v1/pairing/id";
const PAIRING_SEAL_LABEL = "briefingprotocol/v1/pairing/seal";
const SEALED_CREDENTIAL = /^[A-Za-z0-9_-]{3306}[AEIMQUYcgkosw048]$/;
const CREDENTIAL_LENGTH = CREDENTIAL_FIELDS_LENGTH + CHECK_VALUE_LENGTH;

/** The one-time key pair of one pairing code. The private key never leaves memory, and is zeroed once used. */
export interface PairingKey {
  privateKey: Buffer;
  publicKey: Buffer;
}

/** 32 bytes from the secure random source, used as the X-Wing private seed. */
export function newPairingKey(): PairingKey {
  const privateKey = randomBytes(KEY_LENGTH);
  return { privateKey, publicKey: Buffer.from(xwing().xwing_public_key(privateKey)) };
}

function lengthPrefixed(bytes: Buffer): Buffer {
  const prefix = Buffer.alloc(2);
  prefix.writeUInt16BE(bytes.length);
  return Buffer.concat([prefix, bytes]);
}

/**
 * The link's bytes: version, purpose, the key hash and code secret, then the server (an origin, ASCII) and
 * the proposed name (UTF-8), each after its two-byte length. The caller has checked both; this
 * refuses anything that would not fit the layout.
 */
export function pairingPayload(keyHash: Uint8Array, codeSecret: Uint8Array, server: string, name: string): Buffer {
  const serverBytes = Buffer.from(server, "latin1");
  const nameBytes = Buffer.from(name, "utf8");
  if (
    keyHash.byteLength !== KEY_LENGTH || codeSecret.byteLength !== 16 ||
    !/^[\x21-\x7e]+$/.test(server) ||
    serverBytes.length > MAX_PAIRING_SERVER_BYTES ||
    // A lone surrogate has no UTF-8 form: Node would quietly write U+FFFD in its place.
    nameBytes.toString("utf8") !== name ||
    nameBytes.length < 1 ||
    nameBytes.length > MAX_PAIRING_NAME_BYTES
  ) {
    throw new CryptoError("malformed", "A pairing link needs a 32-byte hash, a 16-byte code secret, a server of 1 to 100 ASCII bytes and a name of 1 to 160 bytes.");
  }
  return Buffer.concat([Buffer.from([PAIRING_LINK_VERSION, PAIRING_PURPOSE_COMPUTER]), keyHash, codeSecret, lengthPrefixed(serverBytes), lengthPrefixed(nameBytes)]);
}

/** What the QR code holds. In the app's own scheme, never https://, which would send the code secret to a web server. */
export function pairingLink(payload: Uint8Array): string {
  return PAIRING_LINK_PREFIX + Buffer.from(payload).toString("base64url");
}

export function pairingKeyHash(publicKey: Uint8Array): Buffer {
  return createHash("sha256").update(PAIRING_ID_LABEL, "ascii").update(publicKey).digest();
}

export function pairingId(publicKey: Uint8Array): string {
  return `pa_${pairingKeyHash(publicKey).toString("hex")}`;
}

export function pairingCodeTag(payload: Uint8Array, sealed: Uint8Array): Buffer {
  const codeKey = hkdfSync("sha256", payload.subarray(34, 50), Buffer.alloc(0), "briefingprotocol/v1/pairing/code", 32);
  return createHmac("sha256", Buffer.from(codeKey)).update(payload).update(sealed).digest();
}

/** The seal's HPKE info: its label and every byte of the payload, so a seal is bound to the whole link. */
export function pairingSealInfo(payload: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from(PAIRING_SEAL_LABEL, "ascii"), payload]);
}

/**
 * Opens the sealed credential the phone left for this code, in the spec's order: its shape, its code tag, the
 * HPKE open with the one-time private key and the info of the payload the CLI drew, then the plaintext
 * as a credential. Refuses with `malformed`, `authentication` or `credential`, quoting nothing.
 */
export async function openSealedCredential(text: string, codeTag: unknown, privateKey: Uint8Array, payload: Uint8Array): Promise<Credential> {
  if (text.length !== 3307 || !SEALED_CREDENTIAL.test(text) ||
      typeof codeTag !== "string" || codeTag.length !== 64 || !/^[0-9a-f]{64}$/.test(codeTag)) {
    throw new CryptoError("malformed", "What the app sent for this code is damaged and can't be decrypted.");
  }
  const sealed = Buffer.from(text, "base64url");
  let plaintext: Buffer;
  const authentication = () => new CryptoError("authentication", "What the app sent can't be decrypted with this code.");
  if (!timingSafeEqual(pairingCodeTag(payload, sealed), Buffer.from(codeTag, "hex"))) throw authentication();
  try {
    const opened = xwing().open(privateKey, pairingSealInfo(payload), sealed);
    plaintext = Buffer.from(opened.buffer, opened.byteOffset, opened.byteLength);
  } catch {
    throw authentication();
  }
  try {
    if (plaintext.length !== CREDENTIAL_LENGTH) throw new CryptoError("credential", "");
    return parseCredential(CREDENTIAL_PREFIX + plaintext.toString("base64url"));
  } catch (err) {
    if (!(err instanceof CryptoError)) throw err;
    throw new CryptoError("credential", "What the app sent for this code isn't a valid credential.");
  } finally {
    plaintext.fill(0);
  }
}
