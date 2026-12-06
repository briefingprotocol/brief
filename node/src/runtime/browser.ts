// What a page awaits before it loads the code it shares with the CLI (pairing.ts, welcome.ts, wait.ts,
// api.ts): a global Buffer, and the X-Wing core compiled. A browser compiles WebAssembly of the core's
// size only asynchronously, so xwing() can't load it on first use as it does under Node. The page
// builds with the `browser` condition (package.json, imports), which gives it browser-crypto.ts and
// browser-wasm.ts.
import { installBuffer } from "./browser-buffer.ts";
import { prepareCore } from "./browser-wasm.ts";

export async function prepareBrowser(): Promise<void> {
  installBuffer();
  await prepareCore();
}
