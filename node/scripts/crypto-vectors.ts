// Writes the test vectors in ../vectors/crypto from src/crypto.ts and src/crypto-device.ts:
//   npm run vectors        (in node/)
// keys.json is the same on every run. records.json and tampered.json hold freshly sealed records,
// since sealing is random, so regenerate them only when a format changes. test/crypto.test.ts
// checks the committed files against the code either way.
//
// The script slices records and builds the tampered ones with offsets and primitives of its own,
// not the module's, so a layout mistake in the module shows up here as a failed check.
import assert from "node:assert/strict";
import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { xwing } from "../src/xwing.ts";
import { sealWithSharedSecret } from "./qr-vector-keys.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CryptoError,
  LABELS,
  briefKeys,
  deriveBriefKey,
  deriveKey,
  deriveSenderKey,
  formatCredential,
  openAnswer,
  openCancellation,
  openOutcome,
  openOwnBrief,
  parseCredential,
  recordHash,
  sealBrief,
  sealCancellation,
  sealImage,
  sealOutcome,
  sealRecord,
  type BriefKeys,
  type Credential,
  type RecordType,
} from "../src/crypto.ts";
import {
  deriveEnvironmentSecret,
  deriveInboxKeys,
  makeCredential,
  nameTag,
  nameTagMatches,
  openAnswer as deviceOpenAnswer,
  openBrief,
  openImage,
  sealAnswer,
  serverTokenHash,
} from "../src/crypto-device.ts";
import type { Content } from "../src/brief.ts";
import { readCancellation, readContent, readOutcome, readResponse } from "../src/plaintext.ts";

const OUT = fileURLToPath(new URL("../../vectors/crypto/", import.meta.url));

const legacy = JSON.parse(readFileSync(new URL("./pre-pq-inputs.json", import.meta.url), "utf8"));

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();

// ---- The fixed inputs. Anyone with the repository knows this root: it must never hold real briefs.

export const ROOT = Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex");
// Two environments and two brief ids, so a record can be shown moved from one to the other.
export const ENVIRONMENTS = [
  { keyId: "ek_7q2m9xk4t8vb3n6w1c5z0rj2h", name: "studio-mbp", tokenBytes: "a0a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebf" },
  // A name whose length in bytes, UTF-16 units and characters all differ.
  { keyId: "ek_h2jr0z5c1w6n3bv8t4kx9m2q7", name: "Zoë’s cloud 🚀", tokenBytes: "c0c1c2c3c4c5c6c7c8c9cacbcccdcecfd0d1d2d3d4d5d6d7d8d9dadbdcdddedf" },
] as const;
export const BRIEF_IDS = ["br_8f3k2m9xq4tz5w7n1c6v", "br_v6c1n7w5zt4qx9m2k3f8"] as const;

// A 2×1 PNG, 72 bytes.
const IMAGE = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000f49444154789c63d0cf7ffde9a40f000bac0391f04b68c40000000049454e44ae426082",
  "hex",
);

function credentialFor(environment: (typeof ENVIRONMENTS)[number]): Credential {
  return makeCredential(ROOT, environment.keyId, `bpa_${Buffer.from(environment.tokenBytes, "hex").toString("base64url")}`);
}

// ---- keys.json: everything that derives, which never changes between runs

const derived = (label: string, value: Uint8Array) => ({ info: label, value: hex(value) });

export function keysFixture() {
  const inbox = deriveInboxKeys(ROOT);
  const credential = credentialFor(ENVIRONMENTS[0]);
  const text = formatCredential(credential);
  const fields = Buffer.from(text.slice(5), "base64url").subarray(0, 1340);
  const withCheck = (fields: Buffer) => {
    const check = sha256(Buffer.concat([Buffer.from("bpk1_"), fields])).subarray(0, 4);
    return "bpk1_" + Buffer.concat([fields, check]).toString("base64url");
  };
  // FIPS 203 forbids encoding a coefficient >= q (3329); 0xfff is such a coefficient.
  const badCoefficient = Buffer.from(fields);
  badCoefficient[92] = 0xff;
  badCoefficient[93] |= 0x0f;
  const lowOrder = Buffer.from(fields);
  lowOrder.fill(0, 1276, 1308);
  return {
    about:
      "Every derivation in spec/format.md and spec/pairing.md from one fixed root. Each key is HKDF-SHA256 of the key above it, " +
      "with an empty salt, `info` as ASCII and 32 bytes out. Values are hex unless they are text. An implementation must reproduce all of it exactly.",
    root: hex(ROOT),
    inbox: {
      encryption: { info: LABELS.inboxEncryption, privateKey: hex(inbox.privateKey), publicKey: hex(inbox.publicKey) },
      signing: { info: LABELS.inboxSigning, privateKey: hex(inbox.signingPrivateKey), publicKey: hex(inbox.signingPublicKey), publicKeyHash: hex(sha256(inbox.signingPublicKey)) },
      signInSecret: derived(LABELS.inboxSignIn, inbox.signInSecret),
      namesKey: derived(LABELS.inboxNames, inbox.namesKey),
    },
    acceptedCredentials: [{ case: "low-order-x25519-half", text: withCheck(lowOrder) }],
    refusedCredentials: [
      { case: "wrong-length", text: text.slice(0, -1) },
      { case: "wrong-check-value", text: text.slice(0, -1) + (text.endsWith("A") ? "B" : "A") },
      { case: "old-prefix", text: legacy.credential as string },
      { case: "noncanonical-mlkem", text: withCheck(badCoefficient) },
    ],
    environments: ENVIRONMENTS.map((environment) => {
      const { keyId, name } = environment;
      const credential = credentialFor(environment);
      const text = formatCredential(credential);
      // The name tag's input, put together here by hand.
      const length = (n: number) => Buffer.from([n >> 8, n & 0xff]);
      const tagOf = (text: string) => {
        const nameBytes = Buffer.from(text, "utf8");
        const tagInput = Buffer.concat([length(keyId.length), Buffer.from(keyId, "ascii"), length(nameBytes.length), nameBytes]);
        const tag = createHmac("sha256", inbox.namesKey).update(tagInput).digest();
        assert.equal(nameTag(ROOT, keyId, text), tag.toString("base64url"));
        return { tagInput, tag };
      };
      const { tagInput, tag } = tagOf(name);
      // The same name decomposed (NFD): other bytes, so another tag, and neither tag verifies for the other spelling.
      const decomposed = name.normalize("NFD");
      const decomposedTag = decomposed === name ? undefined : tagOf(decomposed);
      if (decomposedTag) {
        assert.ok(!nameTagMatches(ROOT, keyId, decomposed, tag.toString("base64url")));
        assert.ok(!nameTagMatches(ROOT, keyId, name, decomposedTag.tag.toString("base64url")));
      }
      // The same 32 bytes spelled differently: the last character's two spare bits set. It must not verify.
      const tagText = tag.toString("base64url");
      const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      const otherSpelling = tagText.slice(0, -1) + alphabet[alphabet.indexOf(tagText.at(-1)!) ^ 1];
      assert.deepEqual(Buffer.from(otherSpelling, "base64url"), tag);
      assert.ok(!nameTagMatches(ROOT, keyId, name, otherSpelling));
      assert.deepEqual(parseCredential(text), credential);
      const credentialBytes = Buffer.from(text.slice(5), "base64url");
      assert.equal(credentialBytes.length, 1344);
      const checkValue = sha256(Buffer.concat([Buffer.from("bpk1_", "ascii"), credentialBytes.subarray(0, 1340)])).subarray(0, 4);
      assert.deepEqual(credentialBytes.subarray(1340), checkValue);
      return {
        keyId,
        secret: derived(LABELS.environmentSecret(keyId), credential.secret),
        senderKey: derived(LABELS.sender, deriveSenderKey(credential.secret)),
        name,
        nameTag: { hmacInput: hex(tagInput), hmac: hex(tag), text: tagText, otherSpelling },
        ...(decomposedTag
          ? {
              decomposedName: {
                name: decomposed,
                nameTag: { hmacInput: hex(decomposedTag.tagInput), hmac: hex(decomposedTag.tag), text: decomposedTag.tag.toString("base64url") },
              },
            }
          : {}),
        serverToken: { bytes: environment.tokenBytes, text: credential.serverToken, hash: serverTokenHash(credential.serverToken) },
        credential: { bytes: hex(credentialBytes), checkValue: hex(checkValue), text },
        briefs: BRIEF_IDS.map((briefId) => {
          const briefKey = deriveBriefKey(credential.secret, briefId);
          return {
            briefId,
            briefKey: derived(LABELS.briefKey(briefId), briefKey),
            contentKey: derived(LABELS.content, deriveKey(briefKey, LABELS.content)),
            imageKey: derived(LABELS.image, deriveKey(briefKey, LABELS.image)),
            answerKey: derived(LABELS.answer, deriveKey(briefKey, LABELS.answer)),
            outcomeKey: derived(LABELS.outcome, deriveKey(briefKey, LABELS.outcome)),
            cancellationKey: derived(LABELS.cancellation, deriveKey(briefKey, LABELS.cancellation)),
          };
        }),
      };
    }),
  };
}

// ---- The record layout, stated again with this script's own numbers

const HEADER = 53;
const KEY_ID_AT = 2;
const BRIEF_ID_AT = 30;
const BRIEF_NONCE_AT = 1221; // header, 1120 bytes of HPKE enc, 48 of sealed brief key

function gcm(key: Uint8Array, nonce: Uint8Array, additionalData: Uint8Array, plaintext: Uint8Array): Buffer {
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(additionalData);
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

function header(type: number, keyId: string, briefId: string, version = 1): Buffer {
  return Buffer.concat([Buffer.from([version, type]), Buffer.from(keyId, "ascii"), Buffer.from(briefId, "ascii")]);
}

/** What a hand-built record may get wrong on purpose. Everything else about it is sealed as the spec says. */
interface Wrong {
  /** A version byte other than 1, with every step of the sealing done over it. */
  version?: number;
  /** Another type's byte in the header, sealed under the keys of the type the record is built as. */
  typeByte?: number;
  /** Another key id or brief id in the header, sealed under the keys of the ones asked for. */
  keyId?: string;
  briefId?: string;
}

function withSenderTag(tagged: Uint8Array, environmentSecret: Uint8Array): Buffer {
  return Buffer.concat([tagged, createHmac("sha256", deriveSenderKey(environmentSecret)).update(tagged).digest()]);
}

/**
 * A brief record put together by hand, so `info`, the additional data and the header can be made
 * wrong on purpose. `briefKey` seals a key of the caller's choosing instead of the derived one, as a
 * write-only credential would later: only a device, which unseals it, can open such a record. Nothing
 * outside this script and the tests can seal one.
 */
export async function buildBrief(
  credential: Credential,
  briefId: string,
  plaintext: Uint8Array,
  wrong: Wrong & { info?: Uint8Array; additionalData?: "header only" | "none"; briefKey?: Uint8Array; kemVector?: { ct: string; ss: string }; oldLabels?: boolean } = {},
): Promise<Buffer> {
  const head = header(wrong.typeByte ?? 1, wrong.keyId ?? credential.keyId, wrong.briefId ?? briefId, wrong.version);
  const label = (value: string) => wrong.oldLabels ? value.replace("briefingprotocol/", "briefingroom/") : value;
  const secret = wrong.oldLabels ? deriveKey(ROOT, label(LABELS.environmentSecret(credential.keyId))) : credential.secret;
  const briefKey = wrong.briefKey ?? deriveKey(secret, label(LABELS.briefKey(briefId)));
  const publicKey = wrong.oldLabels ? xwing().xwing_public_key(deriveKey(ROOT, label(LABELS.inboxEncryption))) : credential.inboxPublicKey;
  const info = wrong.info ?? head;
  const seal = wrong.kemVector ? sealWithSharedSecret(wrong.kemVector, info, briefKey) : xwing().seal(publicKey, info, briefKey);
  const clear = Buffer.concat([head, seal]);
  const additionalData = wrong.additionalData === "none" ? Buffer.alloc(0) : wrong.additionalData === "header only" ? head : clear;
  const nonce = randomBytes(12);
  const tagged = Buffer.concat([clear, nonce, gcm(deriveKey(briefKey, label(LABELS.content)), nonce, additionalData, plaintext)]);
  return Buffer.concat([tagged, createHmac("sha256", deriveKey(secret, label(LABELS.sender))).update(tagged).digest()]);
}

/** Any other record put together by hand: header, the named hash if any, nonce, ciphertext and tag. */
function buildRecord(
  type: 2 | 3 | 4 | 5,
  keys: BriefKeys,
  plaintext: Uint8Array,
  namedHash: Uint8Array | undefined,
  additionalData: "all" | "header only" | "none",
  wrong: Wrong = {},
): Buffer {
  const label = { 2: LABELS.image, 3: LABELS.answer, 4: LABELS.outcome, 5: LABELS.cancellation }[type];
  const head = header(wrong.typeByte ?? type, wrong.keyId ?? keys.keyId, wrong.briefId ?? keys.briefId, wrong.version);
  const clear = Buffer.concat([head, namedHash ?? Buffer.alloc(0)]);
  const nonce = randomBytes(12);
  const covered = additionalData === "all" ? clear : additionalData === "header only" ? head : Buffer.alloc(0);
  return Buffer.concat([clear, nonce, gcm(deriveKey(keys.briefKey, label), nonce, covered, plaintext)]);
}

function changed(record: Uint8Array, at: number, bytes: Uint8Array | string): Buffer {
  const copy = Buffer.from(record);
  copy.set(typeof bytes === "string" ? Buffer.from(bytes, "ascii") : bytes, at);
  return copy;
}

function flipped(record: Uint8Array, at: number): Buffer {
  const copy = Buffer.from(record);
  copy[at < 0 ? copy.length + at : at] ^= 0x01;
  return copy;
}

// ---- records.json

const plaintextOf = (json: object) => Buffer.from(JSON.stringify(json), "utf8");

function describe(type: RecordType, record: Buffer, plaintext: Buffer, key: Uint8Array, isJson: boolean) {
  const named = type === "answer" || type === "outcome";
  const nonceAt = type === "brief" ? BRIEF_NONCE_AT : HEADER + (named ? 32 : 0);
  const end = record.length - (type === "brief" ? 32 : 0);
  const parts = {
    header: hex(record.subarray(0, HEADER)),
    ...(type === "brief" ? { hpkeEnc: hex(record.subarray(53, 1173)), sealedBriefKey: hex(record.subarray(1173, 1221)) } : {}),
    ...(named ? { namedHash: hex(record.subarray(53, 85)) } : {}),
    nonce: hex(record.subarray(nonceAt, nonceAt + 12)),
    ciphertext: hex(record.subarray(nonceAt + 12, end - 16)),
    gcmTag: hex(record.subarray(end - 16, end)),
    ...(type === "brief" ? { senderTag: hex(record.subarray(end)) } : {}),
  };
  assert.equal(Object.values(parts).join(""), hex(record));
  // Sealing again with the record's own nonce must give its bytes: AES-GCM is fixed by key, nonce and additional data.
  const additionalData = record.subarray(0, nonceAt);
  assert.equal(hex(gcm(key, record.subarray(nonceAt, nonceAt + 12), additionalData, plaintext)), parts.ciphertext + parts.gcmTag);
  return {
    record: hex(record),
    sha256: hex(sha256(record)),
    parts,
    key: hex(key),
    additionalData: hex(additionalData),
    plaintext: hex(plaintext),
    ...(isJson ? { plaintextText: plaintext.toString("utf8") } : {}),
  };
}

async function recordsFixture() {
  const [environment] = ENVIRONMENTS;
  const [briefId] = BRIEF_IDS;
  const credential = credentialFor(environment);
  const keys = briefKeys(credential, briefId);
  const key = (type: Exclude<RecordType, "brief">) => deriveKey(keys.briefKey, LABELS[type]);

  const image = sealImage(keys, IMAGE);
  const content = {
    spec: 1,
    title: "Wall page: one review finding",
    body: "PR #362 is ready to merge. The review found one issue.",
    repo: "gallery-web",
    branch: "claude/wall-library",
    agent: "Claude Code",
    points: [
      {
        id: "p1",
        title: "People with no frame now get a page that lists their library",
        tag: "Medium · confirmed",
        tagColor: "orange",
        body: "The new person page renders the library grid for everyone.",
        images: [{ id: "up_3n8v1c7w5k2d", sha256: hex(recordHash(image)), type: "image/png", width: 2, height: 1, bytes: IMAGE.length, caption: "After · phone" }],
        select: "one",
        options: [
          { id: "o1", label: "Show the grid only to people with a frame", description: "", recommended: true, requiresNote: false, details: "" },
          { id: "o2", label: "Leave it for the follow-up list", description: "", recommended: false, requiresNote: false, details: "" },
        ],
      },
      {
        id: "p2",
        title: "Tabs sit under the grid at phone widths",
        tag: null,
        tagColor: null,
        body: "",
        images: [],
        select: "one",
        options: [{ id: "o1", label: "Move the tabs above the grid", description: "", recommended: true, requiresNote: false, details: "" }],
      },
      {
        id: "p3",
        title: "Which pages get the empty state?",
        tag: null,
        tagColor: null,
        body: "",
        images: [],
        select: "many",
        options: [
          { id: "o1", label: "Library", description: "", recommended: true, requiresNote: false, details: "" },
          { id: "o2", label: "Profile", description: "", recommended: false, requiresNote: false, details: "" },
          { id: "o3", label: "Search", description: "", recommended: true, requiresNote: false, details: "" },
        ],
      },
    ],
  };
  const brief = await sealBrief(credential, briefId, content);
  const opened = await openBrief(ROOT, environment.keyId, briefId, brief);
  // One answer of each shape: an option chosen, `option: null` with a note, and a `many` point's list.
  const response = {
    note: "Merge if CI is green.",
    points: [
      { id: "p1", option: "o1", note: "" },
      { id: "p2", option: null, note: "Leave it, but file an issue." },
      { id: "p3", options: ["o1", "o3"], note: "" },
    ],
  };
  const answer = sealAnswer(opened, response);
  const outcome = sealOutcome(keys, recordHash(answer), { text: "Merged as 4c1d2e9." });
  const cancellation = sealCancellation(keys, { reason: "They answered in the session." });
  const cancellationWithoutReason = sealCancellation(keys, { reason: null });

  // Both sides read every record they are meant to before anything is written out.
  assert.deepEqual(opened.content, content);
  assert.deepEqual(readContent(openOwnBrief(credential, briefId, brief)), content);
  assert.deepEqual(openImage(opened.keys, image, hex(recordHash(image))), IMAGE);
  assert.deepEqual(readResponse(openAnswer(keys, answer, recordHash(brief)), opened.content), response);
  assert.equal(readOutcome(openOutcome(opened.keys, outcome, recordHash(answer))), "Merged as 4c1d2e9.");
  assert.equal(readCancellation(openCancellation(opened.keys, cancellation)), "They answered in the session.");

  const describeBrief = (record: Buffer, plaintext: Buffer, briefKey: Uint8Array) => {
    const entry = describe("brief", record, plaintext, deriveKey(briefKey, LABELS.content), true);
    const senderTagInput = record.subarray(0, record.length - 32);
    assert.equal(hex(createHmac("sha256", deriveSenderKey(credential.secret)).update(senderTagInput).digest()), entry.parts.senderTag);
    return {
      ...entry,
      hpkeInfo: hex(record.subarray(0, HEADER)),
      briefKey: hex(briefKey),
      senderTagInput: hex(senderTagInput),
      senderKey: hex(deriveSenderKey(credential.secret)),
    };
  };

  // A brief whose sealed brief key is random, not the one its environment derives. The device must
  // use the key it unseals for the brief's other records; its environment cannot open any of them.
  const randomBriefKey = randomBytes(32);
  const randomKeys: BriefKeys = { keyId: environment.keyId, briefId, briefKey: randomBriefKey };
  const deviceOnlyImage = sealImage(randomKeys, IMAGE);
  const deviceOnlyContent = {
    ...content,
    title: "A brief only the device can open",
    points: [{ ...content.points[0], images: [{ ...content.points[0].images[0], sha256: hex(recordHash(deviceOnlyImage)) }] }],
  };
  const deviceOnlyBrief = await buildBrief(credential, briefId, plaintextOf(deviceOnlyContent), { briefKey: randomBriefKey });
  const deviceOnlyOpened = await openBrief(ROOT, environment.keyId, briefId, deviceOnlyBrief);
  const deviceOnlyResponse = { note: "", points: [{ id: "p1", option: "o2", note: "" }] };
  const deviceOnlyAnswer = sealAnswer(deviceOnlyOpened, deviceOnlyResponse);
  assert.deepEqual(deviceOnlyOpened.keys.briefKey, randomBriefKey);
  assert.deepEqual(deviceOnlyOpened.content, deviceOnlyContent);
  assert.deepEqual(openImage(deviceOnlyOpened.keys, deviceOnlyImage, hex(recordHash(deviceOnlyImage))), IMAGE);
  assert.deepEqual(deviceOpenAnswer(deviceOnlyOpened, deviceOnlyAnswer), deviceOnlyResponse);
  assert.throws(() => openOwnBrief(credential, briefId, deviceOnlyBrief), (err) => err instanceof CryptoError && err.refusal === "authentication");
  assert.throws(() => openAnswer(keys, deviceOnlyAnswer, recordHash(deviceOnlyBrief)), (err) => err instanceof CryptoError && err.refusal === "authentication");

  return {
    about:
      "One valid record of each type, all for the first environment and the first brief id of keys.json, and under `deviceOnly` a brief only " +
      "a device can open, with its image and answer. An implementation must open each one " +
      "to `plaintext`. Sealing is random, so it cannot reproduce `record` from scratch, but everything else here is exact: `parts` in order are the " +
      "record; AES-256-GCM under `key` with `parts.nonce` and `additionalData` turns `plaintext` into `parts.ciphertext` and `parts.gcmTag`; " +
      "`sha256` is SHA-256 of `record`.",
    keyId: environment.keyId,
    briefId,
    brief: describeBrief(brief, plaintextOf(content), keys.briefKey),
    image: describe("image", image, IMAGE, key("image"), false),
    answer: describe("answer", answer, plaintextOf(response), key("answer"), true),
    outcome: describe("outcome", outcome, plaintextOf({ text: "Merged as 4c1d2e9." }), key("outcome"), true),
    cancellation: describe("cancellation", cancellation, plaintextOf({ reason: "They answered in the session." }), key("cancellation"), true),
    cancellationWithoutReason: describe("cancellation", cancellationWithoutReason, plaintextOf({ reason: null }), key("cancellation"), true),
    deviceOnly: {
      about:
        "A second brief record under the same key id and brief id, whose sealed brief key is 32 random bytes rather than the key its " +
        "environment derives, with an image and an answer under that key. A device opens all three, using the brief key it unseals " +
        "(`brief.briefKey`) and never one derived from the environment's secret. The environment cannot open any of them: its own " +
        "derived key fails the content's AES-GCM tag.",
      brief: describeBrief(deviceOnlyBrief, plaintextOf(deviceOnlyContent), randomBriefKey),
      image: describe("image", deviceOnlyImage, IMAGE, deriveKey(randomBriefKey, LABELS.image), false),
      answer: describe("answer", deviceOnlyAnswer, plaintextOf(deviceOnlyResponse), deriveKey(randomBriefKey, LABELS.answer), true),
    },
    valid: { brief, image, answer, outcome, cancellation, content, response },
  };
}

// ---- tampered.json

export interface TamperedCase {
  name: string;
  type: RecordType;
  /** Who is handed this record in practice, and so must refuse it. */
  readBy: ("device" | "environment")[];
  /** What the reader was asked to open: the ids, and the hash where the type has one. */
  keyId: string;
  briefId: string;
  namedHash?: string;
  /** For an image: the hash the brief's content lists for it. */
  sha256?: string;
  record: string;
  why: string;
  refusal?: CryptoError["refusal"];
  step?: number;
}

/**
 * Runs one case through the module the way the test does: the reader must refuse it with a
 * CryptoError. Each side reads with its own code, the device with crypto-device.ts's, and both read
 * an answer against `answered`, the content of the brief it answers.
 */
export async function refusal(test: TamperedCase, reader: "device" | "environment", answered: Content): Promise<CryptoError["refusal"] | "accepted"> {
  const environment = ENVIRONMENTS.find((e) => e.keyId === test.keyId)!;
  const credential = credentialFor(environment);
  const record = Buffer.from(test.record, "hex");
  const hash = test.namedHash ? Buffer.from(test.namedHash, "hex") : undefined;
  // Both sides hold the same brief key for these briefs, however they came by it.
  const keys: BriefKeys = { keyId: test.keyId, briefId: test.briefId, briefKey: deriveBriefKey(deriveEnvironmentSecret(ROOT, test.keyId), test.briefId) };
  try {
    if (test.type === "brief") {
      if (reader === "device") await openBrief(ROOT, test.keyId, test.briefId, record);
      else readContent(openOwnBrief(credential, test.briefId, record));
    } else if (test.type === "image") openImage(keys, record, test.sha256!);
    else if (test.type === "answer") {
      if (reader === "device") deviceOpenAnswer({ keys, recordHash: hash!, content: answered }, record);
      else readResponse(openAnswer(keys, record, hash!), answered);
    }
    else if (test.type === "outcome") readOutcome(openOutcome(keys, record, hash!));
    else readCancellation(openCancellation(keys, record));
  } catch (err) {
    if (err instanceof CryptoError) return err.refusal;
    throw err;
  }
  return "accepted";
}

async function tamperedFixture(valid: Awaited<ReturnType<typeof recordsFixture>>["valid"]): Promise<TamperedCase[]> {
  const [a, b] = ENVIRONMENTS;
  const [x, y] = BRIEF_IDS;
  const credentialA = credentialFor(a);
  const credentialB = credentialFor(b);
  const keysA = briefKeys(credentialA, x);
  const cases: TamperedCase[] = [];
  const both: TamperedCase["readBy"] = ["device", "environment"];

  const TYPES = {
    brief: { byte: 1, otherByte: 3, record: valid.brief, readBy: both, minimum: 1281 },
    image: { byte: 2, otherByte: 5, record: valid.image, readBy: ["device"], minimum: 81 },
    answer: { byte: 3, otherByte: 4, record: valid.answer, readBy: both, minimum: 113 },
    outcome: { byte: 4, otherByte: 3, record: valid.outcome, readBy: both, minimum: 113 },
    cancellation: { byte: 5, otherByte: 2, record: valid.cancellation, readBy: both, minimum: 81 },
  } as const satisfies Record<RecordType, unknown>;
  const namedHashOf = { answer: recordHash(valid.brief), outcome: recordHash(valid.answer) };

  // Genuine records of every type for one environment and brief id, sealed by the module as a real
  // environment and device would: the second brief id of the first environment, and the first brief
  // id of the second environment. Each brief lists its own image, so the two are a usable pair.
  const genuine = async (credential: Credential, briefId: string): Promise<Record<RecordType, { record: Buffer; namedHash?: Buffer }>> => {
    const keys = briefKeys(credential, briefId);
    const image = sealImage(keys, IMAGE);
    const [point, ...points] = valid.content.points;
    const content = { ...valid.content, points: [{ ...point, images: [{ ...point.images[0], sha256: hex(recordHash(image)) }] }, ...points] };
    const brief = await sealBrief(credential, briefId, content);
    const opened = await openBrief(ROOT, credential.keyId, briefId, brief);
    assert.deepEqual(openImage(opened.keys, image, content.points[0].images[0].sha256), IMAGE);
    const answer = sealAnswer(opened, valid.response);
    return {
      brief: { record: brief },
      image: { record: image },
      answer: { record: answer, namedHash: recordHash(brief) },
      outcome: { record: sealOutcome(keys, recordHash(answer), { text: "Merged as 4c1d2e9." }), namedHash: recordHash(answer) },
      cancellation: { record: sealCancellation(keys, { reason: "They answered in the session." }) },
    };
  };
  const otherRecords = { brief: await genuine(credentialA, y), environment: await genuine(credentialB, x) };
  const plaintexts = {
    brief: plaintextOf(valid.content),
    image: IMAGE,
    answer: plaintextOf(valid.response),
    outcome: plaintextOf({ text: "Merged as 4c1d2e9." }),
    cancellation: plaintextOf({ reason: "They answered in the session." }),
  };

  for (const type of Object.keys(TYPES) as RecordType[]) {
    const { record, readBy, otherByte, minimum } = TYPES[type];
    const isBrief = type === "brief";
    const namedHash = type === "answer" || type === "outcome" ? namedHashOf[type] : undefined;
    // A brief's sender tag covers everything, so a change the environment itself could make is given a fresh tag.
    const retag = (bytes: Buffer, by: Credential) => (isBrief ? withSenderTag(bytes.subarray(0, bytes.length - 32), by.secret) : bytes);
    const add = (suffix: string, bytes: Buffer, why: string, expect: { keyId?: string; briefId?: string; namedHash?: Uint8Array; readBy?: TamperedCase["readBy"]; refusal?: CryptoError["refusal"]; step?: number } = {}) =>
      cases.push({
        name: `${type}-${suffix}`,
        ...(expect.refusal ? { refusal: expect.refusal, step: expect.step } : {}),
        type,
        readBy: [...(expect.readBy ?? readBy)],
        keyId: expect.keyId ?? a.keyId,
        briefId: expect.briefId ?? x,
        ...(namedHash ? { namedHash: hex(expect.namedHash ?? namedHash) } : {}),
        // The hash a hostile environment would list for the bytes it uploaded: the record's own.
        ...(type === "image" ? { sha256: hex(sha256(bytes)) } : {}),
        record: hex(bytes),
        why,
      });

    add("version-changed", changed(record, 0, Buffer.from([2])), "Byte 0 says version 2. A reader of version 1 refuses a version it does not know before anything else.");
    add("type-changed", changed(record, 1, Buffer.from([otherByte])), `Byte 1 says record type ${otherByte}, which is not a ${type} record.`);
    add("key-id-changed", changed(record, KEY_ID_AT, b.keyId), "The header names the second environment's key id, and the reader asked for the first one's.");
    add("brief-id-changed", changed(record, BRIEF_ID_AT, y), "The header names the second brief id, and the reader asked for the first.");
    add(
      "moved-to-another-environment",
      retag(changed(record, KEY_ID_AT, b.keyId), credentialB),
      isBrief
        ? "The header names the second environment's key id and the sender tag was made again with that environment's sender key, so the header and " +
            "the tag both check for the second environment. The brief key was sealed with the first header as HPKE's info, so it does not open."
        : "The header names the second environment's key id, which is what the reader asked for. The record was sealed for the first environment, " +
            "so the key and the additional data both differ.",
      { keyId: b.keyId },
    );
    add(
      "moved-to-another-brief",
      retag(changed(record, BRIEF_ID_AT, y), credentialA),
      isBrief
        ? "The header names the second brief id and the sender tag was made again by the same environment, so the header and the tag both check " +
            "for the second brief. The brief key was sealed with the first header as HPKE's info, so it does not open."
        : "The header names the second brief id, which is what the reader asked for. The record was sealed for the first brief, so the key and " +
            "the additional data both differ.",
      { briefId: y },
    );
    add(
      "ciphertext-changed",
      retag(flipped(record, isBrief ? -60 : -20), credentialA),
      `One bit of the ciphertext is flipped${isBrief ? ", and the sender tag was made again over the result" : ""}. The AES-GCM tag no longer verifies.`,
    );
    add(
      "truncated", record.subarray(0, minimum - 1), `It is ${minimum - 1} bytes, one fewer than the shortest ${type} record.`,
      isBrief ? { refusal: "malformed", step: 2 } : {},
    );

    if (isBrief) {
      add("old-format-short", Buffer.from(legacy.deviceOnlyBrief, "hex"), "The original X25519 device-only brief, below the new minimum.", { refusal: "malformed", step: 2 });
      add("old-format-long", Buffer.from(legacy.brief, "hex"), "The original X25519 brief. Its sender tag uses the old labels.", { refusal: "authentication", step: 3 });
      add("old-labels", await buildBrief(credentialA, x, plaintexts.brief, { oldLabels: true }), "The new layout sealed throughout under the old label prefix.", { refusal: "authentication", step: 3 });
      add("truncated-inside-enc", record.subarray(0, 1172), "The record ends inside the X-Wing encapsulation.", { refusal: "malformed", step: 2 });
      add("mlkem-enc-changed", retag(flipped(record, 53), credentialA), "Changed ML-KEM ciphertext under a fresh sender tag. The device cannot open the sealed brief key.", { readBy: ["device"], refusal: "authentication", step: 4 });
      for (const firstByte of [0, 1]) {
        const point = Buffer.alloc(32);
        point[0] = firstByte;
        const modified = retag(changed(record, 53 + 1088, point), credentialA);
        add(`enc-x25519-replaced-with-${firstByte}`, modified, "Only the X25519 half of enc changed, followed by a fresh sender tag.", { readBy: ["device"], refusal: "authentication", step: 4 });
      }
      // Only the test crate can decapsulate under the accepting computation. Its shared secrets
      // belong to this inbox; the draft's Appendix C recipient is a different key.
      const output = execFileSync("cargo", ["test", "--locked", "--test", "xwing", "print_record_shared_secrets", "--", "--ignored", "--nocapture"], {
        cwd: new URL("../../rust/", import.meta.url), encoding: "utf8",
      });
      const result = /^RECORD_SHARED_SECRETS=(.+)$/m.exec(output);
      assert.ok(result, "missing accepting X-Wing shared secrets");
      const vectors: Record<string, { ct: string; ss: string }> = JSON.parse(result[1]);
      assert.equal(Object.keys(vectors).length, 14);
      for (const [point, kemVector] of Object.entries(vectors)) {
        const sealed = await buildBrief(credentialA, x, plaintexts.brief, { kemVector });
        assert.deepEqual(readContent(openOwnBrief(credentialA, x, sealed)), valid.content);
        add(`low-order-${point}`, sealed, `X25519 encoding ${point}, with valid HPKE, content and sender tags under the accepting computation.`, { readBy: ["device"], refusal: "authentication", step: 4 });
      }
      add("sender-tag-changed", flipped(record, -1), "One bit of the sender tag is flipped.");
      add(
        "tagged-by-another-environment",
        withSenderTag(record.subarray(0, record.length - 32), credentialB.secret),
        "The header names the first environment and the sender tag was made with the second environment's sender key: one environment passing a brief off as another's.",
      );
      add(
        "sealed-key-changed",
        retag(flipped(record, 1173), credentialA),
        "One bit of the sealed brief key is flipped, and the sender tag was made again over the result. A device cannot unseal it; " +
          "for the environment, which derives the brief key instead, the content's additional data covers the sealed key and no longer matches.",
      );
      add(
        "sealed-with-empty-info",
        await buildBrief(credentialA, x, plaintexts.brief, { info: new Uint8Array(0) }),
        "Right in every way but one: the brief key was sealed with an empty HPKE info instead of the header. A device must unseal the key with " +
          "the header as info, and so refuses. (The environment never unseals, so it cannot tell.)",
        { readBy: ["device"] },
      );
      add(
        "additional-data-header-only",
        await buildBrief(credentialA, x, plaintexts.brief, { additionalData: "header only" }),
        "The content was encrypted with only the 53-byte header as additional data, leaving out the HPKE encapsulated key and the sealed brief key.",
      );
      add(
        "without-additional-data",
        await buildBrief(credentialA, x, plaintexts.brief, { additionalData: "none" }),
        "The content was encrypted with no additional data. Everything else, the sender tag included, is right.",
      );
    } else {
      const byte = TYPES[type].byte as 2 | 3 | 4 | 5;
      add(
        "without-additional-data",
        buildRecord(byte, keysA, plaintexts[type], namedHash, "none"),
        "Encrypted under the right key with no additional data. A reader that leaves the additional data out would accept it.",
      );
    }

    // Sealed as the spec says in every way but one header byte, which every step of the sealing
    // covered: only a reader that checks that byte itself refuses these.
    const asked = `The reader asks for a ${type} record of the first environment's key id and the first brief id.`;
    const byte = TYPES[type].byte as 1 | 2 | 3 | 4 | 5;
    const sealedWith = (wrong: Wrong) =>
      byte === 1 ? buildBrief(credentialA, x, plaintexts.brief, wrong) : Promise.resolve(buildRecord(byte, keysA, plaintexts[type], namedHash, "all", wrong));
    add(
      "sealed-as-version-2",
      await sealedWith({ version: 2 }),
      `${asked} The record is sealed correctly throughout, with byte 0 set to 2 before sealing, so every tag verifies over it. ` +
        "A reader of version 1 refuses a version it does not know before anything else.",
    );
    // Another type whose layout is the same, so nothing but the type byte tells them apart (a brief's
    // layout is its own, so it takes the answer's byte).
    const sameLayout = { 1: 3, 2: 5, 3: 4, 4: 3, 5: 2 }[byte];
    add(
      `sealed-with-type-${sameLayout}`,
      await sealedWith({ typeByte: sameLayout }),
      `${asked} The record is laid out and sealed as a ${type} record under the ${type} keys, but byte 1 says type ${sameLayout}, and every tag ` +
        "verifies over that byte. Only the reader's own check of the type byte refuses it.",
    );
    // Genuine records, untouched, of what was not asked for.
    const ofOtherBrief = otherRecords.brief[type];
    add(
      "of-another-brief",
      ofOtherBrief.record,
      `${asked} The server serves a genuine, untouched ${type} record of the second brief id of the same environment. ` +
        (isBrief
          ? "Its sender tag, HPKE info and additional data all check against its own header, so only comparing the header's brief id with the one asked for refuses it on a device."
          : "A reader that takes the brief id from the record instead of the one it asked for would open it.") +
        (namedHash ? ` The reader holds the hash it names, as it would after being served that brief's records.` : ""),
      { namedHash: ofOtherBrief.namedHash },
    );
    const ofOtherEnvironment = otherRecords.environment[type];
    add(
      "of-another-environment",
      ofOtherEnvironment.record,
      `${asked} The server serves a genuine, untouched ${type} record that the second environment sealed for the first brief id. ` +
        "A device that takes the key id from the record instead of the one the metadata gave would open it." +
        (namedHash ? ` The reader holds the hash it names.` : ""),
      { namedHash: ofOtherEnvironment.namedHash },
    );
    // Sealed under the keys of the ids asked for, as only the environment asked for could, with one
    // id in the header changed before sealing: every tag verifies over it. Deriving keys from the ids
    // asked for opens these, so only comparing that one id of the header refuses them.
    add(
      "header-names-another-key-id",
      await sealedWith({ keyId: b.keyId }),
      `${asked} The record is sealed throughout under the keys of those ids, but its header names the second environment's key id, and ` +
        "every tag verifies over that header. Only comparing the header's key id with the one asked for refuses it.",
    );
    add(
      "header-names-another-brief-id",
      await sealedWith({ briefId: y }),
      `${asked} The record is sealed throughout under the keys of those ids, but its header names the second brief id, and ` +
        "every tag verifies over that header. Only comparing the header's brief id with the one asked for refuses it.",
    );

    if (namedHash && (type === "answer" || type === "outcome")) {
      const names = type === "answer" ? "the brief record" : "the answer record";
      const another = sha256(Buffer.from(`another ${type}`));
      add("named-hash-changed", flipped(record, HEADER), `One bit of the SHA-256 it names is flipped, so it no longer names ${names} the reader holds.`);
      add(
        "names-another-record",
        buildRecord(TYPES[type].byte, keysA, plaintexts[type], another, "all"),
        `Validly sealed for this brief, but naming a SHA-256 that is not ${names} the reader holds. Nothing fails to decrypt: the reader must compare the hash itself.`,
      );
      add(
        "additional-data-header-only",
        buildRecord(TYPES[type].byte, keysA, plaintexts[type], namedHash, "header only"),
        "Encrypted with only the 53-byte header as additional data, leaving out the SHA-256 it names.",
      );
    }
  }

  cases.push({
    name: "image-not-the-one-listed",
    type: "image",
    readBy: ["device"],
    keyId: a.keyId,
    briefId: x,
    sha256: hex(sha256(Buffer.from("another image"))),
    record: hex(valid.image),
    why: "A valid image record of this brief, but the brief's content lists a different SHA-256 for the image. The hash is checked before anything is decrypted.",
  });
  cases.push({
    name: "image-listed-in-uppercase",
    type: "image",
    readBy: ["device"],
    keyId: a.keyId,
    briefId: x,
    sha256: hex(sha256(valid.image)).toUpperCase(),
    record: hex(valid.image),
    why:
      "A valid image record of this brief, and the brief's content lists its SHA-256 in uppercase hex. The listed hash is compared as text " +
      "with the lowercase hex of the record's SHA-256, never decoded, so any other spelling of the same 32 bytes does not match.",
  });

  // Authentic records, sealed for exactly what is asked for, whose plaintext is not what the type holds.
  const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
  const { points: _points, ...contentWithoutPoints } = valid.content;
  // The first point's one image, changed; the rest of the content as it is.
  const withImage = (change: (image: Record<string, unknown>) => Record<string, unknown>) => {
    const [point, ...points] = valid.content.points;
    return plaintextOf({ ...valid.content, points: [{ ...point, images: [change({ ...point.images[0] })] }, ...points] });
  };
  const without = (field: string) => (image: Record<string, unknown>) => {
    const { [field]: _left, ...rest } = image;
    return rest;
  };
  // The response with its first point's answer replaced.
  const withAnswer = (answer: unknown) => plaintextOf({ ...valid.response, points: [answer, ...valid.response.points.slice(1)] });
  // Valid JSON text but for one byte: the title's "é" with its second byte gone, which leaves 0xC3 before a space.
  const contentText = plaintextOf({ ...valid.content, title: "Café page: one review finding" });
  const brokenAt = contentText.indexOf(Buffer.from("é", "utf8"));
  const invalidUtf8 = Buffer.concat([contentText.subarray(0, brokenAt + 1), contentText.subarray(brokenAt + 2)]);
  const plaintextCases: [RecordType, string, Buffer, string][] = [
    ["brief", "content-spec-a-string", plaintextOf({ ...valid.content, spec: "1" }), "`spec` is the string \"1\", not a number."],
    ["brief", "content-without-points", plaintextOf(contentWithoutPoints), "The content has no `points`."],
    ["brief", "content-starts-with-bom", Buffer.concat([BOM, plaintextOf(valid.content)]), "The content's UTF-8 starts with a byte order mark."],
    [
      "brief",
      "content-invalid-utf8-in-a-string",
      invalidUtf8,
      "The title's \"é\" lost its second byte, so 0xC3 stands before a space: not UTF-8, inside an otherwise valid JSON string. A decoder that " +
        "puts U+FFFD in its place would parse it.",
    ],
    ...["id", "sha256", "type", "width", "height", "bytes"].map(
      (field): [RecordType, string, Buffer, string] => ["brief", `content-image-without-${field}`, withImage(without(field)), `The first point's image has no \`${field}\`.`],
    ),
    ["brief", "content-image-id-a-path", withImage((image) => ({ ...image, id: "../environments" })), "The image's `id` is `../environments`, not an upload id: it would go into a request path."],
    ["brief", "content-image-id-in-uppercase", withImage((image) => ({ ...image, id: "up_3N8V1C7W5K2D" })), "The image's `id` is in uppercase, which no upload id is."],
    ["answer", "response-point-not-an-object", withAnswer("o1"), "The first point's answer is the string \"o1\", not an object."],
    ["answer", "response-point-without-id", withAnswer({ option: "o1", note: "" }), "The first point's answer has no `id`."],
    ["answer", "response-point-note-null", withAnswer({ id: "p1", option: "o1", note: null }), "The first point's `note` is null, not a string."],
    ["answer", "response-point-option-and-options", withAnswer({ id: "p1", option: "o1", options: ["o1"], note: "" }), "The first point's answer has both `option` and `options`."],
    ["answer", "response-point-option-a-number", withAnswer({ id: "p1", option: 1, note: "" }), "The first point's `option` is the number 1, neither a string nor null."],
    ["answer", "response-point-options-not-strings", withAnswer({ id: "p1", options: [1], note: "" }), "The first point's `options` holds a number, not option ids."],
    ["answer", "response-without-points", plaintextOf({ note: "" }), "The response has no `points`."],
    ["answer", "response-note-null", plaintextOf({ ...valid.response, note: null }), "The response's `note` is null, not a string."],
    ["outcome", "empty-text", plaintextOf({ text: "" }), "The outcome's `text` is the empty string."],
    ["outcome", "without-text", plaintextOf({}), "The outcome has no `text`."],
    ["outcome", "not-an-object", plaintextOf(["Merged as 4c1d2e9."]), "The plaintext is a JSON array, not an object."],
    ["cancellation", "empty-reason", plaintextOf({ reason: "" }), "The cancellation's `reason` is the empty string. Only a non-empty string or null is a reason."],
    ["cancellation", "without-reason", plaintextOf({}), "The cancellation has no `reason`. It is always present, null when none was given."],
    ["cancellation", "starts-with-bom", Buffer.concat([BOM, plaintextOf({ reason: null })]), "The cancellation's UTF-8 starts with a byte order mark."],
    [
      "cancellation",
      "encoded-as-utf-16",
      Buffer.from(JSON.stringify({ reason: null }), "utf16le"),
      "The cancellation is `{\"reason\":null}` in UTF-16LE, which some JSON libraries detect and read. As UTF-8 it is valid but holds NULs, which JSON does not allow.",
    ],
  ];
  for (const [type, suffix, plaintext, why] of plaintextCases) {
    const namedHash = type === "answer" || type === "outcome" ? namedHashOf[type] : undefined;
    cases.push({
      name: `${type}-${suffix}`,
      type,
      readBy: both,
      keyId: a.keyId,
      briefId: x,
      ...(namedHash ? { namedHash: hex(namedHash) } : {}),
      record: hex(type === "brief" ? await buildBrief(credentialA, x, plaintext) : sealRecord(type as "answer" | "outcome" | "cancellation", keysA, plaintext, namedHash)),
      why: `Sealed correctly for the ${type} record asked for, so it decrypts. ${why} A reader refuses a plaintext that is not what its type holds.`,
    });
  }

  // What this script builds by hand is right when nothing is made wrong, so each case fails only for its stated reason.
  const sound = await buildBrief(credentialA, x, plaintexts.brief);
  assert.deepEqual((await openBrief(ROOT, a.keyId, x, sound)).content, valid.content);
  assert.deepEqual(readContent(openOwnBrief(credentialA, x, sound)), valid.content);
  const answered = readContent(plaintexts.brief);
  assert.deepEqual(readResponse(openAnswer(keysA, buildRecord(3, keysA, plaintexts.answer, namedHashOf.answer, "all"), namedHashOf.answer), answered), valid.response);
  for (const test of cases) {
    for (const reader of test.readBy) assert.notEqual(await refusal(test, reader, answered), "accepted", `${test.name} was accepted by the ${reader}`);
  }
  return cases;
}

// ---- Writing

function write(name: string, value: unknown): void {
  writeFileSync(OUT + name, JSON.stringify(value, null, 2) + "\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(OUT, { recursive: true });
  write("keys.json", keysFixture());
  const { valid, ...records } = await recordsFixture();
  write("records.json", records);
  write("tampered.json", {
    about:
      "Records that must be refused. Each case says what the reader was asked to open (`keyId`, `briefId`, and `namedHash` or `sha256` where the " +
      "type has one), who reads such a record (`readBy`) and what is wrong with it (`why`). Keys are the ones keys.json gives for that key id and brief id. " +
      "Each reader refuses every case it is given. A refusal and step, where present, name the required verdict and opening step.",
    cases: await tamperedFixture(valid),
  });
  console.log(`Wrote keys.json, records.json and tampered.json to ${OUT}`);
}
