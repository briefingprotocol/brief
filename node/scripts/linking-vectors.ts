// Writes ../vectors/crypto/linking.json, the vectors for linking a device by QR code (spec/pairing.md,
// "Linking a device by QR code"):
//   npm run vectors:linking        (in node/)
// The keys and transcripts are fixed. The core draws fresh encapsulation randomness.
//
// Nothing in node/src links a device: the app and the server do. So the script builds links, seals, check
// codes and name tags with node:crypto and the X-Wing core, and reads every link and opens every seal
// with readers of its own (`readDeviceLink`, `openSealedRoot`) to check each case's verdict before writing it.
import assert from "node:assert/strict";
import { createHash, createHmac, hkdfSync } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { xwing } from "../src/xwing.ts";
import { codeSecret, draftSeed, flipSealBit, keyHash, knownAnswerSeal, publicKeyFromSeed, refusedKeys, refusedSealTag, tag } from "./qr-vector-keys.ts";
import { keysFixture } from "./crypto-vectors.ts";
import { LINK_PREFIX, LINK_VERSION, MAX_ANY_LINK_LENGTH, MAX_SERVER_BYTES, PAIRING_LABELS, PURPOSE_COMPUTER, REFUSED_IN_NAME, readLink } from "./pairing-vectors.ts";

const OUT = fileURLToPath(new URL("../../vectors/crypto/linking.json", import.meta.url));

export const LINKING_LABELS = {
  id: PAIRING_LABELS.id,
  seal: PAIRING_LABELS.seal,
  linkCheck: "briefingprotocol/v1/link/check",
  linkProof: "briefingprotocol/v1/link/proof",
  deviceNames: "briefingprotocol/v1/inbox/device-names",
} as const;
export const PURPOSE_DEVICE = 0x02;
/** Version, purpose, key hash, code secret, the server's length, and the token hash: everything but the server. */
const FIXED_PAYLOAD_BYTES = 1 + 1 + 32 + 16 + 2 + 32;
/** The longest device link of version 1: a 100-byte server. */
export const MAX_DEVICE_LINK_LENGTH = LINK_PREFIX.length + Math.ceil(((FIXED_PAYLOAD_BYTES + MAX_SERVER_BYTES) * 4) / 3);
/** What is sealed: the root's 32 bytes, then the link secret's 32. */
export const SEALED_PLAINTEXT_BYTES = 32 + 32;
/** HPKE's 1120-byte enc, then the 64 sealed bytes and their 16-byte tag. */
export const SEALED_ROOT_BYTES = 1120 + SEALED_PLAINTEXT_BYTES + 16;
/** 1200 bytes fill 1600 base64url characters exactly. */
export const SEALED_ROOT_PATTERN = /^[A-Za-z0-9_-]{1600}$/;
/** A phone token spelled canonically: 32 bytes leave two spare bits in the last character. */
export const PHONE_TOKEN_PATTERN = /^bpp_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
export const MAX_DEVICE_NAME_CHARACTERS = 40;
/** A space of any width (Zs) first or last: the setting app's trim removes it, and the showing app trims nothing. */
const SPACE_AT_AN_END = /^\p{Zs}|\p{Zs}$/u;
export const UNNAMED_DEVICE = "Unnamed device";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const sha256 = (...parts: Uint8Array[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
const ascii = (text: string) => Buffer.from(text, "ascii");
const len = (bytes: Uint8Array) => Buffer.from([bytes.length >> 8, bytes.length & 0xff]);
const derive = (root: Uint8Array, label: string) => Buffer.from(hkdfSync("sha256", root, Buffer.alloc(0), ascii(label), 32));

/** A fixed 32-byte value from a phrase, so every input here is reproducible and none is a real key. */
const fixed = (phrase: string) => sha256(Buffer.from(`briefingroom linking vectors: ${phrase}`, "utf8"));

/** The new device's own phone token, made as the server makes one for POST /inboxes, and the SHA-256 of its text. */
function deviceToken(phrase: string) {
  const text = `bpp_${fixed(`token, ${phrase}`).toString("base64url")}`;
  assert.match(text, PHONE_TOKEN_PATTERN);
  return { text, hash: sha256(ascii(text)) };
}

/** A device link's bytes: version, purpose, the key hash, the code secret, the server with its two-byte length, then the token hash. */
function devicePayload(publicKey: Uint8Array, server: Uint8Array, tokenHash: Uint8Array, version = LINK_VERSION, purpose = PURPOSE_DEVICE): Buffer {
  return Buffer.concat([Buffer.from([version, purpose]), keyHash(publicKey), codeSecret(publicKey, PURPOSE_DEVICE), len(server), server, tokenHash]);
}

/** A computer's pairing link's bytes (purpose 0x01), to show each scanner refuses the other's code. */
function computerPayload(publicKey: Uint8Array, server: Uint8Array, name: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from([LINK_VERSION, PURPOSE_COMPUTER]), keyHash(publicKey), codeSecret(publicKey, PURPOSE_COMPUTER), len(server), server, len(name), name]);
}

const linkText = (bytes: Uint8Array) => LINK_PREFIX + Buffer.from(bytes).toString("base64url");

export function pairingId(publicKey: Uint8Array): string {
  return `pa_${hex(sha256(ascii(LINKING_LABELS.id), publicKey))}`;
}

export function sealInfo(linkPayload: Uint8Array): Buffer {
  return Buffer.concat([ascii(LINKING_LABELS.seal), linkPayload]);
}

export type DeviceLinkRefusal = "malformed" | "version" | "purpose" | "server";

/** The linking scanner's reading of a scanned link, step by step in the spec's order. */
export async function readDeviceLink(
  text: string,
  appServer: string,
): Promise<{ refusal: DeviceLinkRefusal } | { keyHash: Buffer; server: string; tokenHash: Buffer }> {
  const refuse = (refusal: DeviceLinkRefusal) => ({ refusal });
  if (text.length > MAX_ANY_LINK_LENGTH || !text.startsWith(LINK_PREFIX)) return refuse("malformed");
  const encoded = text.slice(LINK_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return refuse("malformed");
  const bytes = Buffer.from(encoded, "base64url");
  if (bytes.toString("base64url") !== encoded || bytes.length < 1) return refuse("malformed");
  if (bytes[0] !== LINK_VERSION) return refuse("version");
  if (bytes.length < 2) return refuse("malformed");
  if (bytes[1] !== PURPOSE_DEVICE) return refuse("purpose");
  if (bytes.length < 52) return refuse("malformed");
  const serverLength = bytes.readUInt16BE(50);
  if (serverLength < 1 || serverLength > MAX_SERVER_BYTES || bytes.length !== FIXED_PAYLOAD_BYTES + serverLength) return refuse("malformed");
  const serverBytes = bytes.subarray(52, 52 + serverLength);
  if (!serverBytes.equals(ascii(appServer))) return refuse("server");
  const hash = bytes.subarray(2, 34);
  return { keyHash: Buffer.from(hash), server: serverBytes.toString("ascii"), tokenHash: Buffer.from(bytes.subarray(52 + serverLength)) };
}

async function seal(publicKey: Uint8Array, info: Uint8Array, plaintext: Uint8Array, aad: Uint8Array = new Uint8Array(0)) {
  if (aad.length) return knownAnswerSeal(info, plaintext, false, Buffer.from(aad));
  return Buffer.from(xwing().seal(publicKey, info, plaintext));
}

/** What the new device does with a sealed root: its shape, then the HPKE open. Any 32 bytes are a root, and any 32 a link secret. */
export async function openSealedRoot(
  text: string,
  codeTag: string,
  privateKey: Uint8Array,
  linkPayload: Uint8Array,
): Promise<{ root: Buffer; linkSecret: Buffer; sealed: Buffer } | { refusal: "malformed" | "authentication" }> {
  if (!SEALED_ROOT_PATTERN.test(text) || !/^[0-9a-f]{64}$/.test(codeTag)) return { refusal: "malformed" };
  const sealed = Buffer.from(text, "base64url");
  assert.equal(sealed.length, SEALED_ROOT_BYTES);
  assert.equal(sealed.toString("base64url"), text);
  if (tag(Buffer.from(linkPayload), sealed) !== codeTag) return { refusal: "authentication" };
  try {
    const plaintext = Buffer.from(xwing().open(privateKey, sealInfo(linkPayload), sealed));
    assert.equal(plaintext.length, SEALED_PLAINTEXT_BYTES);
    return { root: plaintext.subarray(0, 32), linkSecret: plaintext.subarray(32), sealed };
  } catch {
    return { refusal: "authentication" };
  }
}

/** The six digits both devices show: HMAC under the link secret's check key, over the payload and the entire sealed root. */
export function checkCode(linkSecret: Uint8Array, linkPayload: Uint8Array, sealed: Uint8Array) {
  assert.equal(sealed.length, SEALED_ROOT_BYTES);
  const input = Buffer.concat([linkPayload, sealed]);
  const mac = createHmac("sha256", derive(linkSecret, LINKING_LABELS.linkCheck)).update(input).digest();
  const number = mac.readUInt32BE(0) % 1_000_000;
  const text = String(number).padStart(6, "0");
  return { input: hex(input), hmac: hex(mac), number, text, display: `${text.slice(0, 3)} ${text.slice(3)}` };
}

/** The proof the new device registers with, and the hash of its 32 bytes the scanning device leaves in the entry. */
export function linkProof(linkSecret: Uint8Array, linkPayload: Uint8Array, sealed: Uint8Array) {
  assert.equal(sealed.length, SEALED_ROOT_BYTES);
  const proof = createHmac("sha256", derive(linkSecret, LINKING_LABELS.linkProof)).update(Buffer.concat([linkPayload, sealed])).digest();
  return { proof: hex(proof), hash: hex(sha256(proof)) };
}

export function deviceNameTag(root: Uint8Array, name: string) {
  const nameBytes = Buffer.from(name, "utf8");
  const hmacInput = Buffer.concat([len(nameBytes), nameBytes]);
  return { hmacInput, text: createHmac("sha256", derive(root, LINKING_LABELS.deviceNames)).update(hmacInput).digest("base64url") };
}

/** What an app shows for a device the server lists: its name only when the tag verifies and the name keeps the rules. */
export function shownDeviceName(root: Uint8Array, name: string | null, tag: string | null): string {
  if (name === null || tag === null) return UNNAMED_DEVICE;
  if (Buffer.byteLength(name, "utf8") > 0xffff || deviceNameTag(root, name).text !== tag) return UNNAMED_DEVICE;
  const scalars = [...name].length;
  if (scalars < 1 || scalars > MAX_DEVICE_NAME_CHARACTERS || REFUSED_IN_NAME.test(name) || SPACE_AT_AN_END.test(name)) return UNNAMED_DEVICE;
  return name;
}

// ---- The fixed inputs

const PRODUCTION = "https://briefingroom.dev";
const LOCAL = "http://localhost:3210";
const LONGEST_SERVER = `https://${"a".repeat(MAX_SERVER_BYTES - "https://".length - ".dev".length)}.dev`;

const VALID = [
  { case: "production", server: PRODUCTION, why: "The ordinary link: the default server." },
  { case: "local", server: LOCAL, why: "A local server with a port." },
  { case: "longest", server: LONGEST_SERVER, why: `The longest device link: a ${MAX_SERVER_BYTES}-byte server.` },
] as const;

function oneTimeKey(phrase: string) {
  const privateKey = phrase === "production" ? draftSeed : fixed(`one-time private key, ${phrase}`);
  return { privateKey, publicKey: publicKeyFromSeed(privateKey) };
}

export async function linkingFixture() {
  const root = Buffer.from(keysFixture().root, "hex");
  const deviceNamesKey = derive(root, LINKING_LABELS.deviceNames);

  const links = await Promise.all(
    VALID.map(async (entry) => {
      const { privateKey, publicKey } = oneTimeKey(entry.case);
      const token = deviceToken(entry.case);
      const bytes = devicePayload(publicKey, ascii(entry.server), token.hash);
      const text = linkText(bytes);
      const read = await readDeviceLink(text, entry.server);
      assert.ok(!("refusal" in read), `${entry.case}: ${JSON.stringify(read)}`);
      assert.deepEqual(read.keyHash, keyHash(publicKey));
      assert.deepEqual(read.tokenHash, token.hash);
      // The computer scanner refuses a device's code at its purpose step.
      assert.deepEqual(await readLink(text, entry.server), { refusal: "purpose" }, entry.case);
      return {
        case: entry.case,
        why: entry.why,
        oneTimeKey: { privateKey: hex(privateKey), publicKey: hex(publicKey), text: publicKey.toString("base64url") },
        codeSecret: hex(bytes.subarray(34, 50)),
        token: { text: token.text, hash: hex(token.hash) },
        server: entry.server,
        payload: hex(bytes),
        text,
        pairingId: { input: hex(Buffer.concat([ascii(LINKING_LABELS.id), publicKey])), text: pairingId(publicKey) },
        sealInfo: hex(sealInfo(bytes)),
      };
    }),
  );
  assert.equal(links.find((link) => link.case === "longest")!.text.length, MAX_DEVICE_LINK_LENGTH);

  const sealFor = async (link: (typeof links)[number], linkSecret: Buffer, sealedRoot = root) => {
    const plaintext = Buffer.concat([sealedRoot, linkSecret]);
    const sealed = await seal(Buffer.from(link.oneTimeKey.publicKey, "hex"), Buffer.from(link.sealInfo, "hex"), plaintext);
    assert.equal(sealed.length, SEALED_ROOT_BYTES);
    const text = sealed.toString("base64url");
    assert.match(text, SEALED_ROOT_PATTERN);
    const opened = await openSealedRoot(text, tag(Buffer.from(link.payload, "hex"), sealed), Buffer.from(link.oneTimeKey.privateKey, "hex"), Buffer.from(link.payload, "hex"));
    assert.ok("root" in opened && opened.root.equals(sealedRoot) && opened.linkSecret.equals(linkSecret), link.case);
    return { sealed, text, plaintext };
  };

  // keys.json's root and a link secret sealed to each link's key, and once more to the first with a check code that starts with 0.
  const seals = [];
  for (const link of links) {
    const linkSecret = fixed(`link secret, ${link.case}`);
    seals.push({ link, linkSecret, ...(await sealFor(link, linkSecret)), why: "The root and a link secret sealed to this link's key." });
  }
  const [first] = links;
  const firstPayload = Buffer.from(first.payload, "hex");
  const leadingZeroSecret = fixed("link secret, leading zero");
  for (;;) {
    const { sealed, text, plaintext } = await sealFor(first, leadingZeroSecret);
    if (checkCode(leadingZeroSecret, firstPayload, sealed).number < 100_000) {
      seals.push({ link: first, linkSecret: leadingZeroSecret, sealed, text, plaintext, why: "A seal whose check code is under 100,000, so it is shown with a leading zero." });
      break;
    }
  }
  const sealEntries = seals.map(({ link, linkSecret, sealed, text, plaintext, why }) => ({
    link: link.case,
    why,
    info: link.sealInfo,
    aad: "",
    enc: hex(sealed.subarray(0, 1120)),
    ct: hex(sealed.subarray(1120)),
    sealedRoot: text,
    codeTag: tag(Buffer.from(link.payload, "hex"), sealed),
    linkSecret: hex(linkSecret),
    plaintext: hex(plaintext),
    linkCheckKey: hex(derive(linkSecret, LINKING_LABELS.linkCheck)),
    linkProofKey: hex(derive(linkSecret, LINKING_LABELS.linkProof)),
    checkCode: checkCode(linkSecret, Buffer.from(link.payload, "hex"), sealed),
    linkProof: linkProof(linkSecret, Buffer.from(link.payload, "hex"), sealed),
  }));
  // The proof is over the check code's input, under a key of its own.
  for (const entry of sealEntries) assert.notEqual(entry.linkProof.proof, entry.checkCode.hmac);
  assert.ok(sealEntries.some((entry) => entry.checkCode.text.startsWith("0")));
  // Neither key is the root's under the same label: a holder of the root can't compute them.
  assert.notEqual(checkCode(root, firstPayload, seals[0].sealed).hmac, sealEntries[0].checkCode.hmac);
  assert.notEqual(linkProof(root, firstPayload, seals[0].sealed).hash, sealEntries[0].linkProof.hash);

  // Someone who saw the first code scans it first and seals their own root and link secret to it: the new device
  // opens them, and the six digits it shows are not the ones the person's device shows for its own seal.
  const otherRoot = fixed("someone else's root");
  const otherSecret = fixed("someone else's link secret");
  let scanFirst, scanFirstCode;
  do {
    scanFirst = await sealFor(first, otherSecret, otherRoot);
    scanFirstCode = checkCode(otherSecret, firstPayload, scanFirst.sealed);
  } while (scanFirstCode.text === sealEntries[0].checkCode.text);

  // ---- Links the linking scanner must refuse, read against PRODUCTION

  const base = oneTimeKey("refused links");
  const baseToken = deviceToken("refused links");
  const goodServer = ascii(PRODUCTION);
  const goodPayload = devicePayload(base.publicKey, goodServer, baseToken.hash);
  const goodText = linkText(goodPayload);
  const withServer = (server: string) => linkText(devicePayload(base.publicKey, ascii(server), baseToken.hash));
  const sparePayload = devicePayload(base.publicKey, ascii("https://a.example"), baseToken.hash);
  const spareText = linkText(sparePayload);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const otherSpelling = spareText.slice(0, -1) + alphabet[alphabet.indexOf(spareText.at(-1)!) ^ 1];
  assert.deepEqual(Buffer.from(otherSpelling.slice(LINK_PREFIX.length), "base64url"), sparePayload);
  const overTheCap = linkText(Buffer.concat([Buffer.from([0x02]), Buffer.alloc(1518, 0x5a)]));
  assert.ok(overTheCap.length > MAX_ANY_LINK_LENGTH);
  // 1,518 bytes are 2,024 characters with nothing left over: with the prefix, exactly the cap.
  const atTheCap = linkText(Buffer.concat([Buffer.from([0x02]), Buffer.alloc(1517, 0x5a)]));
  assert.equal(atTheCap.length, MAX_ANY_LINK_LENGTH);
  // A lone 0x02: the version is judged before anything asks for a second byte, by either scanner.
  const onlyAVersionByteOf2 = linkText(Buffer.from([0x02]));
  assert.deepEqual(await readLink(onlyAVersionByteOf2, PRODUCTION), { refusal: "version" });
  // The server's length as 0x01 0x18: 280 to a reader of two bytes, 24 (the production server's length) to one reading byte 51 alone.
  assert.equal(goodServer.length, 0x18);
  const highLengthByte = linkText(Buffer.concat([Buffer.from([LINK_VERSION, PURPOSE_DEVICE]), goodPayload.subarray(2, 50), Buffer.from([0x01, 0x18]), goodServer, baseToken.hash]));
  const computerLink = linkText(computerPayload(base.publicKey, goodServer, Buffer.from("studio-mbp", "utf8")));
  assert.ok(!("refusal" in (await readLink(computerLink, PRODUCTION))));

  const refusedLinks = ([
    { case: "https-link", text: goodText.replace(LINK_PREFIX, "https://briefingroom.dev/pair/"), refusal: "malformed", why: "An https:// link, never a pairing link." },
    { case: "scheme-in-capitals", text: goodText.replace("briefingprotocol://", "BRIEFINGPROTOCOL://"), refusal: "malformed", why: "The prefix is compared exactly." },
    { case: "old-prefix", text: "briefingroom://pair/AQIXUZkgGR4eZ2iewUk3SpOVDShGCpF5z2CQqiAFWtKbRAAYaHR0cHM6Ly9icmllZmluZ3Jvb20uZGV2Twbpg_FbU1ekmdwySZiLJqcihCAAg2bWlU5Ji9V-_HA", refusal: "malformed", why: "The production link from the X25519 protocol, with its original scheme and payload." },
    { case: "nothing-after-the-prefix", text: LINK_PREFIX, refusal: "malformed", why: "No payload." },
    { case: "padded", text: `${goodText}==`, refusal: "malformed", why: "base64url without padding." },
    { case: "white-space-around", text: ` ${goodText}\n`, refusal: "malformed", why: "Nothing is trimmed from a scanned link." },
    { case: "spare-bits-set", text: otherSpelling, refusal: "malformed", why: "The payload's bytes spelled another way: only the canonical base64url is read." },
    { case: "longer-than-any-link", text: overTheCap, refusal: "malformed", why: `Over the ${MAX_ANY_LINK_LENGTH} characters any link may have, checked before the version.` },
    { case: "version-2", text: linkText(devicePayload(base.publicKey, goodServer, baseToken.hash, 0x02)), refusal: "version", why: "A link version the app does not know." },
    {
      case: "later-version-of-exactly-2048-characters",
      text: atTheCap,
      refusal: "version",
      why: `A later version's link of exactly ${MAX_ANY_LINK_LENGTH} characters, longer than any device link of version 1: the cap is any link's, so it is read as far as its version.`,
    },
    {
      case: "version-2-and-purpose-1",
      text: linkText(devicePayload(base.publicKey, goodServer, baseToken.hash, 0x02, PURPOSE_COMPUTER)),
      refusal: "version",
      why: "A wrong version and a wrong purpose: the version is read first.",
    },
    { case: "only-a-version-byte-of-1", text: linkText(Buffer.from([0x01])), refusal: "malformed", why: "Version 1 with no purpose byte." },
    {
      case: "only-a-version-byte-of-2",
      text: onlyAVersionByteOf2,
      refusal: "version",
      why: "A one-byte payload of 0x02: a version the app does not know, whatever the payload's length, judged before a second byte is asked for.",
    },
    {
      case: "a-computers-pairing-link",
      text: computerLink,
      refusal: "purpose",
      why: "A valid link of purpose 0x01, which the computer scanner accepts: the linking scanner refuses a computer's code.",
    },
    { case: "purpose-3", text: linkText(devicePayload(base.publicKey, goodServer, baseToken.hash, 0x01, 0x03)), refusal: "purpose", why: "A purpose version 1 does not define." },
    { case: "purpose-0", text: linkText(devicePayload(base.publicKey, goodServer, baseToken.hash, 0x01, 0x00)), refusal: "purpose", why: "A purpose version 1 does not define." },
    {
      case: "purpose-2-with-a-computers-layout",
      text: linkText(Buffer.concat([Buffer.from([0x01, 0x02]), computerPayload(base.publicKey, goodServer, Buffer.from("studio-mbp", "utf8")).subarray(2)])),
      refusal: "malformed",
      why: "Purpose 0x02 followed by a name in place of the token hash: the purpose is read first, then purpose 0x02's own layout.",
    },
    { case: "cut-short-in-the-key", text: linkText(goodPayload.subarray(0, 20)), refusal: "malformed", why: "Ends inside the key hash." },
    { case: "cut-short-in-the-token-hash", text: linkText(goodPayload.subarray(0, goodPayload.length - 1)), refusal: "malformed", why: "The token hash is 31 bytes." },
    { case: "a-byte-after-the-token-hash", text: linkText(Buffer.concat([goodPayload, Buffer.from([0x00])])), refusal: "malformed", why: "Nothing may follow the token hash." },
    { case: "empty-server", text: withServer(""), refusal: "malformed", why: "A server of length 0." },
    {
      case: "server-length-with-a-high-byte",
      text: highLengthByte,
      refusal: "malformed",
      why: "The server's length is 0x01 0x18, 280 bytes, over the limit: the production server and the token hash follow, so a reader of byte 51 alone reads a valid link.",
    },
    { case: "server-over-100-bytes", text: withServer(`https://${"a".repeat(MAX_SERVER_BYTES - 11)}.dev`), refusal: "malformed", why: `A server of ${MAX_SERVER_BYTES + 1} bytes.` },
    { case: "another-server", text: withServer("https://briefingroom.example"), refusal: "server", why: "Not the server the app is configured for." },
    { case: "server-with-a-trailing-slash", text: withServer(`${PRODUCTION}/`), refusal: "server", why: "The server is an origin, compared exactly." },
    { case: "server-in-capitals", text: withServer(PRODUCTION.toUpperCase()), refusal: "server", why: "The server is compared exactly as an origin is written." },
  ] satisfies { case: string; text: string; refusal: DeviceLinkRefusal; why: string }[]).map((entry) => ({ ...entry, appServer: PRODUCTION }));

  for (const entry of refusedLinks) {
    assert.deepEqual(await readDeviceLink(entry.text, entry.appServer), { refusal: entry.refusal }, entry.case);
  }

  // ---- Seals the new device must refuse, all for the first link's one-time key and payload

  const firstPublic = Buffer.from(first.oneTimeKey.publicKey, "hex");
  const firstPrivate = Buffer.from(first.oneTimeKey.privateKey, "hex");
  const firstInfo = sealInfo(firstPayload);
  const firstTokenHash = Buffer.from(first.token.hash, "hex");
  const other = oneTimeKey("another code");
  const firstPlaintext = seals[0].plaintext;
  const tampered = async (info: Buffer, plaintext: Buffer = firstPlaintext, options: { to?: Buffer; aad?: Buffer } = {}) =>
    (await seal(options.to ?? firstPublic, info, plaintext, options.aad)).toString("base64url");
  const changed = (fields: { key?: Buffer; server?: string; tokenHash?: Buffer; version?: number; purpose?: number }) =>
    sealInfo(devicePayload(fields.key ?? firstPublic, ascii(fields.server ?? first.server), fields.tokenHash ?? firstTokenHash, fields.version, fields.purpose));

  const valid = sealEntries[0].sealedRoot;
  // The same 1200 bytes in standard base64, from a seal whose base64url has a - or _ to differ in.
  let standardBase64 = "";
  while (!standardBase64) {
    const { sealed, text } = await sealFor(first, seals[0].linkSecret);
    const standard = sealed.toString("base64").replace(/=+$/, "");
    if (standard !== text) standardBase64 = standard;
  }
  assert.equal(standardBase64.length, 1600);
  const sealedCredential = (await seal(firstPublic, firstInfo, Buffer.from(keysFixture().environments[0].credential.bytes, "hex"))).toString("base64url");
  assert.equal(sealedCredential.length, 3307);

  const refusedSeals = [
    { case: "non-contributory-encapsulation", sealedRoot: knownAnswerSeal(firstInfo, firstPlaintext, true).toString("base64url"), refusal: "authentication", why: "A low-order encapsulation with valid AEAD and code tags under the accepting computation." },
    { case: "info-for-another-server", sealedRoot: await tampered(changed({ server: LOCAL })), refusal: "authentication", why: "Sealed for another server." },
    {
      case: "info-for-another-token-hash",
      sealedRoot: await tampered(changed({ tokenHash: sha256(ascii("another token")) })),
      refusal: "authentication",
      why: "Sealed for a link whose token hash was changed: the hash the server registers is bound.",
    },
    { case: "info-of-version-2", sealedRoot: await tampered(changed({ version: 0x02 })), refusal: "authentication", why: "Sealed under link version 2." },
    { case: "info-of-purpose-1", sealedRoot: await tampered(changed({ purpose: 0x01 })), refusal: "authentication", why: "Sealed for a computer's purpose." },
    { case: "info-without-the-label", sealedRoot: await tampered(firstPayload), refusal: "authentication", why: "Sealed with info missing its label." },
    { case: "info-naming-another-key", sealedRoot: await tampered(changed({ key: other.publicKey })), refusal: "authentication", why: "Sealed to this key, with info naming another one-time key." },
    { case: "sealed-to-another-key", sealedRoot: await tampered(firstInfo, firstPlaintext, { to: other.publicKey }), refusal: "authentication", why: "Sealed to another code's key, with this code's info." },
    { case: "empty-info", sealedRoot: await tampered(Buffer.alloc(0)), refusal: "authentication", why: "Sealed with no info." },
    { case: "with-additional-data", sealedRoot: await tampered(firstInfo, firstPlaintext, { aad: Buffer.from([0x01]) }), refusal: "authentication", why: "Sealed with additional data, which is empty." },
    {
      case: "one-bit-changed-in-enc",
      sealedRoot: flipSealBit(valid, 50),
      refusal: "authentication",
      why: "One bit of the ML-KEM ciphertext in enc changed. ML-KEM's implicit rejection gives a different shared secret.",
    },
    {
      case: "one-bit-changed-in-ciphertext",
      sealedRoot: flipSealBit(valid, 1120),
      refusal: "authentication",
      why: "The encapsulation is intact, but one bit of the first AEAD ciphertext byte changed. The code tag covers the changed seal.",
    },
    {
      case: "the-root-alone",
      sealedRoot: await tampered(firstInfo, root),
      refusal: "malformed",
      why: "The root with no link secret: 1168 bytes, 1558 characters.",
    },
    { case: "a-63-byte-plaintext", sealedRoot: await tampered(firstInfo, firstPlaintext.subarray(0, 63)), refusal: "malformed", why: "1199 bytes: 1599 characters." },
    {
      case: "a-65-byte-plaintext",
      sealedRoot: await tampered(firstInfo, Buffer.concat([firstPlaintext, Buffer.from([0x00])])),
      refusal: "malformed",
      why: "1201 bytes: 1602 characters.",
    },
    { case: "a-sealed-credential", sealedRoot: sealedCredential, refusal: "malformed", why: "A computer's sealed credential to the same key and info: 3307 characters." },
    { case: "one-character-short", sealedRoot: valid.slice(0, -1), refusal: "malformed", why: "1599 characters." },
    { case: "one-character-long", sealedRoot: `${valid}A`, refusal: "malformed", why: "1601 characters." },
    { case: "padded", sealedRoot: `${valid}=`, refusal: "malformed", why: "base64url without padding." },
    { case: "standard-base64", sealedRoot: standardBase64, refusal: "malformed", why: "A valid seal's 1200 bytes in standard base64: + and / are not base64url." },
    { case: "tag-for-another-secret", sealedRoot: valid, refusal: "authentication", why: "The server cannot authenticate its seal without the code secret." },
    { case: "tag-for-another-payload", sealedRoot: valid, refusal: "authentication", why: "The tag covers the full payload." },
    { case: "tag-last-bit-changed", sealedRoot: valid, refusal: "authentication", why: "Only the last bit of the code tag differs from the valid tag." },
    { case: "tag-wrong-shape", sealedRoot: valid, refusal: "malformed", why: "The tag must be 64 lowercase hex characters." },
  ].map(entry => ({ ...entry, codeTag: refusedSealTag(entry.case, firstPayload, entry.sealedRoot) }));
  for (const entry of refusedSeals) {
    assert.deepEqual(await openSealedRoot(entry.sealedRoot, entry.codeTag, firstPrivate, firstPayload), { refusal: entry.refusal }, entry.case);
  }

  // ---- Tokens and proofs the server refuses when it registers a device

  // Each is presented, with seals[0]'s right proof, to an entry whose token hash is `entryTokenHash`. The first three are refused
  // for their spelling, by an entry holding the hash of their own text; the last for its hash, though it is spelled canonically.
  const firstToken = first.token.text;
  const respelled = (flip: number) => firstToken.slice(0, -1) + alphabet[alphabet.indexOf(firstToken.at(-1)!) ^ flip];
  const ownHash = (text: string) => hex(sha256(ascii(text)));
  const refusedTokens = [
    { case: "spare-bit-set", text: respelled(1), why: "The first link's token with the lower spare bit of its last character set: the same 32 bytes, spelled another way." },
    { case: "second-spare-bit-set", text: respelled(2), why: "The first link's token with only the higher spare bit of its last character set." },
    { case: "an-environments-token", text: `bpa_${firstToken.slice(4)}`, why: "An environment's token, bpa_, not a phone token." },
  ].map((entry) => ({ ...entry, hash: ownHash(entry.text), entryTokenHash: ownHash(entry.text) }));
  for (const entry of refusedTokens) {
    assert.doesNotMatch(entry.text, PHONE_TOKEN_PATTERN, entry.case);
    assert.equal(entry.text.length, firstToken.length, entry.case);
  }
  const anotherLinksToken = links[1].token.text;
  assert.match(anotherLinksToken, PHONE_TOKEN_PATTERN);
  refusedTokens.push({
    case: "another-links-token",
    text: anotherLinksToken,
    why: "The second link's token, spelled canonically, presented to the first link's entry: its hash is not the entry's, so a server that checks the spelling and not the hash accepts it.",
    hash: ownHash(anotherLinksToken),
    entryTokenHash: first.token.hash,
  });
  assert.deepEqual(Buffer.from(refusedTokens[0].text.slice(4), "base64url"), Buffer.from(firstToken.slice(4), "base64url"));
  assert.deepEqual(Buffer.from(refusedTokens[1].text.slice(4), "base64url"), Buffer.from(firstToken.slice(4), "base64url"));

  // Each is presented for the first seal's entry, whose proof hash is seals[0].linkProof.hash.
  const firstProof = sealEntries[0].linkProof;
  const refusedProofs = [
    { case: "in-uppercase", proof: firstProof.proof.toUpperCase(), why: "The right proof in uppercase hex: the proof is 64 lowercase hex characters." },
    { case: "in-base64url", proof: Buffer.from(firstProof.proof, "hex").toString("base64url"), why: "The right proof's 32 bytes in base64url." },
    { case: "the-proof-hash", proof: firstProof.hash, why: "The entry's proof hash itself: its own hash is not the entry's." },
    { case: "the-check-codes-mac", proof: sealEntries[0].checkCode.hmac, why: "HMAC over the same bytes under the link check key: the proof has a key of its own." },
    {
      case: "someone-elses-seal",
      proof: linkProof(otherSecret, firstPayload, scanFirst.sealed).proof,
      why: "The proof for scanFirst's seal, under its link secret: right for an entry written with that seal, not for this one.",
    },
    {
      case: "under-the-root",
      proof: linkProof(root, firstPayload, seals[0].sealed).proof,
      why: "HMAC over the right bytes under a key derived from the inbox's root with the link proof label: what a removed device, which keeps the root, could make.",
    },
  ];
  for (const entry of refusedProofs) {
    const accepted = /^[0-9a-f]{64}$/.test(entry.proof) && hex(sha256(Buffer.from(entry.proof, "hex"))) === firstProof.hash;
    assert.ok(!accepted, entry.case);
  }

  // ---- Device names

  const nameEntry = (name: string, why: string) => {
    const tag = deviceNameTag(root, name);
    return { name, why, hmacInput: hex(tag.hmacInput), nameTag: tag.text, shown: shownDeviceName(root, name, tag.text) };
  };
  const deviceNames = [
    nameEntry("iPhone", "An ordinary name."),
    nameEntry("Zoë’s iPad 🚀", "A name whose bytes, UTF-16 units and scalars all differ."),
    nameEntry("🚀".repeat(MAX_DEVICE_NAME_CHARACTERS), `The longest name: ${MAX_DEVICE_NAME_CHARACTERS} scalars, 160 bytes.`),
  ];
  for (const entry of deviceNames) assert.equal(entry.shown, entry.name);
  const firstTag = deviceNames[0].nameTag;
  const otherTagSpelling = firstTag.slice(0, -1) + alphabet[alphabet.indexOf(firstTag.at(-1)!) ^ 1];
  assert.deepEqual(Buffer.from(otherTagSpelling, "base64url"), Buffer.from(firstTag, "base64url"));
  const environmentNamesKey = Buffer.from(keysFixture().inbox.namesKey.value, "hex");
  const underTheEnvironmentKey = createHmac("sha256", environmentNamesKey).update(Buffer.from(deviceNames[0].hmacInput, "hex")).digest("base64url");

  // Names an app neither sets nor shows: each tag here verifies, and the app still shows "Unnamed device".
  const refusedDeviceNames = [
    nameEntry("", "No scalars."),
    nameEntry("a".repeat(MAX_DEVICE_NAME_CHARACTERS + 1), `${MAX_DEVICE_NAME_CHARACTERS + 1} scalars.`),
    nameEntry("iPhone\n", "A control character (Cc), at the end: nothing is trimmed before the check."),
    nameEntry("i\u200bPhone", "U+200B (Cf)."),
    nameEntry("Zoë’s 👩\u200d💻", "An emoji joined with U+200D (Cf)."),
    nameEntry("\u202eenohPi", "U+202E (Cf) reverses how the rest is drawn."),
    nameEntry("i\u00adPad", "U+00AD, the soft hyphen (Cf)."),
    nameEntry("i\u2028Pad", "U+2028 (Zl)."),
    nameEntry("i\u2029Pad", "U+2029 (Zp)."),
    nameEntry(" ", "One space: the showing app trims nothing, so it is one scalar, and a space (Zs) is neither first nor last."),
    nameEntry(" iPad ", "A space at either end: refused, not trimmed."),
    nameEntry("iPad\u00a0", "A no-break space (Zs) at the end: every Zs counts, not only the ASCII space."),
  ];
  for (const entry of refusedDeviceNames) assert.equal(entry.shown, UNNAMED_DEVICE, entry.why);

  const unverifiedDeviceNames = [
    { name: "iPhone", nameTag: otherTagSpelling, why: "The tag's 32 bytes in another spelling (a spare bit of the last character set): tags are compared as text." },
    { name: "iPad", nameTag: firstTag, why: "The tag of another name (iPhone)." },
    { name: "iPhone", nameTag: underTheEnvironmentKey, why: "The same input under the environment names key: a device name's tag is under a key of its own." },
    { name: "iPhone", nameTag: null, why: "No tag: a device that has not named itself yet." },
    { name: null, nameTag: null, why: "No name and no tag." },
  ].map((entry) => ({ ...entry, shown: shownDeviceName(root, entry.name, entry.nameTag) }));
  for (const entry of unverifiedDeviceNames) assert.equal(entry.shown, UNNAMED_DEVICE, entry.why);

  return {
    about: "Device linking. Fresh X-Wing seals of the root and link secret, their code tags, six-digit checks and registration proofs are bound to the whole link payload. Known-answer vectors also cover refused keys and seals, competing scans, device names and registration proofs.",
    root: hex(root),
    labels: LINKING_LABELS,
    keys: {
      deviceNamesKey: { info: LINKING_LABELS.deviceNames, value: hex(deviceNamesKey) },
    },
    maxAnyLinkLength: MAX_ANY_LINK_LENGTH,
    maxDeviceLinkLength: MAX_DEVICE_LINK_LENGTH,
    links,
    seals: sealEntries,
    scanFirst: {
      link: first.case,
      why: "Someone else's root and link secret sealed to the first link's key: it opens, and the new device's check code is not the person's device's (seals[0]).",
      root: hex(otherRoot),
      linkSecret: hex(otherSecret),
      codeTag: tag(firstPayload, scanFirst.sealed),
      sealedRoot: scanFirst.text,
      plaintext: hex(scanFirst.plaintext),
      checkCode: scanFirstCode,
      linkProof: linkProof(otherSecret, firstPayload, scanFirst.sealed),
    },
    refusedKeys: refusedKeys(),
    refusedLinks,
    refusedSeals: refusedSeals.map((entry) => ({ ...entry, link: first.case })),
    refusedTokens: refusedTokens.map((entry) => ({ ...entry, link: first.case, seal: 0 })),
    refusedProofs: refusedProofs.map((entry) => ({ ...entry, seal: 0 })),
    unnamedDevice: UNNAMED_DEVICE,
    deviceNames,
    refusedDeviceNames,
    unverifiedDeviceNames,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(OUT, JSON.stringify(await linkingFixture(), null, 2) + "\n");
  console.log(`Wrote ${OUT}`);
}
