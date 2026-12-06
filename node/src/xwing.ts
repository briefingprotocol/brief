// The Rust core's X-Wing, loaded on first use: from the file or the bundle under Node, and in a
// browser once the page has prepared it (package.json, imports, `#wasm`).
import * as core from "../../rust/dist/briefingprotocol.mjs";
import { loadCore } from "#wasm";

let initialized = false;

export function xwing() {
  if (!initialized) {
    loadCore(core);
    initialized = true;
  }
  return core;
}
