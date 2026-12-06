// Node's Buffer for a browser: the `buffer` package, which the code shared with the CLI uses as Node's,
// with the one encoding it lacks and that code uses, base64url (credentials, links, seals, tokens).
// test/browser-buffer.test.ts holds it to Node's own.
import { Buffer as Polyfill } from "buffer/index.js";

type BufferClass = typeof Polyfill;
type Encoding = Parameters<BufferClass["from"]>[1];

const toBase64 = (text: string) => text.replace(/-/g, "+").replace(/_/g, "/");
const toBase64url = (text: string) => text.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function knowsBase64url(B: BufferClass): boolean {
  try {
    return B.from([0xfb, 0xff]).toString("base64url" as Encoding) === "-_8";
  } catch {
    return false;
  }
}

/** Teaches a copy of the `buffer` package base64url, in place; one that knows it already is left alone. */
export function addBase64url(B: BufferClass): BufferClass {
  if (knowsBase64url(B)) return B;
  const from = B.from;
  B.from = function (this: unknown, value: unknown, encodingOrOffset?: unknown, length?: unknown) {
    if (typeof value === "string" && encodingOrOffset === "base64url") return from.call(this, toBase64(value), "base64");
    return (from as (...args: unknown[]) => Polyfill).call(this, value, encodingOrOffset, length);
  } as BufferClass["from"];
  const toString = B.prototype.toString;
  B.prototype.toString = function (this: Polyfill, encoding?: string, start?: number, end?: number) {
    if (encoding === "base64url") return toBase64url(toString.call(this, "base64", start, end));
    return toString.call(this, encoding as Encoding, start, end);
  };
  return B;
}

export const PolyfillBuffer = addBase64url(Polyfill);

/**
 * Gives the shared code a Buffer that knows base64url. A bundler that supplies Node's globals (Next's
 * does) has already given that code, and this module, a copy of the `buffer` package as a free
 * `Buffer`: that copy is taught base64url in place. Otherwise this module's copy becomes the global.
 */
export function installBuffer(): void {
  if (typeof Buffer === "function") addBase64url(Buffer as unknown as BufferClass);
  else (globalThis as unknown as { Buffer: BufferClass }).Buffer = PolyfillBuffer;
}
