// Test inputs only. Production takes the code secret from the system RNG.
import { createCipheriv, createHash, createHmac, hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { xwing } from "../src/xwing.ts";

const vectors = JSON.parse(readFileSync(new URL("../../vectors/crypto/xwing-kem.json", import.meta.url), "utf8"));
export const draftSeed = Buffer.from(vectors.draft[0].seed, "hex");
export const publicKeyFromSeed = (seed: Buffer) => Buffer.from(xwing().xwing_public_key(seed));
export const keyHash = (key: Uint8Array) => createHash("sha256").update("briefingprotocol/v1/pairing/id").update(key).digest();
export const codeSecret = (key: Uint8Array, purpose: number) =>
  createHash("sha256").update("fixture code secret").update(Buffer.from([purpose])).update(key).digest().subarray(0, 16);

export function tag(payload: Buffer, sealed: Buffer) {
  const key = hkdfSync("sha256", payload.subarray(34, 50), Buffer.alloc(0), "briefingprotocol/v1/pairing/code", 32);
  return createHmac("sha256", Buffer.from(key)).update(payload).update(sealed).digest("hex");
}

export function refusedSealTag(caseName: string, linkPayload: Buffer, seal: string): string {
  if (caseName === "tag-wrong-shape") return "F".repeat(64);
  const payload = Buffer.from(linkPayload);
  if (caseName === "tag-for-another-secret") payload[34] ^= 1;
  if (caseName === "tag-for-another-payload") payload[payload.length - 1] ^= 1;
  const codeTag = tag(payload, Buffer.from(seal, "base64url"));
  if (caseName !== "tag-last-bit-changed") return codeTag;
  const bytes = Buffer.from(codeTag, "hex");
  bytes[bytes.length - 1] ^= 1;
  return bytes.toString("hex");
}

export function flipSealBit(text: string, offset: number): string {
  const sealed = Buffer.from(text, "base64url");
  sealed[offset] ^= 1;
  return sealed.toString("base64url");
}

export function refusedKeys() {
  const first = Buffer.from(vectors.draft[0].pk, "hex");
  const key = first.toString("base64url");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const noncanonical = key.slice(0, -1) + alphabet[alphabet.indexOf(key.at(-1)!) ^ 1];
  return [
    { case: "noncanonical", key: noncanonical, keyHash: keyHash(first).toString("hex"), phase: "read", why: "The key has spare bits set." },
    { case: "different-hash", key, keyHash: keyHash(Buffer.alloc(1216)).toString("hex"), phase: "read", why: "A well-formed key for another code." },
    ...vectors.publicKeys.filter((v: { cryptoKitSeal: boolean }) => !v.cryptoKitSeal).map((v: { name: string; pk: string }) => {
      const bytes = Buffer.from(v.pk, "hex");
      return { case: v.name, key: bytes.toString("base64url"), keyHash: keyHash(bytes).toString("hex"),
        phase: bytes.length === 1216 ? "seal" : "read", why: "One-time recipient key verdict: " + v.name };
    }),
  ].map(entry => ({ ...entry, refusal: "key" }));
}

// Reuse the known-answer KEM outputs of xwing-kem.json with the pairing transcript. This mirrors the crate's
// fixture_seal and lets the tag authenticate a complete seal even for the rejected encapsulation.
export function knownAnswerSeal(info: Uint8Array, plaintext: Uint8Array, lowOrder: boolean, aad = Buffer.alloc(0)): Buffer {
  const vector = lowOrder ? vectors.lowOrder[0] : vectors.draft[0];
  return sealWithSharedSecret(vector, info, plaintext, aad);
}

export function sealWithSharedSecret(vector: { ct: string; ss: string }, info: Uint8Array, plaintext: Uint8Array, aad = Buffer.alloc(0)): Buffer {
  const suite = Buffer.concat([Buffer.from("HPKE-v1HPKE"), Buffer.from([0x64, 0x7a, 0, 1, 0, 2])]);
  const extract = (salt: Buffer, label: string, input: Uint8Array) => createHmac("sha256", salt).update(suite).update(label).update(input).digest();
  const empty = Buffer.alloc(0);
  const context = Buffer.concat([Buffer.from([0]), extract(empty, "psk_id_hash", empty), extract(empty, "info_hash", info)]);
  const secret = extract(Buffer.from(vector.ss, "hex"), "secret", empty);
  const expand = (label: string, length: number) => createHmac("sha256", secret)
    .update(Buffer.from([0, length])).update(suite).update(label).update(context).update(Buffer.from([1])).digest().subarray(0, length);
  const cipher = createCipheriv("aes-256-gcm", expand("key", 32), expand("base_nonce", 12));
  cipher.setAAD(aad);
  return Buffer.concat([Buffer.from(vector.ct, "hex"), cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}
