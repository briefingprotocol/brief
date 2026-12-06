// Preloaded with `node --conditions=browser` (npm run test:browser), so a test file runs against the
// code a browser build gets: crypto.ts on runtime/browser-crypto.ts, and the X-Wing core prepared as
// a page prepares it (runtime/browser-wasm.ts). Buffer stays Node's; test/browser-buffer.test.ts
// holds the browser's to it.
import assert from "node:assert/strict";
import * as nodeCrypto from "node:crypto";
import { readFileSync } from "node:fs";
import * as shared from "#crypto";
import { prepareCore } from "../src/runtime/browser-wasm.ts";

assert.notEqual(shared.createHash, nodeCrypto.createHash, "Run with --conditions=browser, so #crypto is the browser's.");
await prepareCore({ module_or_path: readFileSync(new URL("../../rust/dist/briefingprotocol_bg.wasm", import.meta.url)) });
