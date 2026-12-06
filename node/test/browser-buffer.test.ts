// The Buffer a browser gets (src/runtime/browser-buffer.ts) against Node's: the encodings the shared
// code uses, and crypto.ts's credentials, links and records made and read with it as the global.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";
import { PolyfillBuffer as BrowserBuffer } from "../src/runtime/browser-buffer.ts";
import { makeCredential, newKeyId, newRoot, newServerToken } from "../src/crypto-device.ts";
import { formatCredential, openOwnBrief, pairingLink, pairingPayload, parseCredential, sealBrief } from "../src/crypto.ts";

const NodeBuffer = Buffer;
const same = (browser: Uint8Array, node: Uint8Array) => assert.equal(NodeBuffer.from(browser).toString("hex"), NodeBuffer.from(node).toString("hex"));

// Runs `body` with the browser's Buffer as the global, as a page has it.
async function asInBrowser<T>(body: () => T | Promise<T>): Promise<T> {
  globalThis.Buffer = BrowserBuffer as unknown as typeof Buffer;
  try {
    return await body();
  } finally {
    globalThis.Buffer = NodeBuffer;
  }
}

describe("the browser's Buffer", () => {
  test("writes and reads base64url as Node's does, at every length and offset", () => {
    for (let length = 0; length < 70; length++) {
      const bytes = randomBytes(length);
      const text = bytes.toString("base64url");
      assert.equal(BrowserBuffer.from(bytes).toString("base64url"), text);
      same(BrowserBuffer.from(text, "base64url"), bytes);
      if (length > 4) assert.equal(BrowserBuffer.from(bytes).toString("base64url", 2, length - 1), bytes.toString("base64url", 2, length - 1));
    }
    // Every character of the alphabet, the two Node's base64 doesn't have among them.
    const all = NodeBuffer.from(Array.from({ length: 48 }, (_, i) => (i * 21) & 0xff));
    assert.equal(BrowserBuffer.from(all).toString("base64url"), all.toString("base64url"));
  });

  test("keeps the encodings it had", () => {
    const bytes = randomBytes(40);
    for (const encoding of ["hex", "base64", "latin1"] as const) assert.equal(BrowserBuffer.from(bytes).toString(encoding), bytes.toString(encoding));
    same(BrowserBuffer.from("briefingprotocol/v1/pairing/seal", "ascii"), NodeBuffer.from("briefingprotocol/v1/pairing/seal", "ascii"));
    same(BrowserBuffer.from("ΟΣ name", "utf8"), NodeBuffer.from("ΟΣ name", "utf8"));
  });

  test("carries crypto.ts's credentials, links and records as Node's does", async () => {
    const credential = makeCredential(newRoot(), newKeyId(), newServerToken());
    const text = formatCredential(credential);
    const payload = pairingPayload(randomBytes(32), randomBytes(16), "http://localhost:8080", "browser demo");

    const browser = await asInBrowser(async () => {
      const parsed = parseCredential(text);
      const record = await sealBrief(parsed, "br_abcdefghij0123456789", { spec: 1, title: "t" });
      return {
        text: formatCredential(parsed),
        token: parsed.serverToken,
        link: pairingLink(payload),
        opened: openOwnBrief(parsed, "br_abcdefghij0123456789", record).toString("utf8"),
        isBrowserBuffer: record instanceof BrowserBuffer,
      };
    });
    assert.equal(browser.text, text);
    assert.equal(browser.token, credential.serverToken);
    assert.equal(browser.link, pairingLink(payload));
    assert.equal(browser.opened, JSON.stringify({ spec: 1, title: "t" }));
    assert.ok(browser.isBrowserBuffer);
  });
});
