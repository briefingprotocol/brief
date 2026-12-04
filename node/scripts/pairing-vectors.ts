// Writes ../vectors/crypto/pairing.json, the vectors for pairing a computer by QR code (spec/pairing.md,
// "Pairing a computer by QR code"):
//   npm run vectors:pairing        (in node/)
// The keys and transcripts are fixed. The core draws fresh encapsulation randomness.
//
// The script builds links, ids and seals with primitives and offsets of its own, and reads every link back
// with its own reader (`readLink`) to check each case's verdict before writing it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { xwing } from "../src/xwing.ts";
import { codeSecret, draftSeed, flipSealBit, keyHash, knownAnswerSeal, publicKeyFromSeed, refusedKeys, refusedSealTag, tag } from "./qr-vector-keys.ts";
import { keysFixture } from "./crypto-vectors.ts";

const OUT = fileURLToPath(new URL("../../vectors/crypto/pairing.json", import.meta.url));

export const PAIRING_LABELS = { id: "briefingprotocol/v1/pairing/id", seal: "briefingprotocol/v1/pairing/seal" } as const;
export const LINK_PREFIX = "briefingprotocol://pair/";
export const LINK_VERSION = 0x01;
export const PURPOSE_COMPUTER = 0x01;
export const MAX_SERVER_BYTES = 100;
export const MAX_NAME_BYTES = 160;
export const MAX_NAME_CHARACTERS = 40;
/** The longest link of version 1. */
export const MAX_LINK_LENGTH = LINK_PREFIX.length + Math.ceil(((54 + MAX_SERVER_BYTES + MAX_NAME_BYTES) * 4) / 3);
/** The cap on a link of any version, checked before its version is read, so a longer later version still reads as one. */
export const MAX_ANY_LINK_LENGTH = 2048;
export const SEALED_CREDENTIAL_BYTES = 1120 + 1344 + 16;

/** What a name in a pairing link may not hold: any scalar of general category Cc, Cf, Zl or Zp. */
export const REFUSED_IN_NAME = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const sha256 = (...parts: Uint8Array[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
const ascii = (text: string) => Buffer.from(text, "ascii");
const len = (bytes: Uint8Array) => Buffer.from([bytes.length >> 8, bytes.length & 0xff]);

/** A fixed 32-byte value from a phrase, so every input here is reproducible and none is a real key. */
const fixed = (phrase: string) => sha256(Buffer.from(`briefingroom pairing vectors: ${phrase}`, "utf8"));

/** The link's bytes: version, purpose, the key hash and code secret, then the server and the name, each with a two-byte length. */
function payload(publicKey: Uint8Array, server: Uint8Array, name: Uint8Array, version = LINK_VERSION, purpose = PURPOSE_COMPUTER): Buffer {
  return Buffer.concat([Buffer.from([version, purpose]), keyHash(publicKey), codeSecret(publicKey, PURPOSE_COMPUTER), len(server), server, len(name), name]);
}

const linkText = (bytes: Uint8Array) => LINK_PREFIX + Buffer.from(bytes).toString("base64url");

export function pairingId(publicKey: Uint8Array): string {
  return `pa_${hex(sha256(ascii(PAIRING_LABELS.id), publicKey))}`;
}

/** The seal's info: its label and then the whole payload, the name as the link holds it included. */
export function sealInfo(linkPayload: Uint8Array): Buffer {
  return Buffer.concat([ascii(PAIRING_LABELS.seal), linkPayload]);
}

export type LinkRefusal = "malformed" | "version" | "purpose" | "server" | "name";

/**
 * The app's reading of a scanned link, step by step in the spec's order: the verdict, or the key hash,
 * server, name as written and the name the app registers. JavaScript's `trim()` and `toLowerCase()` stand in
 * for Swift's here; after step 7 the two trims agree, and the names below avoid the final sigma, where the
 * lowercasings differ.
 */
export async function readLink(
  text: string,
  appServer: string,
): Promise<{ refusal: LinkRefusal } | { keyHash: Buffer; server: string; name: string; registeredName: string }> {
  const refuse = (refusal: LinkRefusal) => ({ refusal });
  if (text.length > MAX_ANY_LINK_LENGTH || !text.startsWith(LINK_PREFIX)) return refuse("malformed");
  const encoded = text.slice(LINK_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return refuse("malformed");
  const bytes = Buffer.from(encoded, "base64url");
  if (bytes.toString("base64url") !== encoded) return refuse("malformed");
  if (bytes.length < 1) return refuse("malformed");
  if (bytes[0] !== LINK_VERSION) return refuse("version");
  if (bytes.length < 2) return refuse("malformed");
  if (bytes[1] !== PURPOSE_COMPUTER) return refuse("purpose");
  if (bytes.length < 52) return refuse("malformed");
  const hash = bytes.subarray(2, 34);
  const serverLength = bytes.readUInt16BE(50);
  if (serverLength < 1 || serverLength > MAX_SERVER_BYTES || bytes.length < 54 + serverLength) return refuse("malformed");
  const serverBytes = bytes.subarray(52, 52 + serverLength);
  const nameLength = bytes.readUInt16BE(52 + serverLength);
  if (nameLength < 1 || nameLength > MAX_NAME_BYTES || bytes.length !== 54 + serverLength + nameLength) return refuse("malformed");
  const nameBytes = bytes.subarray(54 + serverLength);
  if (!serverBytes.equals(ascii(appServer))) return refuse("server");
  let name: string;
  try {
    name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(nameBytes);
  } catch {
    return refuse("name");
  }
  if (REFUSED_IN_NAME.test(name)) return refuse("name");
  const registeredName = name.trim().toLowerCase();
  const characters = [...registeredName].length;
  if (characters < 1 || characters > MAX_NAME_CHARACTERS) return refuse("name");
  return { keyHash: Buffer.from(hash), server: serverBytes.toString("ascii"), name, registeredName };
}

/** Ordinary seals draw fresh encapsulation randomness. */
async function seal(publicKey: Uint8Array, info: Uint8Array, plaintext: Uint8Array, aad: Uint8Array = new Uint8Array(0)) {
  if (aad.length) return knownAnswerSeal(info, plaintext, false, Buffer.from(aad));
  return Buffer.from(xwing().seal(publicKey, info, plaintext));
}

/** What the CLI does with a sealed credential: its shape, the HPKE open, then the credential's length and check value. */
export async function openSealedCredential(
  text: string,
  codeTag: string,
  privateKey: Uint8Array,
  linkPayload: Uint8Array,
): Promise<{ credential: Buffer } | { refusal: "malformed" | "authentication" | "credential" }> {
  if (!/^[A-Za-z0-9_-]{3306}[AEIMQUYcgkosw048]$/.test(text) || !/^[0-9a-f]{64}$/.test(codeTag)) return { refusal: "malformed" };
  const bytes = Buffer.from(text, "base64url");
  assert.equal(bytes.length, SEALED_CREDENTIAL_BYTES);
  if (tag(Buffer.from(linkPayload), bytes) !== codeTag) return { refusal: "authentication" };
  let opened: Buffer;
  try {
    opened = Buffer.from(xwing().open(privateKey, sealInfo(linkPayload), bytes));
  } catch {
    return { refusal: "authentication" };
  }
  if (opened.length !== 1344) return { refusal: "credential" };
  const check = sha256(ascii("bpk1_"), opened.subarray(0, 1340)).subarray(0, 4);
  if (!xwing().check_public_key(opened.subarray(92, 1308)) || !check.equals(opened.subarray(1340)) || !/^ek_[a-z0-9]{25}$/.test(opened.subarray(0, 28).toString("latin1"))) return { refusal: "credential" };
  return { credential: opened };
}

// ---- The fixed inputs

const PRODUCTION = "https://briefingroom.dev";
const LOCAL = "http://localhost:3210";
// A 100-byte origin and a 160-byte, 40-character name: the longest link there is.
const LONGEST_SERVER = `https://${"a".repeat(MAX_SERVER_BYTES - "https://".length - ".dev".length)}.dev`;
const LONGEST_NAME = "🚀".repeat(MAX_NAME_CHARACTERS);

const VALID = [
  { case: "production", server: PRODUCTION, name: "studio-mbp", why: "The ordinary link: the default server and a host name as the CLI makes it." },
  { case: "local-non-ascii-name", server: LOCAL, name: "zoë’s mac 🚀", why: "A local server with a port, and a name whose bytes, UTF-16 units and characters all differ." },
  {
    case: "name-trimmed-and-lowercased",
    server: PRODUCTION,
    name: "  Studio-MBP ",
    why: "A name the CLI would not write, which the app trims and lowercases as it does a name typed into it.",
  },
  {
    case: "name-trimmed-of-other-spaces",
    server: PRODUCTION,
    name: "\u00a0Zoë\u3000",
    why: "A no-break space and an ideographic space (category Zs) at the ends, which Swift's trim and JavaScript's both remove.",
  },
  {
    case: "name-lowercased-beyond-ascii",
    server: PRODUCTION,
    name: "İSTANBUL-MBP",
    why: "Full lowercasing, not ASCII only: İ (U+0130) becomes i and U+0307, so 12 characters register as 13.",
  },
  { case: "longest", server: LONGEST_SERVER, name: LONGEST_NAME, why: `The longest link: a ${MAX_SERVER_BYTES}-byte server and a ${MAX_NAME_BYTES}-byte name.` },
] as const;

function oneTimeKey(phrase: string) {
  const privateKey = phrase === "production" ? draftSeed : fixed(`one-time private key, ${phrase}`);
  return { privateKey, publicKey: publicKeyFromSeed(privateKey) };
}

export async function pairingFixture() {
  const credential = keysFixture().environments[0].credential;
  const credentialBytes = Buffer.from(credential.bytes, "hex");

  const links = [];
  for (const entry of VALID) {
    const { privateKey, publicKey } = oneTimeKey(entry.case);
    const bytes = payload(publicKey, ascii(entry.server), Buffer.from(entry.name, "utf8"));
    const text = linkText(bytes);
    const read = await readLink(text, entry.server);
    assert.ok(!("refusal" in read), `${entry.case}: ${JSON.stringify(read)}`);
    assert.deepEqual(read.keyHash, keyHash(publicKey));
    const idInput = Buffer.concat([ascii(PAIRING_LABELS.id), publicKey]);
    links.push({
      case: entry.case,
      why: entry.why,
      oneTimeKey: { privateKey: hex(privateKey), publicKey: hex(publicKey), text: publicKey.toString("base64url") },
      codeSecret: hex(bytes.subarray(34, 50)),
      server: entry.server,
      name: entry.name,
      registeredName: read.registeredName,
      payload: hex(bytes),
      text,
      pairingId: { input: hex(idInput), text: pairingId(publicKey) },
      sealInfo: hex(sealInfo(bytes)),
    });
  }
  assert.equal(links.find((link) => link.case === "longest")!.text.length, MAX_LINK_LENGTH);

  // A valid seal of the first environment's credential to each link's one-time key.
  const seals = await Promise.all(
    links.map(async (link) => {
      const publicKey = Buffer.from(link.oneTimeKey.publicKey, "hex");
      const sealed = await seal(publicKey, Buffer.from(link.sealInfo, "hex"), credentialBytes);
      const text = sealed.toString("base64url");
      const opened = await openSealedCredential(text, tag(Buffer.from(link.payload, "hex"), sealed), Buffer.from(link.oneTimeKey.privateKey, "hex"), Buffer.from(link.payload, "hex"));
      assert.ok("credential" in opened && opened.credential.equals(credentialBytes), link.case);
      return {
        link: link.case,
        info: link.sealInfo,
        aad: "",
        enc: hex(sealed.subarray(0, 1120)),
        ct: hex(sealed.subarray(1120)),
        sealedCredential: text,
        codeTag: tag(Buffer.from(link.payload, "hex"), sealed),
        plaintext: credential.bytes,
        credential: credential.text,
      };
    }),
  );

  // ---- Links the app must refuse, read against PRODUCTION

  const base = oneTimeKey("refused links");
  // 11 bytes, so the payload (89 bytes) leaves spare bits in its last base64url character.
  const goodName = Buffer.from("studio-mini", "utf8");
  const goodServer = ascii(PRODUCTION);
  const goodPayload = payload(base.publicKey, goodServer, goodName);
  const goodText = linkText(goodPayload);
  const withName = (name: Uint8Array) => linkText(payload(base.publicKey, goodServer, name));
  const withServer = (server: string) => linkText(payload(base.publicKey, ascii(server), goodName));
  // The same bytes spelled with a spare bit of the last character set: another text for the same bytes.
  assert.notEqual(goodPayload.length % 3, 0);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const otherSpelling = goodText.slice(0, -1) + alphabet[alphabet.indexOf(goodText.at(-1)!) ^ 1];
  assert.notEqual(otherSpelling, goodText);
  assert.deepEqual(Buffer.from(otherSpelling.slice(LINK_PREFIX.length), "base64url"), goodPayload);
  // A later version's payload, any bytes after its version byte: one whose link is just over the cap on any
  // link, one exactly on it, and one longer than version 1 allows but within it.
  const laterVersion = (bytes: number) => Buffer.concat([Buffer.from([0x02]), Buffer.alloc(bytes - 1, 0x5a)]);
  const overTheCap = linkText(laterVersion(1519));
  assert.ok(overTheCap.length > MAX_ANY_LINK_LENGTH && overTheCap.length < MAX_ANY_LINK_LENGTH + 4);
  const onTheCap = linkText(laterVersion(1518));
  assert.equal(onTheCap.length, MAX_ANY_LINK_LENGTH);
  const longerThanVersion1 = linkText(laterVersion(1000));
  assert.ok(longerThanVersion1.length > MAX_LINK_LENGTH && longerThanVersion1.length <= MAX_ANY_LINK_LENGTH);

  const refusedLinks = ([
    { case: "https-link", text: goodText.replace(LINK_PREFIX, "https://briefingroom.dev/pair/"), refusal: "malformed", why: "An https:// link, never a pairing link." },
    { case: "scheme-in-capitals", text: goodText.replace("briefingprotocol://", "BRIEFINGPROTOCOL://"), refusal: "malformed", why: "The prefix is compared exactly." },
    { case: "old-prefix", text: "briefingroom://pair/AQHp0fgmgMUB8JZOzdhR_VnbF9G1jbYdVpfnDkmIRqb1aAAYaHR0cHM6Ly9icmllZmluZ3Jvb20uZGV2AApzdHVkaW8tbWJw", refusal: "malformed", why: "The production link from the X25519 protocol, with its original scheme and payload." },
    { case: "another-host", text: goodText.replace("://pair/", "://link/"), refusal: "malformed", why: "Only briefingprotocol://pair/ is a pairing link." },
    { case: "nothing-after-the-prefix", text: LINK_PREFIX, refusal: "malformed", why: "No payload." },
    { case: "padded", text: `${goodText}==`, refusal: "malformed", why: "base64url without padding: = is not one of its characters." },
    { case: "standard-base64-characters", text: goodText.slice(0, -1) + "+", refusal: "malformed", why: "+ and / are not base64url." },
    { case: "query-after-the-payload", text: `${goodText}?v=1`, refusal: "malformed", why: "Nothing follows the payload." },
    { case: "white-space-around", text: ` ${goodText}\n`, refusal: "malformed", why: "Nothing is trimmed from a scanned link." },
    { case: "spare-bits-set", text: otherSpelling, refusal: "malformed", why: "The payload's bytes spelled another way: only the canonical base64url is read." },
    {
      case: "longer-than-any-link",
      text: overTheCap,
      refusal: "malformed",
      why: `Over the ${MAX_ANY_LINK_LENGTH} characters any link may have, checked before the version, which here is 2.`,
    },
    {
      case: "later-version-exactly-as-long-as-any-link",
      text: onTheCap,
      refusal: "version",
      why: `A version-2 link of exactly ${MAX_ANY_LINK_LENGTH} characters: within the cap, so its version is read.`,
    },
    {
      case: "later-version-longer-than-version-1",
      text: longerThanVersion1,
      refusal: "version",
      why: `A version-2 link of ${longerThanVersion1.length} characters, over version 1's ${MAX_LINK_LENGTH}: an unknown version, not a damaged link.`,
    },
    { case: "version-2", text: linkText(payload(base.publicKey, goodServer, goodName, 0x02)), refusal: "version", why: "A link version the app does not know." },
    { case: "version-0", text: linkText(payload(base.publicKey, goodServer, goodName, 0x00)), refusal: "version", why: "A link version the app does not know." },
    { case: "only-a-version-byte", text: linkText(Buffer.from([0x02])), refusal: "version", why: "The version is read before the length: one byte of an unknown version is an unknown version." },
    { case: "purpose-2", text: linkText(payload(base.publicKey, goodServer, goodName, 0x01, 0x02)), refusal: "purpose", why: "A device-link purpose the computer scanner refuses." },
    { case: "only-a-version-byte-of-1", text: linkText(Buffer.from([0x01])), refusal: "malformed", why: "Version 1 with no purpose byte." },
    {
      case: "purpose-2-with-another-layout",
      text: linkText(Buffer.from([0x01, 0x02, 0x00, 0x00, 0x00])),
      refusal: "purpose",
      why: "The purpose is read before version 1's layout, which is purpose 0x01's alone: a short purpose-2 payload is an unknown purpose.",
    },
    { case: "cut-short-in-the-key", text: linkText(goodPayload.subarray(0, 20)), refusal: "malformed", why: "Ends inside the key hash." },
    { case: "cut-short-in-the-name", text: linkText(goodPayload.subarray(0, goodPayload.length - 1)), refusal: "malformed", why: "The name is one byte shorter than its length says." },
    { case: "a-byte-after-the-name", text: linkText(Buffer.concat([goodPayload, Buffer.from([0x00])])), refusal: "malformed", why: "Nothing may follow the name." },
    { case: "empty-server", text: withServer(""), refusal: "malformed", why: "A server of length 0." },
    { case: "empty-name", text: withName(Buffer.alloc(0)), refusal: "malformed", why: "A name of length 0." },
    {
      case: "server-over-100-bytes",
      text: withServer(`https://${"a".repeat(MAX_SERVER_BYTES - 11)}.dev`),
      refusal: "malformed",
      why: `A server of ${MAX_SERVER_BYTES + 1} bytes.`,
    },
    { case: "name-over-160-bytes", text: withName(Buffer.from(`${"🚀".repeat(MAX_NAME_CHARACTERS)}a`, "utf8")), refusal: "malformed", why: `A name of ${MAX_NAME_BYTES + 1} bytes.` },
    { case: "another-server", text: withServer("https://briefingroom.example"), refusal: "server", why: "Not the server the app is configured for." },
    { case: "server-with-a-trailing-slash", text: withServer(`${PRODUCTION}/`), refusal: "server", why: "The server is an origin, compared exactly: no trailing slash." },
    { case: "server-in-capitals", text: withServer(PRODUCTION.toUpperCase()), refusal: "server", why: "The server is compared exactly as an origin is written: lowercase." },
    { case: "server-without-its-scheme", text: withServer("briefingroom.dev"), refusal: "server", why: "An origin includes its scheme." },
    { case: "name-invalid-utf8", text: withName(Buffer.from([0x73, 0x74, 0xc3, 0x28])), refusal: "name", why: "A name that is not UTF-8." },
    { case: "name-with-a-surrogate", text: withName(Buffer.from([0x61, 0xed, 0xa0, 0xbd])), refusal: "name", why: "UTF-8 of half of a surrogate pair, which strict UTF-8 refuses." },
    { case: "name-with-an-overlong-form", text: withName(Buffer.from([0x61, 0xc0, 0x80])), refusal: "name", why: "U+0000 in an overlong two-byte form." },
    { case: "name-above-u-10ffff", text: withName(Buffer.from([0x61, 0xf4, 0x90, 0x80, 0x80])), refusal: "name", why: "Four bytes for a scalar above U+10FFFF." },
    { case: "name-starting-with-a-byte-order-mark", text: withName(Buffer.from("\ufeffstudio-mbp", "utf8")), refusal: "name", why: "ef bb bf is U+FEFF (Cf), not skipped." },
    { case: "name-with-a-zero-width-space", text: withName(Buffer.from("studio\u200bmbp", "utf8")), refusal: "name", why: "U+200B (Cf)." },
    { case: "name-with-a-joined-emoji", text: withName(Buffer.from("studio 👩\u200d💻", "utf8")), refusal: "name", why: "An emoji joined with U+200D (Cf)." },
    { case: "name-with-a-soft-hyphen", text: withName(Buffer.from("studio\u00admbp", "utf8")), refusal: "name", why: "U+00AD (Cf)." },
    { case: "name-with-a-line-feed", text: withName(Buffer.from("studio\nmbp", "utf8")), refusal: "name", why: "A control character." },
    { case: "name-ending-in-a-line-feed", text: withName(Buffer.from("studio-mbp\n", "utf8")), refusal: "name", why: "The characters are checked before trimming." },
    { case: "name-with-nul", text: withName(Buffer.from("studio\u0000mbp", "utf8")), refusal: "name", why: "U+0000." },
    { case: "name-with-delete", text: withName(Buffer.from("studio\u007fmbp", "utf8")), refusal: "name", why: "U+007F." },
    { case: "name-with-next-line", text: withName(Buffer.from("studio\u0085mbp", "utf8")), refusal: "name", why: "U+0085, a C1 control." },
    { case: "name-with-right-to-left-override", text: withName(Buffer.from("studio\u202ePBM", "utf8")), refusal: "name", why: "U+202E reverses how the rest is drawn." },
    { case: "name-with-right-to-left-isolate", text: withName(Buffer.from("\u2067studio-mbp\u2069", "utf8")), refusal: "name", why: "U+2067 and U+2069." },
    { case: "name-with-right-to-left-mark", text: withName(Buffer.from("studio\u200fmbp", "utf8")), refusal: "name", why: "U+200F." },
    { case: "name-with-arabic-letter-mark", text: withName(Buffer.from("studio\u061cmbp", "utf8")), refusal: "name", why: "U+061C." },
    { case: "name-with-a-line-separator", text: withName(Buffer.from("studio\u2028mbp", "utf8")), refusal: "name", why: "U+2028 (Zl)." },
    { case: "name-with-a-paragraph-separator", text: withName(Buffer.from("studio\u2029mbp", "utf8")), refusal: "name", why: "U+2029 (Zp)." },
    { case: "name-only-spaces", text: withName(Buffer.from("   ", "utf8")), refusal: "name", why: "Nothing is left once trimmed." },
    { case: "name-over-40-characters", text: withName(Buffer.from("a".repeat(MAX_NAME_CHARACTERS + 1), "utf8")), refusal: "name", why: "41 characters, though only 41 bytes." },
    {
      case: "name-over-40-once-lowercased",
      text: withName(Buffer.from("İ".repeat(21), "utf8")),
      refusal: "name",
      why: "21 characters that lowercase to 42: each İ (U+0130) becomes i and U+0307.",
    },
    {
      case: "another-server-and-a-refused-name",
      text: linkText(payload(base.publicKey, ascii("https://briefingroom.example"), Buffer.from("studio\nmbp", "utf8"))),
      refusal: "server",
      why: "The server is checked before the name.",
    },
  ] satisfies { case: string; text: string; refusal: LinkRefusal; why: string }[]).map((entry) => ({ ...entry, appServer: PRODUCTION }));

  for (const entry of refusedLinks) {
    const read = await readLink(entry.text, entry.appServer);
    assert.deepEqual(read, { refusal: entry.refusal }, entry.case);
  }

  // ---- Seals the CLI must refuse, all for the first link's one-time key and payload

  const [first] = links;
  const firstPublic = Buffer.from(first.oneTimeKey.publicKey, "hex");
  const firstPrivate = Buffer.from(first.oneTimeKey.privateKey, "hex");
  const other = oneTimeKey("another code");
  const tampered = async (info: Buffer, plaintext: Buffer, options: { to?: Buffer; aad?: Buffer } = {}) =>
    (await seal(options.to ?? firstPublic, info, plaintext, options.aad)).toString("base64url");
  const valid = seals[0].sealedCredential;
  const standardBase64 = Buffer.from(valid, "base64url").toString("base64").replace(/=+$/, "");
  assert.ok(standardBase64.length === 3307 && standardBase64 !== valid);
  const changedCheckValue = Buffer.from(credentialBytes);
  changedCheckValue[1343] ^= 0x01;
  const notAKeyId = Buffer.from(credentialBytes);
  notAKeyId.write("EK_", 0, "ascii");
  notAKeyId.set(sha256(ascii("bpk1_"), notAKeyId.subarray(0, 1340)).subarray(0, 4), 1340);

  // The first link's payload with one field changed, for an info that is not the one the CLI drew.
  const firstName = Buffer.from(first.name, "utf8");
  const firstPayload = Buffer.from(first.payload, "hex");
  const changed = (fields: { key?: Buffer; server?: string; name?: string; version?: number; purpose?: number }) =>
    sealInfo(
      payload(
        fields.key ?? firstPublic,
        ascii(fields.server ?? first.server),
        fields.name === undefined ? firstName : Buffer.from(fields.name, "utf8"),
        fields.version,
        fields.purpose,
      ),
    );
  const firstInfo = sealInfo(firstPayload);

  const refusedSeals = [
    { case: "non-contributory-encapsulation", sealedCredential: knownAnswerSeal(firstInfo, credentialBytes, true).toString("base64url"), refusal: "authentication", why: "A low-order encapsulation with valid AEAD and code tags under the accepting computation." },
    { case: "info-for-another-server", sealedCredential: await tampered(changed({ server: LOCAL }), credentialBytes), refusal: "authentication", why: "Sealed for another server." },
    {
      case: "info-for-another-name",
      sealedCredential: await tampered(changed({ name: "studio-mbq" }), credentialBytes),
      refusal: "authentication",
      why: "Sealed for a link whose name was changed after the CLI drew it: the name is bound.",
    },
    {
      case: "info-without-the-name",
      sealedCredential: await tampered(firstInfo.subarray(0, PAIRING_LABELS.seal.length + 52 + first.server.length), credentialBytes),
      refusal: "authentication",
      why: "Sealed with info that stops before the name's length, as an earlier draft had it.",
    },
    { case: "info-of-version-2", sealedCredential: await tampered(changed({ version: 0x02 }), credentialBytes), refusal: "authentication", why: "Sealed under link version 2." },
    { case: "info-of-purpose-2", sealedCredential: await tampered(changed({ purpose: 0x02 }), credentialBytes), refusal: "authentication", why: "Sealed for another purpose." },
    {
      case: "info-without-the-label",
      sealedCredential: await tampered(firstPayload, credentialBytes),
      refusal: "authentication",
      why: "Sealed with info missing its label.",
    },
    {
      case: "info-naming-another-key",
      sealedCredential: await tampered(changed({ key: other.publicKey }), credentialBytes),
      refusal: "authentication",
      why: "Sealed to this key, with info naming another one-time key.",
    },
    {
      case: "sealed-to-another-key",
      sealedCredential: await tampered(firstInfo, credentialBytes, { to: other.publicKey }),
      refusal: "authentication",
      why: "Sealed to another code's one-time key, with this code's info.",
    },
    { case: "empty-info", sealedCredential: await tampered(Buffer.alloc(0), credentialBytes), refusal: "authentication", why: "Sealed with no info." },
    {
      case: "with-additional-data",
      sealedCredential: await tampered(firstInfo, credentialBytes, { aad: Buffer.from([0x01]) }),
      refusal: "authentication",
      why: "Sealed with additional data, which is empty.",
    },
    {
      case: "credential-with-a-wrong-check-value",
      sealedCredential: await tampered(firstInfo, changedCheckValue),
      refusal: "credential",
      why: "Opens, but the credential's check value is wrong.",
    },
    {
      case: "credential-whose-key-id-is-not-a-key-id",
      sealedCredential: await tampered(firstInfo, notAKeyId),
      refusal: "credential",
      why: "Opens, and its check value is right, but its key id is not a key id.",
    },
    {
      case: "credential-with-noncanonical-mlkem",
      sealedCredential: await tampered(firstInfo, Buffer.from(keysFixture().refusedCredentials.find(entry => entry.case === "noncanonical-mlkem")!.text.slice(5), "base64url")),
      refusal: "credential",
      why: "Opens with a valid check value, but the credential's ML-KEM public key fails the encapsulation-key check.",
    },
    { case: "spare-bit-set", sealedCredential: valid.slice(0, -1) + alphabet[alphabet.indexOf(valid.at(-1)!) ^ 1], refusal: "malformed", why: "Nonzero spare bits in the last character." },
    { case: "one-character-short", sealedCredential: valid.slice(0, -1), refusal: "malformed", why: "3306 characters." },
    { case: "one-character-long", sealedCredential: `${valid}A`, refusal: "malformed", why: "3308 characters." },
    { case: "padded", sealedCredential: `${valid}=`, refusal: "malformed", why: "base64url without padding." },
    { case: "standard-base64", sealedCredential: standardBase64, refusal: "malformed", why: "The same 2480 bytes in standard base64: 3307 characters, but + and / are not base64url." },
    {
      case: "one-bit-changed-in-enc",
      sealedCredential: flipSealBit(valid, 100),
      refusal: "authentication",
      why: "One bit of the ML-KEM ciphertext in enc changed. ML-KEM's implicit rejection gives a different shared secret.",
    },
    {
      case: "one-bit-changed-in-ciphertext",
      sealedCredential: flipSealBit(valid, 1120),
      refusal: "authentication",
      why: "The encapsulation is intact, but one bit of the first AEAD ciphertext byte changed. The code tag covers the changed seal.",
    },
    { case: "tag-for-another-secret", sealedCredential: valid, refusal: "authentication", why: "The server cannot authenticate its seal without the code secret." },
    { case: "tag-for-another-payload", sealedCredential: valid, refusal: "authentication", why: "The tag covers the full payload." },
    { case: "tag-last-bit-changed", sealedCredential: valid, refusal: "authentication", why: "Only the last bit of the code tag differs from the valid tag." },
    { case: "tag-wrong-shape", sealedCredential: valid, refusal: "malformed", why: "The tag must be 64 lowercase hex characters." },
  ].map(entry => ({ ...entry, codeTag: refusedSealTag(entry.case, firstPayload, entry.sealedCredential) }));
  for (const entry of refusedSeals) {
    const opened = await openSealedCredential(entry.sealedCredential, entry.codeTag, firstPrivate, firstPayload);
    assert.deepEqual(opened, { refusal: entry.refusal }, entry.case);
  }

  return {
    about: "Computer pairing. The one-time seed, key hash, code secret and payload pin each link. Fresh X-Wing seals of keys.json's credential open with the label and whole payload as HPKE info. Refusal cases include the scanner's separate key read, code-tag checks and seals bound to another transcript.",
    labels: PAIRING_LABELS,
    maxAnyLinkLength: MAX_ANY_LINK_LENGTH,
    maxLinkLength: MAX_LINK_LENGTH,
    links,
    seals,
    refusedKeys: refusedKeys(),
    refusedLinks,
    refusedSeals: refusedSeals.map((entry) => ({ ...entry, link: first.case })),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(OUT, JSON.stringify(await pairingFixture(), null, 2) + "\n");
  console.log(`Wrote ${OUT}`);
}
