// The encryption of spec/format.md: src/crypto.ts (an environment's side) against
// src/crypto-device.ts (a device's) and the committed vectors in
// vectors/crypto, which the iOS implementation is tested against too.
import { xwing } from "../src/xwing.ts";
import { knownAnswerSeal } from "../scripts/qr-vector-keys.ts";
import assert from "node:assert/strict";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
} from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { keysFixture, refusal, type TamperedCase } from "../scripts/crypto-vectors.ts";
import { linkingFixture, openSealedRoot, readDeviceLink } from "../scripts/linking-vectors.ts";
import { pairingFixture, readLink } from "../scripts/pairing-vectors.ts";
import { validationCases } from "../scripts/validation-cases.ts";
import { SPEC } from "../src/api.ts";
import {
  CONTENT_SPEC,
  CryptoError,
  IMAGE_RECORD_OVERHEAD,
  LABELS,
  RECORD_CAPS,
  briefKeys,
  checkBriefRecord,
  deriveKey,
  deriveSenderKey,
  formatCredential,
  isBriefId,
  isKeyId,
  newBriefId,
  newPairingKey,
  openAnswer,
  openCancellation,
  openOutcome,
  openOwnBrief,
  openSealedCredential,
  pairingId,
  pairingKeyHash,
  pairingCodeTag,
  pairingLink,
  pairingPayload,
  pairingSealInfo,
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
  type Refusal,
} from "../src/crypto.ts";
import {
  deriveInboxKeys,
  makeCredential,
  nameTag,
  nameTagMatches,
  newKeyId,
  newRoot,
  newServerToken,
  openAnswer as deviceOpenAnswer,
  openBrief,
  openImage,
  sealAnswer,
  sealCredentialForPairing,
  serverTokenHash,
} from "../src/crypto-device.ts";
import { CliError } from "../src/errors.ts";
import { isSavedName, proposedName } from "../src/pair-name.ts";
import { readCancellation, readContent, readOutcome, readResponse } from "../src/plaintext.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../vectors/crypto/${name}`, import.meta.url), "utf8"));
const bytes = (hex: string) => Buffer.from(hex, "hex");

async function refused(run: () => unknown, why: Refusal): Promise<void> {
  await assert.rejects(
    async () => run(),
    (err) => err instanceof CryptoError && err.refusal === why,
    `expected a refusal for "${why}"`,
  );
}

// A fresh inbox with one environment, as the app and a pasted credential would leave things.
function pairing() {
  const root = newRoot();
  const keyId = newKeyId();
  const credential = makeCredential(root, keyId, newServerToken());
  return { root, keyId, credential };
}

const CONTENT = {
  spec: 1,
  title: "Ship it?",
  body: "",
  repo: null,
  branch: null,
  agent: null,
  points: [
    {
      id: "p1",
      title: "Merge now",
      tag: null,
      tagColor: null,
      body: "",
      images: [],
      select: "one",
      options: [{ id: "o1", label: "Yes", description: "", recommended: false, requiresNote: false, details: "" }],
    },
  ],
};
const RESPONSE = { note: "", points: [{ id: "p1", option: "o1", note: "Go 🚀" }] };

describe("ids and the credential", () => {
  test("ids have the spec's shape", () => {
    assert.match(newBriefId(), /^br_[a-z0-9]{20}$/);
    assert.match(newKeyId(), /^ek_[a-z0-9]{25}$/);
    assert.ok(isBriefId(newBriefId()) && isKeyId(newKeyId()));
    assert.ok(!isBriefId("br_8f3k2m9xq4tz") && !isBriefId(`${newBriefId()}a`) && !isBriefId(newBriefId().toUpperCase()) && !isKeyId(newBriefId()));
  });

  test("a credential survives formatting and parsing, ASCII white space around it ignored", async () => {
    const { credential } = pairing();
    const text = formatCredential(credential);
    assert.match(text, /^bpk1_[A-Za-z0-9_-]{1792}$/);
    assert.deepEqual(parseCredential(` \t\r\n${text}\r\n\t `), credential);
    // Only space, tab, CR and LF, and only at either end: Node's trim() and Foundation's disagree beyond them.
    for (const around of ["\uFEFF", "\u0085", "\u00A0", "\u2028", "\v", "\f"]) {
      await refused(() => parseCredential(`${around}${text}`), "credential");
      await refused(() => parseCredential(`${text}${around}`), "credential");
    }
    await refused(() => parseCredential(`${text.slice(0, 100)} ${text.slice(100)}`), "credential");
    assert.match(credential.serverToken, /^bpa_[A-Za-z0-9_-]{43}$/);
    assert.match(serverTokenHash(credential.serverToken), /^[0-9a-f]{64}$/);
    assert.equal(serverTokenHash(credential.serverToken), createHash("sha256").update(credential.serverToken).digest("hex"));
  });

  test("a damaged credential is refused without being quoted", async () => {
    // The committed credential fixes the check value for this prefix.
    const text: string = fixture("keys.json").environments[0].credential.text;
    const fields = Buffer.from(text.slice(5), "base64url").subarray(0, 1340);
    const oldCheck = createHash("sha256").update("rmk1_").update(fields).digest().subarray(0, 4);
    const damaged = [
      // Both spellings of a credential whose check value was computed over a different prefix.
      `rmk1_${Buffer.concat([fields, oldCheck]).toString("base64url")}`,
      `bpk1_${Buffer.concat([fields, oldCheck]).toString("base64url")}`,
      text.slice(0, -1),
      `${text}A`,
      text.replace("bpk1_", "bpk2_"),
      text.replace("bpk1_", "bpa_"),
      `bpk1_${"!".repeat(1792)}`,
      // The 1340 bytes before the check value, alone.
      `bpk1_${Buffer.from(text.slice(5), "base64url").subarray(0, 1340).toString("base64url")}`,
      // The key id's first byte is no longer "e".
      `bpk1_A${text.slice(6)}`,
      "",
    ];
    for (const value of damaged) {
      await refused(() => parseCredential(value), "credential");
      try {
        parseCredential(value);
      } catch (err) {
        assert.ok(value.length < 20 || !(err as Error).message.includes(value.slice(5, 25)));
      }
    }
    await refused(() => formatCredential({ ...pairing().credential, serverToken: "bpp_abc" }), "credential");
  });

  test("the shared credential import verdicts match the core", () => {
    const keys = fixture("keys.json");
    for (const entry of keys.acceptedCredentials) assert.equal(formatCredential(parseCredential(entry.text)), entry.text, entry.case);
    for (const entry of keys.refusedCredentials) {
      assert.throws(() => parseCredential(entry.text), (err) => err instanceof CryptoError && err.refusal === "credential", entry.case);
    }
  });

  test("a credential with any one character changed, or two swapped, is refused by its check value", () => {
    const text: string = fixture("keys.json").environments[0].credential.text;
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const damaged = (changed: string) => assert.throws(() => parseCredential(changed),
      (err) => err instanceof CryptoError && err.refusal === "credential" && err.message.includes("damaged"));
    for (let at = 5; at < text.length; at++) {
      for (const character of alphabet) if (character !== text[at]) damaged(text.slice(0, at) + character + text.slice(at + 1));
      if (at + 1 < text.length && text[at] !== text[at + 1]) damaged(text.slice(0, at) + text[at + 1] + text[at] + text.slice(at + 2));
    }
  });

  test("a credential whose check value is right but whose key id is not a key id is refused", async () => {
    const fields = Buffer.from(formatCredential(pairing().credential).slice(5), "base64url").subarray(0, 1340);
    fields.write("xk_", 0, "ascii");
    const check = createHash("sha256").update("bpk1_").update(fields).digest().subarray(0, 4);
    await refused(() => parseCredential(`bpk1_${Buffer.concat([fields, check]).toString("base64url")}`), "credential");
  });

  test("a name tag vouches for one name under one key id", () => {
    const { root, keyId } = pairing();
    const tag = nameTag(root, keyId, "studio-mbp");
    assert.match(tag, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(nameTagMatches(root, keyId, "studio-mbp", tag));
    assert.ok(!nameTagMatches(root, keyId, "Studio-mbp", tag));
    assert.ok(!nameTagMatches(root, newKeyId(), "studio-mbp", tag));
    assert.ok(!nameTagMatches(newRoot(), keyId, "studio-mbp", tag));
    assert.ok(!nameTagMatches(root, keyId, "studio-mbp", ""));
    // The same 32 bytes in another spelling (the last character's spare bits set) is not the tag.
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const otherSpelling = tag.slice(0, -1) + alphabet[alphabet.indexOf(tag.at(-1)!) ^ 1];
    assert.deepEqual(Buffer.from(otherSpelling, "base64url"), Buffer.from(tag, "base64url"));
    assert.ok(!nameTagMatches(root, keyId, "studio-mbp", otherSpelling));
  });

  test("a name is tagged as its exact bytes: the decomposed spelling has its own tag", () => {
    const keys = fixture("keys.json");
    const root = bytes(keys.root);
    const [, environment] = keys.environments;
    const { keyId, name, nameTag: composed, decomposedName } = environment;
    assert.equal(decomposedName.name, name.normalize("NFD"));
    assert.notEqual(decomposedName.name, name);
    assert.ok(nameTagMatches(root, keyId, name, composed.text));
    assert.ok(nameTagMatches(root, keyId, decomposedName.name, decomposedName.nameTag.text));
    assert.ok(!nameTagMatches(root, keyId, decomposedName.name, composed.text));
    assert.ok(!nameTagMatches(root, keyId, name, decomposedName.nameTag.text));
  });

  test("a name over 65,535 bytes of UTF-8 has no tag and never verifies", async () => {
    const { root, keyId } = pairing();
    const longest = "é".repeat(32767) + "x"; // 65,535 bytes
    assert.ok(nameTagMatches(root, keyId, longest, nameTag(root, keyId, longest)));
    const tooLong = "é".repeat(32768); // 65,536 bytes
    await refused(() => nameTag(root, keyId, tooLong), "malformed");
    assert.equal(nameTagMatches(root, keyId, tooLong, nameTag(root, keyId, "studio-mbp")), false);
  });

  test("a credential commits to the full ML-DSA-87 public key", () => {
    const { root, credential } = pairing();
    const inbox = deriveInboxKeys(root);
    assert.equal(inbox.signingPublicKey.length, 2592);
    assert.deepEqual(createHash("sha256").update(inbox.signingPublicKey).digest(), credential.inboxSigningPublicKeyHash);
  });
});

describe("records", () => {
  test("a brief can be sealed with the same credential once the computer can supply random bytes again", async (t) => {
    const credential = parseCredential(fixture("keys.json").environments[0].credential.text);
    const briefId = newBriefId();
    t.mock.method(crypto, "getRandomValues", () => { throw new Error("random read failed"); }, { times: 1 });
    await assert.rejects(sealBrief(credential, briefId, CONTENT), {
      name: "CryptoError",
      refusal: "randomness",
      message: /try again/i,
    });
    const record = await sealBrief(credential, briefId, CONTENT);
    assert.deepEqual(readContent(openOwnBrief(credential, briefId, record)), CONTENT);
  });

  test("a brief makes the whole trip: posted, opened, answered, reported on", async () => {
    const { root, keyId, credential } = pairing();
    const briefId = newBriefId();
    const keys = briefKeys(parseCredential(formatCredential(credential)), briefId);

    const image = Buffer.from("not really a PNG");
    const imageRecord = sealImage(keys, image);
    assert.equal(imageRecord.length, image.length + IMAGE_RECORD_OVERHEAD);
    const briefRecord = await sealBrief(credential, briefId, CONTENT);

    // The phone.
    const opened = await openBrief(root, keyId, briefId, briefRecord);
    assert.deepEqual(opened.content, CONTENT);
    assert.deepEqual(opened.keys, keys);
    assert.deepEqual(openImage(opened.keys, imageRecord, recordHash(imageRecord).toString("hex")), image);
    const answerRecord = sealAnswer(opened, RESPONSE);

    // The environment, with nothing kept since it posted but the credential and the id.
    const content = readContent(openOwnBrief(credential, briefId, briefRecord));
    assert.deepEqual(content, CONTENT);
    assert.deepEqual(readResponse(openAnswer(keys, answerRecord, recordHash(briefRecord)), content), RESPONSE);
    const outcomeRecord = sealOutcome(keys, recordHash(answerRecord), { text: "Merged." });
    assert.equal(readOutcome(openOutcome(opened.keys, outcomeRecord, recordHash(answerRecord))), "Merged.");
  });

  test("a device reads an answer record it opens against the brief, as the environment does", async () => {
    const { root, keyId, credential } = pairing();
    const briefId = newBriefId();
    const opened = await openBrief(root, keyId, briefId, await sealBrief(credential, briefId, CONTENT));
    assert.deepEqual(deviceOpenAnswer(opened, sealAnswer(opened, RESPONSE)), RESPONSE);
    for (const response of [{}, [], { note: "", points: [] }, { note: 1, points: "no" }]) {
      await refused(() => deviceOpenAnswer(opened, sealAnswer(opened, response)), "plaintext");
    }
  });

  test("every open function holds its record to its type's cap first, before even its version byte or its arguments", async () => {
    const { root, keyId, credential } = pairing();
    const briefId = newBriefId();
    const keys = briefKeys(credential, briefId);
    // One byte over, and of a version no reader knows: the size is what refuses it.
    const over = (type: RecordType) => Buffer.alloc(RECORD_CAPS[type] + 1, 0x02);
    await refused(() => openOwnBrief(credential, briefId, over("brief")), "size");
    await refused(() => openBrief(root, keyId, briefId, over("brief")), "size");
    await refused(() => openImage(keys, over("image"), "0".repeat(64)), "size");
    await refused(() => openAnswer(keys, over("answer"), Buffer.alloc(32)), "size");
    await refused(() => openOutcome(keys, over("outcome"), Buffer.alloc(32)), "size");
    await refused(() => openCancellation(keys, over("cancellation")), "size");
    // Before the caller's own arguments too: ids that are none, a hash of the wrong length.
    await refused(() => openOwnBrief(credential, "not an id", over("brief")), "size");
    await refused(() => openBrief(root, "not a key id", "not an id", over("brief")), "size");
    await refused(() => openAnswer({ ...keys, briefId: "not an id" }, over("answer"), Buffer.alloc(0)), "size");
    await refused(() => openOutcome(keys, over("outcome"), Buffer.alloc(0)), "size");
    // openImage and checkBriefRecord reach the header check with no cap check of their own before it.
    await refused(() => openImage({ ...keys, briefId: "not an id" }, over("image"), "0".repeat(64)), "size");
    await refused(() => checkBriefRecord(Buffer.alloc(32), "not a key id", "not an id", over("brief")), "size");

    // A valid cancellation padded by a field nobody reads: at the cap it is read, one byte past it never.
    const padded = (length: number) => {
      const plaintext = `{"reason":null,"padding":"${"x".repeat(length - 81 - '{"reason":null,"padding":""}'.length)}"}`;
      return sealRecord("cancellation", keys, Buffer.from(plaintext));
    };
    assert.equal(readCancellation(openCancellation(keys, padded(RECORD_CAPS.cancellation))), null);
    await refused(() => readCancellation(openCancellation(keys, padded(RECORD_CAPS.cancellation + 1))), "size");
  });

  test("an outcome or a reason its reader would refuse is never sealed; sealRecord seals anything, for fixtures", async () => {
    const keys = briefKeys(pairing().credential, newBriefId());
    const hash = Buffer.alloc(32);
    for (const text of ["", " Merged.", "x".repeat(2001), "Half \ud83d", 5]) {
      await refused(() => sealOutcome(keys, hash, { text } as { text: string }), "plaintext");
    }
    for (const reason of ["", "Answered ", "x".repeat(301), "Half \ud83d", 5]) {
      await refused(() => sealCancellation(keys, { reason } as { reason: string }), "plaintext");
    }
    await refused(() => readOutcome(openOutcome(keys, sealRecord("outcome", keys, Buffer.from('{"text":""}'), hash), hash)), "plaintext");
  });

  test("a cancellation is a record with or without a reason", () => {
    const { credential } = pairing();
    const keys = briefKeys(credential, newBriefId());
    assert.equal(readCancellation(openCancellation(keys, sealCancellation(keys, { reason: "Answered in the session." }))), "Answered in the session.");
    assert.equal(readCancellation(openCancellation(keys, sealCancellation(keys, { reason: null }))), null);
  });

  test("sealing the same thing twice draws a fresh HPKE key and fresh nonces", async () => {
    const { credential } = pairing();
    const briefId = newBriefId();
    const [one, two] = [await sealBrief(credential, briefId, CONTENT), await sealBrief(credential, briefId, CONTENT)];
    assert.notDeepEqual(one.subarray(53, 1173), two.subarray(53, 1173), "HPKE's enc");
    assert.notDeepEqual(one.subarray(1221, 1233), two.subarray(1221, 1233), "the content's nonce");
    const keys = briefKeys(credential, briefId);
    assert.notDeepEqual(sealCancellation(keys, { reason: null }).subarray(53, 65), sealCancellation(keys, { reason: null }).subarray(53, 65), "a record's nonce");
  });

  test("sealBrief seals the content and credential as they were when it was called", async () => {
    const { root, keyId, credential } = pairing();
    const briefId = newBriefId();
    const draft = structuredClone(CONTENT);
    const held = { ...credential, secret: Buffer.from(credential.secret) };
    // The caller reuses its draft and clears its secret while the seal is pending.
    const sealing = sealBrief(held, briefId, draft);
    draft.title = "Next draft";
    held.secret.fill(0);
    const record = await sealing;
    assert.deepEqual((await openBrief(root, keyId, briefId, record)).content, CONTENT);
    assert.deepEqual(readContent(openOwnBrief(credential, briefId, record)), CONTENT);
  });

  test("openBrief works on its own copy of the record", async () => {
    const { root, keyId, credential } = pairing();
    const briefId = newBriefId();
    const first = await sealBrief(credential, briefId, CONTENT);
    const second = await sealBrief(credential, briefId, { ...CONTENT, title: "Ship it!" });
    assert.equal(first.length, second.length);
    // The caller reuses its buffer while the open is pending: what comes back is still the first record.
    const buffer = Buffer.from(first);
    const opening = openBrief(root, keyId, briefId, buffer);
    buffer.set(second);
    const opened = await opening;
    assert.deepEqual(opened.content, CONTENT);
    assert.deepEqual(opened.recordHash, recordHash(first));
  });

  test("every record is bound to its version, type, key id, brief id and the hash it names", async () => {
    const { root, keyId, credential } = pairing();
    const other = makeCredential(root, newKeyId(), newServerToken());
    const briefId = newBriefId();
    const otherBriefId = newBriefId();
    const keys = briefKeys(credential, briefId);
    const elsewhere: BriefKeys[] = [briefKeys(other, briefId), briefKeys(credential, otherBriefId)];

    const briefRecord = await sealBrief(credential, briefId, CONTENT);
    const opened = await openBrief(root, keyId, briefId, briefRecord);
    const briefHash = recordHash(briefRecord);
    const answerRecord = sealAnswer(opened, RESPONSE);
    const answerHash = recordHash(answerRecord);
    const imageRecord = sealImage(keys, Buffer.from("image"));
    const outcomeRecord = sealOutcome(keys, answerHash, { text: "Done." });
    const cancellationRecord = sealCancellation(keys, { reason: null });
    const wrongHash = recordHash(Buffer.from("some other record"));

    const withByte = (record: Buffer, at: number, value: number) => {
      const copy = Buffer.from(record);
      copy[at] = value;
      return copy;
    };

    // How each reader opens each kind of record, given the keys it asks with, the bytes and the hash it holds.
    const readers: Record<string, { record: Buffer; hash?: Buffer; open: (k: BriefKeys, record: Buffer, hash: Buffer) => unknown }> = {
      "brief, by a device": { record: briefRecord, open: (k, record) => openBrief(root, k.keyId, k.briefId, record) },
      "brief, by its environment": {
        record: briefRecord,
        open: (k, record) => openOwnBrief(k.keyId === keyId ? credential : other, k.briefId, record),
      },
      image: { record: imageRecord, open: (k, record) => openImage(k, record, recordHash(record).toString("hex")) },
      answer: { record: answerRecord, hash: briefHash, open: openAnswer },
      outcome: { record: outcomeRecord, hash: answerHash, open: openOutcome },
      cancellation: { record: cancellationRecord, open: (k, record) => openCancellation(k, record) },
    };

    for (const [name, { record, hash, open }] of Object.entries(readers)) {
      const held = hash ?? wrongHash;
      await assert.doesNotReject(async () => open(keys, record, held), name);
      await refused(() => open(keys, withByte(record, 0, 2), held), "version");
      // Every other type, so no two kinds of record can stand in for each other.
      for (const type of [1, 2, 3, 4, 5, 0].filter((byte) => byte !== record[1])) {
        await refused(() => open(keys, withByte(record, 1, type), held), "type");
      }
      // Asked for under another key id or brief id: the header no longer names what was asked for.
      await refused(() => open(elsewhere[0], record, held), "key-id");
      await refused(() => open(elsewhere[1], record, held), "brief-id");
      // The header rewritten to match what was asked for: now the keys are wrong.
      const moved = [Buffer.from(record), Buffer.from(record)];
      moved[0].write(other.keyId, 2, "ascii");
      moved[1].write(otherBriefId, 30, "ascii");
      await refused(() => open(elsewhere[0], moved[0], held), "authentication");
      await refused(() => open(elsewhere[1], moved[1], held), "authentication");
      await refused(() => open(keys, withByte(record, record.length - 1, record[record.length - 1] ^ 1), held), "authentication");
      await refused(() => open(keys, record.subarray(0, 52), held), "malformed");
      // The version byte is read first, whatever the length.
      await refused(() => open(keys, withByte(record, 0, 2).subarray(0, 10), held), "version");
      await refused(() => open(keys, Buffer.alloc(0), held), "malformed");
      if (hash) {
        await refused(() => open(keys, record, wrongHash), "hash");
        await refused(() => open(keys, withByte(record, 53, record[53] ^ 1), hash), "hash");
      }
    }

    await refused(() => openImage(keys, imageRecord, wrongHash.toString("hex")), "hash");
    // The listed hash is compared as text with the lowercase hex: no other spelling of the same bytes matches.
    const own = recordHash(imageRecord);
    for (const spelling of [
      own.toString("hex").toUpperCase(),
      own.toString("hex").replace(/[a-f]/, (c) => c.toUpperCase()),
      `0x${own.toString("hex")}`,
      ` ${own.toString("hex")}`,
      own.toString("base64"),
      own.toString("base64url"),
    ]) {
      await refused(() => openImage(keys, imageRecord, spelling), "hash");
    }
    // One environment can't pass a brief off as another's, even one it wrote for the same inbox.
    const forged = Buffer.from(await sealBrief(other, briefId, CONTENT));
    forged.write(keyId, 2, "ascii");
    await refused(() => openBrief(root, keyId, briefId, forged), "authentication");
    // Another inbox's root opens nothing.
    await refused(() => openBrief(newRoot(), keyId, briefId, briefRecord), "authentication");
  });

  test("the spec version the content is read by is the CLI's own", () => {
    assert.equal(CONTENT_SPEC, SPEC);
  });
});

describe("the committed vectors", () => {
  const keys = fixture("keys.json");
  const records = fixture("records.json");
  const root = bytes(keys.root);

  test("keys.json is what the code derives", () => {
    assert.deepEqual(keys, JSON.parse(JSON.stringify(keysFixture())));
  });

  test("every record in records.json opens to its plaintext, and its parts, tags and hashes are exact", async () => {
    const [environment] = keys.environments;
    const credential = parseCredential(environment.credential.text);
    assert.equal(credential.keyId, records.keyId);
    const { keyId, briefId } = records;
    const plaintext = (entry: { plaintext: string }) => JSON.parse(bytes(entry.plaintext).toString("utf8"));

    const opened = await openBrief(root, keyId, briefId, bytes(records.brief.record));
    assert.deepEqual(opened.content, plaintext(records.brief));
    assert.deepEqual(readContent(openOwnBrief(credential, briefId, bytes(records.brief.record))), plaintext(records.brief));
    assert.equal(opened.keys.briefKey.toString("hex"), records.brief.briefKey);
    assert.equal(opened.recordHash.toString("hex"), records.brief.sha256);
    assert.equal(createHmac("sha256", bytes(records.brief.senderKey)).update(bytes(records.brief.senderTagInput)).digest("hex"), records.brief.parts.senderTag);
    assert.equal(records.brief.senderTagInput + records.brief.parts.senderTag, records.brief.record);
    assert.equal(records.brief.hpkeInfo, records.brief.parts.header);

    const [image] = (opened.content as { points: { images: { sha256: string; bytes: number }[] }[] }).points[0].images;
    assert.equal(image.sha256, records.image.sha256);
    assert.equal(openImage(opened.keys, bytes(records.image.record), image.sha256).toString("hex"), records.image.plaintext);
    assert.equal(bytes(records.image.plaintext).length, image.bytes);

    assert.equal(records.answer.parts.namedHash, records.brief.sha256);
    assert.deepEqual(readResponse(openAnswer(opened.keys, bytes(records.answer.record), opened.recordHash), opened.content), plaintext(records.answer));
    assert.equal(records.outcome.parts.namedHash, records.answer.sha256);
    assert.equal(readOutcome(openOutcome(opened.keys, bytes(records.outcome.record), bytes(records.answer.sha256))), plaintext(records.outcome).text);
    assert.equal(readCancellation(openCancellation(opened.keys, bytes(records.cancellation.record))), plaintext(records.cancellation).reason);
    assert.equal(readCancellation(openCancellation(opened.keys, bytes(records.cancellationWithoutReason.record))), null);
    // The answer has every shape a point's answer takes, and the phone opens it as well as the CLI.
    assert.deepEqual(
      plaintext(records.answer).points.map((point: object) => Object.keys(point).sort().join(",")),
      ["id,note,option", "id,note,option", "id,note,options"],
    );
    assert.equal(plaintext(records.answer).points[1].option, null);
    assert.deepEqual(deviceOpenAnswer(opened, bytes(records.answer.record)), plaintext(records.answer));

    // A brief key that is not the derived one: the device opens all three with the key it unseals, the environment none.
    const deviceOnly = records.deviceOnly;
    const unsealed = await openBrief(root, keyId, briefId, bytes(deviceOnly.brief.record));
    assert.equal(unsealed.keys.briefKey.toString("hex"), deviceOnly.brief.briefKey);
    assert.notEqual(deviceOnly.brief.briefKey, records.brief.briefKey);
    assert.deepEqual(unsealed.content, plaintext(deviceOnly.brief));
    const [deviceOnlyImage] = (unsealed.content as { points: { images: { sha256: string }[] }[] }).points[0].images;
    assert.equal(openImage(unsealed.keys, bytes(deviceOnly.image.record), deviceOnlyImage.sha256).toString("hex"), deviceOnly.image.plaintext);
    assert.deepEqual(deviceOpenAnswer(unsealed, bytes(deviceOnly.answer.record)), plaintext(deviceOnly.answer));
    await refused(() => openOwnBrief(credential, briefId, bytes(deviceOnly.brief.record)), "authentication");
    await refused(() => openAnswer(briefKeys(credential, briefId), bytes(deviceOnly.answer.record), unsealed.recordHash), "authentication");

    for (const [name, entry] of [
      ...["brief", "image", "answer", "outcome", "cancellation", "cancellationWithoutReason"].map((name) => [name, records[name]]),
      ...["brief", "image", "answer"].map((name) => [`deviceOnly.${name}`, deviceOnly[name]]),
    ]) {
      assert.equal(Object.values(entry.parts).join(""), entry.record, name);
      assert.equal(createHash("sha256").update(bytes(entry.record)).digest("hex"), entry.sha256, name);
      // AES-GCM is fixed by key, nonce and additional data, so the ciphertext and tag must come out the same.
      const cipher = createCipheriv("aes-256-gcm", bytes(entry.key), bytes(entry.parts.nonce));
      cipher.setAAD(bytes(entry.additionalData));
      const sealed = Buffer.concat([cipher.update(bytes(entry.plaintext)), cipher.final(), cipher.getAuthTag()]);
      assert.equal(sealed.toString("hex"), entry.parts.ciphertext + entry.parts.gcmTag, name);
    }
  });

  test("every record in tampered.json is refused by whoever would read it", async () => {
    const { cases } = fixture("tampered.json") as { cases: TamperedCase[] };
    assert.ok(cases.length > 50);
    for (const type of ["brief", "image", "answer", "outcome", "cancellation"]) {
      for (const change of [
        "version-changed",
        "type-changed",
        "key-id-changed",
        "brief-id-changed",
        "sealed-as-version-2",
        "of-another-brief",
        "of-another-environment",
        "header-names-another-key-id",
        "header-names-another-brief-id",
      ]) {
        assert.ok(cases.some((c) => c.name === `${type}-${change}`), `${type}-${change} is missing`);
      }
      assert.ok(cases.some((c) => c.name.startsWith(`${type}-sealed-with-type-`)), `${type}-sealed-with-type- is missing`);
    }
    assert.ok(cases.filter((c) => c.type === "answer").every((c) => c.readBy.includes("device") && c.readBy.includes("environment")));
    // The tampered answers are written for records.json's brief.
    const answered = readContent(bytes(records.brief.plaintext));
    for (const test of cases) {
      assert.ok(test.readBy.length > 0 && test.why, test.name);
      for (const reader of test.readBy) {
        const verdict = await refusal(test, reader, answered);
        assert.notEqual(verdict, "accepted", `${test.name} was accepted by the ${reader}`);
        if (test.refusal) assert.equal(verdict, test.refusal, test.name);
      }
      if (test.step) {
        const record = bytes(test.record);
        const secret = bytes(keys.environments[0].secret.value);
        const checkHeaderAndSender = () => checkBriefRecord(secret, test.keyId, test.briefId, record);
        if (test.step === 4) {
          const checked = checkHeaderAndSender();
          assert.throws(() => xwing().open(bytes(keys.inbox.encryption.privateKey), checked.header, checked.sealedBriefKey), test.name);
        } else {
          await refused(checkHeaderAndSender, test.refusal!);
        }
      }
    }
  });

  // Readers written from primitives, each skipping one check the spec requires. The vectors must
  // catch every one of them: each is accepted by exactly the cases built for the check it skips.
  test("each reader that skips a header check accepts some case in tampered.json", async () => {
    const { cases } = fixture("tampered.json") as { cases: TamperedCase[] };
    const accepted = async (skip: Skip) => {
      const names: string[] = [];
      for (const test of cases) for (const reader of test.readBy) if (await lenientOpen(root, test, reader, skip)) names.push(`${test.name} ${reader}`);
      return names.sort();
    };
    const casesFor = (pattern: RegExp, only?: "device" | "environment") =>
      cases.flatMap((c) => (pattern.test(c.name) ? c.readBy.filter((r) => !only || r === only).map((r) => `${c.name} ${r}`) : [])).sort();

    // The reader that skips nothing opens every valid record and refuses every case.
    const valid = (type: RecordType, entry: { record: string }, extra: Partial<TamperedCase> = {}): TamperedCase => ({
      name: type, type, readBy: [], keyId: records.keyId, briefId: records.briefId, record: entry.record, why: "", ...extra,
    });
    for (const [test, readers] of [
      [valid("brief", records.brief), ["device", "environment"]],
      [valid("image", records.image, { sha256: records.image.sha256 }), ["device"]],
      [valid("answer", records.answer, { namedHash: records.brief.sha256 }), ["device", "environment"]],
      [valid("outcome", records.outcome, { namedHash: records.answer.sha256 }), ["device", "environment"]],
      [valid("cancellation", records.cancellation), ["device", "environment"]],
      [valid("brief", records.deviceOnly.brief), ["device"]],
    ] as [TamperedCase, ("device" | "environment")[]][]) {
      for (const reader of readers) assert.ok(await lenientOpen(root, test, reader, "nothing"), `${test.type} by the ${reader}`);
    }
    assert.deepEqual(await accepted("nothing"), []);

    assert.deepEqual(await accepted("version"), casesFor(/-sealed-as-version-2$/));
    assert.deepEqual(await accepted("type"), casesFor(/-sealed-with-type-\d$/));
    // Each id comparison is caught on its own, by either reader.
    assert.deepEqual(await accepted("key id comparison"), casesFor(/-header-names-another-key-id$/));
    assert.deepEqual(
      await accepted("brief id comparison"),
      [...casesFor(/-header-names-another-brief-id$/), ...casesFor(/^brief-of-another-brief$/, "device")].sort(),
    );
    assert.ok(casesFor(/-header-names-another-key-id$/, "environment").length === 4);
    assert.ok(casesFor(/-header-names-another-brief-id$/, "environment").length === 4);
    assert.deepEqual(
      await accepted("ids from the record"),
      [
        ...casesFor(/-of-another-brief$/),
        ...casesFor(/-of-another-environment$/, "device"),
        ...casesFor(/-header-names-another-key-id$/, "environment"),
        ...casesFor(/^brief-header-names-another-brief-id$/, "device"),
      ].sort(),
    );
    assert.deepEqual(await accepted("hash as bytes"), casesFor(/^image-listed-in-uppercase$/));
    assert.deepEqual(await accepted("lenient UTF-8"), casesFor(/^brief-content-invalid-utf8-in-a-string$/));
    assert.deepEqual(await accepted("encoding detected"), casesFor(/^cancellation-encoded-as-utf-16$/));
  });

  test("each alternate brief lists its own image, so the two are a usable pair", async () => {
    const { cases } = fixture("tampered.json") as { cases: TamperedCase[] };
    const named = (name: string) => cases.find((c) => c.name === name)!;
    for (const alternate of ["of-another-brief", "of-another-environment"]) {
      const brief = bytes(named(`brief-${alternate}`).record);
      const image = bytes(named(`image-${alternate}`).record);
      const [keyId, briefId] = [brief.toString("latin1", 2, 30), brief.toString("latin1", 30, 53)];
      assert.deepEqual([image.toString("latin1", 2, 30), image.toString("latin1", 30, 53)], [keyId, briefId], alternate);
      const opened = await openBrief(root, keyId, briefId, brief);
      const [listed] = (opened.content as { points: { images: { sha256: string }[] }[] }).points[0].images;
      assert.equal(listed.sha256, recordHash(image).toString("hex"), alternate);
      assert.equal(openImage(opened.keys, image, listed.sha256).toString("hex"), records.image.plaintext, alternate);
    }
  });
});

// Each generation draws fresh encapsulation randomness. Keep all other fields in the comparison,
// including the complete known-answer seals and the fixed malformed tag.
function fixedQRFields(vector: Awaited<ReturnType<typeof pairingFixture | typeof linkingFixture>>) {
  function fixedSealFields({ enc, ct, sealedCredential, sealedRoot, codeTag, checkCode, linkProof, ...fixed }: Record<string, unknown>) {
    return fixed;
  }
  return {
    ...vector,
    seals: vector.seals.map(fixedSealFields),
    refusedSeals: vector.refusedSeals.map(entry => {
      if (entry.case === "with-additional-data" || entry.case === "non-contributory-encapsulation") return entry;
      const fixed = fixedSealFields(entry);
      if (entry.case === "tag-wrong-shape") fixed.codeTag = entry.codeTag;
      return fixed;
    }),
    ...("scanFirst" in vector && {
      scanFirst: fixedSealFields(vector.scanFirst),
      refusedProofs: vector.refusedProofs.map(({ proof, ...fixed }) => fixed),
    }),
  };
}

for (const [file, generate, field, encOffset] of [
  ["pairing.json", pairingFixture, "sealedCredential", 100],
  ["linking.json", linkingFixture, "sealedRoot", 50],
] as const) {
  const saved = fixture(file);

  test(`${file} matches its generator in every field independent of fresh seals`, async () => {
    assert.deepEqual(fixedQRFields(saved), fixedQRFields(await generate()));
  });

  test(`${file} changes one bit in enc or the AEAD ciphertext and authenticates each changed seal`, () => {
    const payload = bytes(saved.links[0].payload);
    for (const [name, offset] of [["one-bit-changed-in-enc", encOffset], ["one-bit-changed-in-ciphertext", 1120]] as const) {
      const entry = saved.refusedSeals.find((entry: { case: string }) => entry.case === name);
      assert.ok(entry, name);
      const expected = Buffer.from(saved.seals[0][field], "base64url");
      expected[offset] ^= 1;
      assert.equal(entry[field], expected.toString("base64url"), name);
      assert.equal(entry.codeTag, pairingCodeTag(payload, expected).toString("hex"), name);
      assert.equal(entry.refusal, "authentication", name);
    }
  });
}

// The vectors for pairing by QR code, against the CLI's own functions: it builds links and opens seals.
// Reading a scanned link (the `refusedLinks` verdicts malformed, version, purpose, server and key) is the
// app's alone, since the CLI never reads a link; of those cases the CLI meets only names it would propose,
// and refuses each one the app would before it draws.
describe("the committed pairing vectors", () => {
  const pairing = fixture("pairing.json");

  test("the acceptance-rule fixture uses the same HPKE schedule as an ordinary seal that opens", () => {
    const kem = fixture("xwing-kem.json");
    const info = bytes(kem.info);
    const message = bytes(kem.plaintext);
    assert.deepEqual(xwing().open(bytes(kem.draft[0].seed), info, knownAnswerSeal(info, message, false)), Uint8Array.from(message));
    assert.deepEqual(knownAnswerSeal(info, message, true), bytes(kem.lowOrder[0].sealed));
  });

  test("each link's payload, text, pairing id and seal info are what the CLI makes of its key, server and name", () => {
    for (const link of pairing.links) {
      const publicKey = bytes(link.oneTimeKey.publicKey);
      assert.equal(Buffer.from(xwing().xwing_public_key(bytes(link.oneTimeKey.privateKey))).toString("hex"), link.oneTimeKey.publicKey, link.case);
      const payload = pairingPayload(pairingKeyHash(publicKey), bytes(link.codeSecret), link.server, link.name);
      assert.equal(payload.toString("hex"), link.payload, link.case);
      assert.equal(pairingLink(payload), link.text, link.case);
      assert.equal(pairingId(publicKey), link.pairingId.text, link.case);
      assert.equal(createHash("sha256").update(bytes(link.pairingId.input)).digest("hex"), link.pairingId.text.slice(3), link.case);
      assert.equal(pairingSealInfo(payload).toString("hex"), link.sealInfo, link.case);
      assert.ok(link.text.length <= pairing.maxLinkLength, link.case);
      // The app's trimming and lowercasing, which JavaScript's agrees with on these names.
      assert.equal(link.registeredName, link.name.trim().toLowerCase(), link.case);
    }
    // A name the CLI proposes is already what the app registers: trimmed and lowercased.
    for (const link of pairing.links) assert.equal(proposedName(link.name), link.registeredName, link.case);
  });

  test("a new one-time key pair is 32 random bytes and its X-Wing public key", () => {
    const one = newPairingKey();
    const two = newPairingKey();
    assert.equal(one.privateKey.length, 32);
    assert.notDeepEqual(one.privateKey, two.privateKey);
    assert.deepEqual(one.publicKey, Buffer.from(xwing().xwing_public_key(one.privateKey)));
  });

  test("every name a refused link holds is one the CLI refuses to propose, unless trimming takes away what is wrong with it", () => {
    for (const entry of pairing.refusedLinks.filter((e: { refusal: string }) => e.refusal === "name")) {
      const payload = Buffer.from(entry.text.slice("briefingprotocol://pair/".length), "base64url");
      const nameBytes = payload.subarray(54 + payload.readUInt16BE(50));
      let name: string;
      try {
        name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(nameBytes);
      } catch {
        continue; // Not UTF-8: no string, so not something the CLI could be given.
      }
      // Trimmed before it is checked (JavaScript's trim() takes U+FEFF too), so the CLI writes the name
      // without what the app refuses, and the app accepts what it writes.
      if (entry.case === "name-ending-in-a-line-feed" || entry.case === "name-starting-with-a-byte-order-mark") {
        assert.equal(proposedName(name), "studio-mbp", entry.case);
        continue;
      }
      assert.throws(() => proposedName(name), CliError, entry.case);
    }
  });

  test("a name is lowercased one scalar at a time, as the app lowercases it, and only such a name is a saved one", () => {
    // toLowerCase() of the whole name gives "ος", by the final-sigma rule; the app gives "οσ".
    assert.equal(proposedName("ΟΣ"), "οσ");
    assert.equal(proposedName("  Studio-ΟΣ  "), "studio-οσ");
    assert.ok(isSavedName("οσ"));
    assert.equal(isSavedName("ος"), true, "a final sigma typed as one is lowercase already");
    assert.equal(isSavedName("ΟΣ"), false);
  });

  test("the CLI opens each seal to the first environment's credential", async () => {
    const [environment] = fixture("keys.json").environments;
    for (const seal of pairing.seals) {
      const link = pairing.links.find((l: { case: string }) => l.case === seal.link);
      assert.equal(seal.sealedCredential.length, 3307);
      assert.equal(Buffer.from(seal.sealedCredential, "base64url").toString("hex"), seal.enc + seal.ct);
      const opened = await openSealedCredential(seal.sealedCredential, seal.codeTag, bytes(link.oneTimeKey.privateKey), bytes(link.payload));
      assert.equal(formatCredential(opened), seal.credential, seal.link);
      assert.equal(seal.credential, environment.credential.text);

    }
  });

  test("the CLI refuses every refused seal at the step named", async () => {
    const link = pairing.links[0];
    for (const entry of pairing.refusedSeals) {
      assert.equal(entry.link, link.case);
      await assert.rejects(
        openSealedCredential(entry.sealedCredential, entry.codeTag, bytes(link.oneTimeKey.privateKey), bytes(link.payload)),
        (err: unknown) => err instanceof CryptoError && err.refusal === entry.refusal && !err.message.includes(entry.sealedCredential.slice(0, 20)),
        entry.case,
      );
    }
  });

  test("a credential the device seals to a new code opens with that code's private key and payload alone", async () => {
    const key = newPairingKey();
    const payload = pairingPayload(pairingKeyHash(key.publicKey), Buffer.alloc(16), "http://localhost:8080", "studio-mbp");
    const credential = makeCredential(newRoot(), newKeyId(), newServerToken());
    const { sealedCredential: sealed, codeTag } = sealCredentialForPairing(key.publicKey, payload, credential);
    assert.match(sealed, /^[A-Za-z0-9_-]{3306}[AEIMQUYcgkosw048]$/);
    assert.equal(formatCredential(await openSealedCredential(sealed, codeTag, key.privateKey, payload)), formatCredential(credential));
    const other = pairingPayload(pairingKeyHash(key.publicKey), Buffer.alloc(16), "http://localhost:8080", "studio-mbq");
    await assert.rejects(openSealedCredential(sealed, pairingCodeTag(other, Buffer.from(sealed, "base64url")).toString("hex"), key.privateKey, other), (err: unknown) => err instanceof CryptoError && err.refusal === "authentication");
  });
});

// The vectors for linking a device. Nothing in the CLI links one, so these check that the file is what its
// script writes and that its values follow from the spec's text, recomputed here with the CLI's own
// derivation and node:crypto rather than the script's.
describe("the committed linking vectors", () => {
  const linking = fixture("linking.json");
  const root = bytes(fixture("keys.json").root);

  test("the device names key derives from keys.json's root, and each seal's link check and link proof keys from its link secret", () => {
    assert.equal(linking.root, fixture("keys.json").root);
    assert.equal(deriveKey(root, "briefingprotocol/v1/inbox/device-names").toString("hex"), linking.keys.deviceNamesKey.value);
    for (const seal of linking.seals) {
      const linkSecret = bytes(seal.linkSecret);
      assert.equal(deriveKey(linkSecret, "briefingprotocol/v1/link/check").toString("hex"), seal.linkCheckKey, seal.link);
      assert.equal(deriveKey(linkSecret, "briefingprotocol/v1/link/proof").toString("hex"), seal.linkProofKey, seal.link);
      assert.notEqual(deriveKey(root, "briefingprotocol/v1/link/check").toString("hex"), seal.linkCheckKey, seal.link);
    }
  });

  test("each link's payload, text, pairing id and seal info follow from its key, server and token", () => {
    for (const link of linking.links) {
      assert.equal(Buffer.from(xwing().xwing_public_key(bytes(link.oneTimeKey.privateKey))).toString("hex"), link.oneTimeKey.publicKey, link.case);
      assert.equal(createHash("sha256").update(link.token.text, "ascii").digest("hex"), link.token.hash, link.case);
      const server = Buffer.from(link.server, "ascii");
      const payload = Buffer.concat([Buffer.from([1, 2]), pairingKeyHash(bytes(link.oneTimeKey.publicKey)), bytes(link.codeSecret), Buffer.from([0, server.length]), server, bytes(link.token.hash)]);
      assert.equal(payload.toString("hex"), link.payload, link.case);
      assert.equal(`briefingprotocol://pair/${payload.toString("base64url")}`, link.text, link.case);
      assert.equal(pairingId(bytes(link.oneTimeKey.publicKey)), link.pairingId.text, link.case);
      assert.equal(pairingSealInfo(payload).toString("hex"), link.sealInfo, link.case);
      assert.ok(link.text.length <= linking.maxDeviceLinkLength, link.case);
    }
  });

  test("each scanner refuses the other's code at its purpose step", async () => {
    for (const link of linking.links) assert.deepEqual(await readLink(link.text, link.server), { refusal: "purpose" }, link.case);
    for (const link of fixture("pairing.json").links) assert.deepEqual(await readDeviceLink(link.text, link.server), { refusal: "purpose" }, link.case);
  });

  test("each seal opens to the root and its link secret, and has the check code and proof the spec defines", async () => {
    for (const seal of linking.seals) {
      const link = linking.links.find((l: { case: string }) => l.case === seal.link);
      const sealed = Buffer.from(seal.sealedRoot, "base64url");
      assert.equal(sealed.toString("hex"), seal.enc + seal.ct);
      assert.equal(sealed.length, 1200);
      assert.match(seal.sealedRoot, /^[A-Za-z0-9_-]{1600}$/);
      assert.equal(pairingCodeTag(bytes(link.payload), sealed).toString("hex"), seal.codeTag, seal.link);
      const opened = Buffer.from(xwing().open(bytes(link.oneTimeKey.privateKey), bytes(seal.info), sealed));
      assert.equal(opened.toString("hex"), seal.plaintext, seal.link);
      assert.equal(opened.length, 64);
      assert.equal(opened.subarray(0, 32).toString("hex"), linking.root, seal.link);
      assert.equal(opened.subarray(32).toString("hex"), seal.linkSecret, seal.link);
      const linkSecret = opened.subarray(32);
      const mac = createHmac("sha256", deriveKey(linkSecret, "briefingprotocol/v1/link/check")).update(Buffer.concat([bytes(link.payload), sealed])).digest();
      const digits = String(mac.readUInt32BE(0) % 1_000_000).padStart(6, "0");
      assert.equal(seal.checkCode.text, digits, seal.link);
      assert.equal(seal.checkCode.display, `${digits.slice(0, 3)} ${digits.slice(3)}`, seal.link);
      const proof = createHmac("sha256", deriveKey(linkSecret, "briefingprotocol/v1/link/proof")).update(Buffer.concat([bytes(link.payload), sealed])).digest();
      assert.equal(seal.linkProof.proof, proof.toString("hex"), seal.link);
      assert.equal(seal.linkProof.hash, createHash("sha256").update(proof).digest("hex"), seal.link);
    }
    assert.ok(linking.seals.some((seal: { checkCode: { text: string } }) => seal.checkCode.text.startsWith("0")));
    assert.notEqual(linking.scanFirst.checkCode.text, linking.seals[0].checkCode.text);
    assert.notEqual(linking.scanFirst.linkProof.hash, linking.seals[0].linkProof.hash);
  });

  test("the cases that pin the reader's order bite: each is refused at its step, and a reader cutting that corner reads further", async () => {
    const byCase = new Map(linking.refusedLinks.map((entry: { case: string }) => [entry.case, entry]));
    const at = (name: string) => byCase.get(name) as { text: string; appServer: string; refusal: string };
    // A reader taking the server's length from byte 35 alone reads 24 and finds a valid link.
    const highByte = Buffer.from(at("server-length-with-a-high-byte").text.slice("briefingprotocol://pair/".length), "base64url");
    assert.deepEqual([highByte[50], highByte[51]], [0x01, 0x18]);
    assert.equal(highByte.length, 84 + highByte[51]);
    assert.equal(highByte.subarray(52, 52 + highByte[51]).toString("ascii"), at("server-length-with-a-high-byte").appServer);
    // A reader applying version 1's longest link before the version calls this one malformed.
    assert.equal(at("later-version-of-exactly-2048-characters").text.length, linking.maxAnyLinkLength);
    assert.ok(at("later-version-of-exactly-2048-characters").text.length > linking.maxDeviceLinkLength);
    // Both bytes are wrong: only the version is read first.
    const both = Buffer.from(at("version-2-and-purpose-1").text.slice("briefingprotocol://pair/".length), "base64url");
    assert.deepEqual([both[0], both[1]], [0x02, 0x01]);
    // A lone unknown version: a reader that wants a second byte before judging the version calls it malformed. Both scanners judge it a version.
    const lone = Buffer.from(at("only-a-version-byte-of-2").text.slice("briefingprotocol://pair/".length), "base64url");
    assert.deepEqual([...lone], [0x02]);
    assert.deepEqual(await readLink(at("only-a-version-byte-of-2").text, at("only-a-version-byte-of-2").appServer), { refusal: "version" });
    for (const name of ["server-length-with-a-high-byte", "later-version-of-exactly-2048-characters", "version-2-and-purpose-1", "only-a-version-byte-of-2"]) {
      assert.deepEqual(await readDeviceLink(at(name).text, at(name).appServer), { refusal: at(name).refusal }, name);
    }
  });

  test("a device registers only with a canonical phone token and the proof whose hash is the entry's", () => {
    // The server's case 5, from the spec's text.
    const tokenAccepted = (token: string, tokenHash: string) =>
      /^bpp_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(token) && createHash("sha256").update(token, "ascii").digest("hex") === tokenHash;
    const proofAccepted = (proof: string, proofHash: string) =>
      /^[0-9a-f]{64}$/.test(proof) && createHash("sha256").update(Buffer.from(proof, "hex")).digest("hex") === proofHash;
    for (const link of linking.links) assert.ok(tokenAccepted(link.token.text, link.token.hash), link.case);
    for (const entry of linking.refusedTokens) {
      assert.equal(createHash("sha256").update(entry.text, "ascii").digest("hex"), entry.hash, entry.case);
      // Presented with the right proof, so only the token check refuses it.
      assert.ok(proofAccepted(linking.seals[entry.seal].linkProof.proof, linking.seals[entry.seal].linkProof.hash), entry.case);
      assert.ok(!tokenAccepted(entry.text, entry.entryTokenHash), entry.case);
    }
    // One is refused for its hash alone: a server that checks the spelling and not the hash accepts it.
    const another = linking.refusedTokens.find((entry: { case: string }) => entry.case === "another-links-token");
    assert.match(another.text, /^bpp_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);
    assert.notEqual(another.hash, another.entryTokenHash);
    for (const seal of linking.seals) assert.ok(proofAccepted(seal.linkProof.proof, seal.linkProof.hash), seal.link);
    for (const entry of linking.refusedProofs) assert.ok(!proofAccepted(entry.proof, linking.seals[entry.seal].linkProof.hash), entry.case);
  });

  test("every refused link and seal is refused at the step named", async () => {
    for (const entry of linking.refusedLinks) assert.deepEqual(await readDeviceLink(entry.text, entry.appServer), { refusal: entry.refusal }, entry.case);
    const [link] = linking.links;
    for (const entry of linking.refusedSeals) {
      assert.equal(entry.link, link.case);
      assert.deepEqual(await openSealedRoot(entry.sealedRoot, entry.codeTag, bytes(link.oneTimeKey.privateKey), bytes(link.payload)), { refusal: entry.refusal }, entry.case);
    }
  });

  test("a device name's tag is HMAC under the device names key over the length-prefixed name", () => {
    const key = deriveKey(root, "briefingprotocol/v1/inbox/device-names");
    for (const entry of [...linking.deviceNames, ...linking.refusedDeviceNames]) {
      const name = Buffer.from(entry.name, "utf8");
      const input = Buffer.concat([Buffer.from([name.length >> 8, name.length & 0xff]), name]);
      assert.equal(input.toString("hex"), entry.hmacInput, entry.why);
      assert.equal(createHmac("sha256", key).update(input).digest("base64url"), entry.nameTag, entry.why);
    }
    for (const entry of linking.deviceNames) assert.equal(entry.shown, entry.name);
    for (const entry of [...linking.refusedDeviceNames, ...linking.unverifiedDeviceNames]) assert.equal(entry.shown, linking.unnamedDevice, entry.why);
    // The showing app's rules, on the name as given, trimming nothing.
    const keepsRules = (name: string) =>
      [...name].length >= 1 && [...name].length <= 40 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) && !/^\p{Zs}|\p{Zs}$/u.test(name);
    for (const entry of linking.deviceNames) assert.ok(keepsRules(entry.name), entry.why);
    for (const entry of linking.refusedDeviceNames) assert.ok(!keepsRules(entry.name), entry.why);
  });
});

// The cases for what a reader checks of a decrypted plaintext, which the CLI's and the app's readers are tested
// against, and the image files the app checks: these check only that the files are what their scripts write.
describe("the committed validation cases", () => {
  test("validation/cases.json is what its script writes", () => {
    const cases = JSON.parse(readFileSync(new URL("../../vectors/validation/cases.json", import.meta.url), "utf8"));
    assert.deepEqual(cases, JSON.parse(JSON.stringify(validationCases())));
  });

  test("validation/images/ is what make.mjs writes, byte for byte", () => {
    const committed = fileURLToPath(new URL("../../vectors/validation/images/", import.meta.url));
    const written = mkdtempSync(join(tmpdir(), "validation-images-"));
    try {
      // It needs nothing of the runner's environment, which may hold a real BRIEFING_TOKEN.
      execFileSync(process.execPath, [join(committed, "make.mjs"), written], { env: {} });
      const names = readdirSync(written).sort();
      // .DS_Store, which Finder leaves and git ignores.
      assert.deepEqual(readdirSync(committed).filter((name) => name !== "make.mjs" && name !== ".DS_Store").sort(), names);
      for (const name of names) assert.ok(readFileSync(join(written, name)).equals(readFileSync(join(committed, name))), `${name} differs`);
    } finally {
      rmSync(written, { recursive: true });
    }
  });
});

describe("the bundle", () => {
  test("the packed CLI carries the pinned wasm, draft public keys derive with it, and every notice ships with it", async () => {
    const cli = fileURLToPath(new URL("../", import.meta.url));
    const out = mkdtempSync(join(tmpdir(), "brief-package-"));
    try {
      const packed = execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", out], {
        cwd: cli, encoding: "utf8", env: { PATH: process.env.PATH, npm_config_cache: join(out, "cache") },
      });
      // npm 11 prints an array of packages, npm 12 an object keyed by package name.
      const report = JSON.parse(packed);
      const entry = Array.isArray(report) ? report[0] : Object.values(report)[0];
      const tarball = join(out, entry.filename);
      const bundle = execFileSync("tar", ["-xOzf", tarball, "package/dist/brief.mjs"], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, env: {} });
      const encoded = bundle.match(/"(AGFzbQ[A-Za-z0-9+/=]+)"/)?.[1];
      assert.ok(encoded, "the CLI contains the standalone wasm binary");
      const binary = Buffer.from(encoded, "base64");
      const sums = readFileSync(new URL("../../rust/dist/SHA256SUMS", import.meta.url), "utf8");
      assert.ok(sums.split("\n").includes(`${createHash("sha256").update(binary).digest("hex")}  briefingprotocol_bg.wasm`));
      const notices = readFileSync(new URL("../../rust/THIRD-PARTY-NOTICES.txt", import.meta.url), "utf8");
      assert.ok(bundle.includes(notices.trimEnd().split("\n").map(line => "// " + line).join("\n")));

      // A fresh instance starts from the packed bytes and the four shipping functions.
      const loader = await import(new URL("../../rust/dist/briefingprotocol.mjs?packed", import.meta.url).href);
      loader.initSync({ module: binary });
      for (const vector of fixture("xwing-kem.json").draft) {
        assert.deepEqual(Buffer.from(loader.xwing_public_key(bytes(vector.seed))), bytes(vector.pk));
      }
    } finally {
      rmSync(out, { recursive: true });
    }
  });

  test("brief.mjs carries no code that handles a root", () => {
    const bundle = readFileSync(new URL("../dist/brief.mjs", import.meta.url), "utf8");
    // esbuild marks where each source file starts; without the marks this test could not see anything.
    assert.match(bundle, /^\/\/ src\/main\.ts$/m, "dist/brief.mjs no longer marks its source files");
    assert.doesNotMatch(bundle, /^\/\/ src\/crypto-device\.ts$/m);
  });
});

type Skip =
  | "nothing"
  | "version"
  | "type"
  | "key id comparison"
  | "brief id comparison"
  | "ids from the record"
  | "hash as bytes"
  | "lenient UTF-8"
  | "encoding detected";
const TYPE_BYTES: Record<RecordType, number> = { brief: 1, image: 2, answer: 3, outcome: 4, cancellation: 5 };

/** Opens a case as a reader written from the spec would, but skipping one check. True when it accepts. */
async function lenientOpen(root: Buffer, test: TamperedCase, reader: "device" | "environment", skip: Skip): Promise<boolean> {
  const record = bytes(test.record);
  try {
    if (record.length === 0 || (skip !== "version" && record[0] !== 1) || record.length < 53) return false;
    if (skip !== "type" && record[1] !== TYPE_BYTES[test.type]) return false;
    const inRecord = { keyId: record.toString("latin1", 2, 30), briefId: record.toString("latin1", 30, 53) };
    const fromRecord = skip === "ids from the record";
    if (!fromRecord && skip !== "key id comparison" && inRecord.keyId !== test.keyId) return false;
    if (!fromRecord && skip !== "brief id comparison" && inRecord.briefId !== test.briefId) return false;
    // An environment holds only its own secret; a device derives any environment's from the root.
    const keyId = skip === "ids from the record" && reader === "device" ? inRecord.keyId : test.keyId;
    const briefId = skip === "ids from the record" ? inRecord.briefId : test.briefId;
    const secret = deriveKey(root, LABELS.environmentSecret(keyId));
    const gcmOpen = (key: Buffer, nonceAt: number, end: number) => {
      const decipher = createDecipheriv("aes-256-gcm", key, record.subarray(nonceAt, nonceAt + 12));
      decipher.setAAD(record.subarray(0, nonceAt));
      decipher.setAuthTag(record.subarray(end - 16, end));
      return Buffer.concat([decipher.update(record.subarray(nonceAt + 12, end - 16)), decipher.final()]);
    };
    let plaintext: Buffer;
    if (test.type === "brief") {
      if (record.length < 1281) return false;
      const tagged = record.subarray(0, record.length - 32);
      if (!createHmac("sha256", deriveSenderKey(secret)).update(tagged).digest().equals(record.subarray(record.length - 32))) return false;
      let briefKey: Buffer;
      if (reader === "device") {
        briefKey = Buffer.from(xwing().open(deriveKey(root, LABELS.inboxEncryption), record.subarray(0, 53), record.subarray(53, 1221)));
      } else {
        briefKey = deriveKey(secret, LABELS.briefKey(briefId));
      }
      plaintext = gcmOpen(deriveKey(briefKey, LABELS.content), 1221, record.length - 32);
    } else {
      const named = test.type === "answer" || test.type === "outcome";
      const nonceAt = named ? 85 : 53;
      if (record.length < nonceAt + 28) return false;
      if (named && record.toString("hex", 53, 85) !== test.namedHash) return false;
      if (test.type === "image") {
        const hash = createHash("sha256").update(record).digest();
        if (skip === "hash as bytes" ? !hash.equals(Buffer.from(test.sha256!, "hex")) : hash.toString("hex") !== test.sha256) return false;
      }
      plaintext = gcmOpen(deriveKey(deriveKey(secret, LABELS.briefKey(briefId)), LABELS[test.type]), nonceAt, record.length);
    }
    if (test.type === "image") return true;
    if (plaintext[0] === 0xef && plaintext[1] === 0xbb && plaintext[2] === 0xbf) return false;
    // As a JSON library that detects UTF-16 by its NULs would read it.
    const utf16 = skip === "encoding detected" && plaintext.length > 1 && plaintext[0] !== 0 && plaintext[1] === 0;
    const text = utf16
      ? plaintext.toString("utf16le")
      : skip === "lenient UTF-8"
        ? plaintext.toString("utf8")
        : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(plaintext);
    const v = JSON.parse(text);
    const isObject = (x: unknown): x is Record<string, any> => typeof x === "object" && x !== null && !Array.isArray(x);
    if (!isObject(v)) return false;
    if (test.type === "brief") {
      if (!Number.isInteger(v.spec) || typeof v.title !== "string" || !Array.isArray(v.points)) return false;
      const images = v.points.flatMap((point: unknown) => (isObject(point) && Array.isArray(point.images) ? point.images : []));
      return images.every(
        (image: unknown) =>
          isObject(image) &&
          typeof image.id === "string" &&
          /^up_[a-z0-9]{12}$/.test(image.id) &&
          typeof image.sha256 === "string" &&
          typeof image.type === "string" &&
          Number.isInteger(image.width) &&
          Number.isInteger(image.height) &&
          Number.isInteger(image.bytes),
      );
    }
    if (test.type === "answer") {
      if (typeof v.note !== "string" || !Array.isArray(v.points)) return false;
      return v.points.every((point: unknown) => {
        if (!isObject(point) || typeof point.id !== "string" || typeof point.note !== "string") return false;
        if ("option" in point && "options" in point) return false;
        if ("option" in point) return point.option === null || typeof point.option === "string";
        return !("options" in point) || (Array.isArray(point.options) && point.options.every((id: unknown) => typeof id === "string"));
      });
    }
    if (test.type === "outcome") return typeof v.text === "string" && v.text !== "";
    return v.reason === null || (typeof v.reason === "string" && v.reason !== "");
  } catch {
    return false;
  }
}
