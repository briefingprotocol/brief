// The source checkout reads the pinned module. esbuild embeds those same bytes in the single-file CLI.
import { readFileSync } from "node:fs";
import * as core from "../../rust/dist/briefingprotocol.mjs";

declare const BUNDLED_WASM: string;
let initialized = false;

export function xwing() {
  if (!initialized) {
    const bytes = typeof BUNDLED_WASM === "string"
      ? Buffer.from(BUNDLED_WASM, "base64")
      : readFileSync(new URL("../../rust/dist/briefingprotocol_bg.wasm", import.meta.url));
    core.initSync({ module: bytes });
    initialized = true;
  }
  return core;
}
