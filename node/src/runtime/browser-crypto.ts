// What crypto.ts imports as `#crypto` in a browser build (package.json, imports): the few functions
// of node:crypto it uses, on @noble/hashes and @noble/ciphers, with Node's behaviour where crypto.ts
// relies on it. Web Crypto can't stand in: its digests and ciphers are async, and crypto.ts is not.
// The committed vectors run against this file too (npm run test:browser). Needs a global Buffer
// (browser-buffer.ts).
import { gcm } from "@noble/ciphers/aes.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";

type Data = string | Uint8Array;
type Hash = ReturnType<typeof sha256.create>;

const ascii = new TextEncoder();

// Only the encodings crypto.ts passes: ASCII labels and ids, which UTF-8 encodes the same.
function bytesOf(data: Data, encoding?: "ascii" | "utf8"): Uint8Array {
  if (typeof data !== "string") return data;
  if (encoding !== undefined && encoding !== "ascii" && encoding !== "utf8") throw new TypeError(`Unsupported encoding: ${encoding}`);
  return ascii.encode(data);
}

function onlySha256(algorithm: string): void {
  if (algorithm !== "sha256") throw new TypeError(`Unsupported digest: ${algorithm}`);
}

class Digest {
  private readonly hash: Hash;

  constructor(hash: Hash) {
    this.hash = hash;
  }

  update(data: Data, encoding?: "ascii" | "utf8"): this {
    this.hash.update(bytesOf(data, encoding));
    return this;
  }

  digest(): Buffer;
  digest(encoding: "hex"): string;
  digest(encoding?: "hex"): Buffer | string {
    const bytes = Buffer.from(this.hash.digest());
    return encoding === "hex" ? bytes.toString("hex") : bytes;
  }
}

export function createHash(algorithm: "sha256"): Digest {
  onlySha256(algorithm);
  return new Digest(sha256.create());
}

export function createHmac(algorithm: "sha256", key: Uint8Array): Digest {
  onlySha256(algorithm);
  return new Digest(hmac.create(sha256, key) as unknown as Hash);
}

/** As Node's: an ArrayBuffer of `length` bytes. */
export function hkdfSync(digest: "sha256", key: Uint8Array, salt: Uint8Array, info: Data, length: number): ArrayBuffer {
  onlySha256(digest);
  return new Uint8Array(hkdf(sha256, key, salt, bytesOf(info), length)).buffer;
}

export function randomBytes(size: number): Buffer {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(size)));
}

/** A whole number from 0 up to `max`, uniformly: values past the last whole multiple of `max` are drawn again. */
export function randomInt(max: number): number {
  if (!Number.isSafeInteger(max) || max < 1 || max > 2 ** 32) throw new RangeError("randomInt takes a max from 1 to 2^32.");
  const limit = 2 ** 32 - (2 ** 32 % max);
  const word = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(word);
    if (word[0] < limit) return word[0] % max;
  }
}

/** As Node's: a RangeError when the lengths differ, and otherwise no early exit. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) throw new RangeError("Input buffers must have the same byte length");
  let difference = 0;
  for (let i = 0; i < a.byteLength; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

// AES-256-GCM with a 12-byte nonce and a 16-byte tag, the one cipher crypto.ts uses. The bytes are
// gathered and encrypted or decrypted whole at final(), so update() gives nothing and a decryption
// gives no plaintext before its tag has verified.
function checkGcm(algorithm: string, key: Uint8Array, iv: Uint8Array, options?: { authTagLength?: number }): void {
  if (algorithm !== "aes-256-gcm" || key.byteLength !== 32 || iv.byteLength !== 12 || (options?.authTagLength ?? 16) !== 16) {
    throw new TypeError("Only AES-256-GCM with a 12-byte nonce and a 16-byte tag is supported.");
  }
}

class GcmCipher {
  private aad: Uint8Array = new Uint8Array(0);
  private readonly chunks: Uint8Array[] = [];
  private tag: Buffer | undefined;
  private readonly key: Uint8Array;
  private readonly iv: Uint8Array;

  constructor(key: Uint8Array, iv: Uint8Array) {
    this.key = key;
    this.iv = iv;
  }

  setAAD(aad: Uint8Array): this {
    this.aad = aad;
    return this;
  }

  update(data: Uint8Array): Buffer {
    this.chunks.push(data);
    return Buffer.alloc(0);
  }

  final(): Buffer {
    const sealed = gcm(this.key, this.iv, this.aad).encrypt(Buffer.concat(this.chunks));
    this.tag = Buffer.from(sealed.subarray(sealed.length - 16));
    return Buffer.from(sealed.subarray(0, sealed.length - 16));
  }

  getAuthTag(): Buffer {
    if (!this.tag) throw new Error("The tag is known only after final().");
    return this.tag;
  }
}

class GcmDecipher {
  private aad: Uint8Array = new Uint8Array(0);
  private readonly chunks: Uint8Array[] = [];
  private tag: Uint8Array | undefined;
  private readonly key: Uint8Array;
  private readonly iv: Uint8Array;

  constructor(key: Uint8Array, iv: Uint8Array) {
    this.key = key;
    this.iv = iv;
  }

  setAAD(aad: Uint8Array): this {
    this.aad = aad;
    return this;
  }

  setAuthTag(tag: Uint8Array): this {
    if (tag.byteLength !== 16) throw new TypeError("The tag must be 16 bytes.");
    this.tag = tag;
    return this;
  }

  update(data: Uint8Array): Buffer {
    this.chunks.push(data);
    return Buffer.alloc(0);
  }

  /** Throws, as Node's does, when the tag doesn't verify. */
  final(): Buffer {
    if (!this.tag) throw new Error("Unsupported state or unable to authenticate data");
    try {
      return Buffer.from(gcm(this.key, this.iv, this.aad).decrypt(Buffer.concat([...this.chunks, this.tag])));
    } catch {
      throw new Error("Unsupported state or unable to authenticate data");
    }
  }
}

export function createCipheriv(algorithm: "aes-256-gcm", key: Uint8Array, iv: Uint8Array, options?: { authTagLength?: number }): GcmCipher {
  checkGcm(algorithm, key, iv, options);
  return new GcmCipher(key, iv);
}

export function createDecipheriv(algorithm: "aes-256-gcm", key: Uint8Array, iv: Uint8Array, options?: { authTagLength?: number }): GcmDecipher {
  checkGcm(algorithm, key, iv, options);
  return new GcmDecipher(key, iv);
}
