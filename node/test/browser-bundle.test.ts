// The modules the README says a web page can run (In a browser) bundle for a browser, so none of
// them, nor anything they import, reaches for a file, a terminal or a process. And run as a page
// runs them, unbundled by build.mjs, they have no version to name in a User-Agent and send none.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { relayHeaders } from "../src/api.ts";

const MODULES = ["pairing.ts", "send.ts", "welcome.ts", "wait.ts", "api.ts", "crypto.ts"];

test("the modules a web page runs bundle for a browser", async () => {
  const result = await build({
    entryPoints: MODULES.map((name) => new URL(`../src/${name}`, import.meta.url).pathname),
    bundle: true,
    platform: "browser",
    conditions: ["browser"],
    format: "esm",
    write: false,
    outdir: "unused",
    logLevel: "silent",
  }).catch((error: { errors: { text: string }[] }) => error);
  assert.deepEqual(result.errors.map((error) => error.text), []);
});

test("the sources unbundled name no CLI in a request", () => {
  assert.equal("User-Agent" in relayHeaders(), false);
});
