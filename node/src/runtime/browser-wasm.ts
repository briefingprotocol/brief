// What xwing.ts imports as `#wasm` in a browser build (package.json, imports). A browser compiles
// WebAssembly of this size only asynchronously, so the page awaits `prepareCore` (browser.ts) before
// anything encrypts, and the core is ready by the time xwing() is first called.
import * as core from "../../../rust/dist/briefingprotocol.mjs";

let ready = false;

/**
 * Compiles and starts the core. Without a source, the module beside the core's JavaScript, which a
 * bundler serves as an asset; a test outside a browser passes the bytes.
 */
export async function prepareCore(source?: { module_or_path: Uint8Array | URL }): Promise<void> {
  await core.default(source);
  ready = true;
}

export function loadCore(): void {
  if (!ready) throw new Error("The X-Wing core isn't ready: await prepareCore() first.");
}
