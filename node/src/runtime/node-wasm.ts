// What xwing.ts imports as `#wasm` under Node (package.json, imports): the Rust core's WebAssembly,
// read when first needed. The source checkout reads the pinned module; esbuild embeds those same
// bytes in the single-file CLI.
import { readFileSync } from "node:fs";
import type * as Core from "../../../rust/dist/briefingprotocol.mjs";

declare const BUNDLED_WASM: string;

export function loadCore(core: typeof Core): void {
  const bytes = typeof BUNDLED_WASM === "string"
    ? Buffer.from(BUNDLED_WASM, "base64")
    : readFileSync(new URL("../../../rust/dist/briefingprotocol_bg.wasm", import.meta.url));
  core.initSync({ module: bytes });
}
