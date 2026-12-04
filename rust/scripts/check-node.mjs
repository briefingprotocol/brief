import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock } from "node:test";
import { check_public_key, initSync, open, seal, xwing_public_key } from "../dist/briefingprotocol.mjs";

const read = path => readFileSync(new URL(path, import.meta.url));
const bytes = hex => Buffer.from(hex, "hex");
const fixture = JSON.parse(read("../../vectors/crypto/xwing-kem.json"));
const binary = read("../dist/briefingprotocol_bg.wasm");
const start = performance.now();
const module = new WebAssembly.Module(binary);
initSync({ module });
const elapsed = performance.now() - start;

assert.deepEqual(WebAssembly.Module.imports(module).map(i => i.name).sort(), [
  "__wbg_getRandomValues_8b6f1f663e6f188d",
  "__wbindgen_generic_0000000000000001",
  "__wbindgen_init_externref_table",
]);
for (const vector of fixture.draft) {
  const pk = xwing_public_key(bytes(vector.seed));
  assert.equal(Buffer.from(pk).toString("hex"), vector.pk);
  assert.equal(check_public_key(pk), true);
}
const seed = bytes(fixture.draft[0].seed);
const pk = xwing_public_key(seed);
const info = bytes(fixture.info);
const plaintext = bytes(fixture.plaintext);
const isErrorString = error => typeof error === "string" && error.length > 0;
assert.throws(() => xwing_public_key(new Uint8Array(31)), isErrorString);
assert.equal(fixture.publicKeys.length, 19);
for (const key of fixture.publicKeys) {
  const recipient = bytes(key.pk);
  assert.equal(check_public_key(recipient), key.accepted, key.name);
  if (key.coreSeal === true) {
    assert.equal(seal(recipient, info, plaintext).length, 1120 + plaintext.length + 16, key.name);
  } else {
    assert.equal(key.coreSeal, false, key.name);
    assert.throws(() => seal(recipient, info, plaintext), isErrorString, key.name);
  }
}
const openFixture = hex => Buffer.from(open(seed, info, bytes(hex)));
for (const hex of [fixture.interop.coreSeal, fixture.interop.cryptoKitSeal]) {
  assert.deepEqual(openFixture(hex), plaintext);
}
for (const vector of [...fixture.lowOrder, ...fixture.acceptedNoncanonical]) {
  assert.equal(typeof vector.cryptoKitOpen, "boolean", vector.name);
  const sealed = bytes(vector.sealed);
  assert.equal(sealed.length, 1120 + plaintext.length + 16, vector.name);
  if (vector.cryptoKitOpen) {
    assert.deepEqual(Buffer.from(open(seed, info, sealed)), plaintext, vector.name);
  } else {
    assert.throws(() => open(seed, info, sealed), isErrorString, vector.name);
  }
}
assert.deepEqual(Buffer.from(open(seed, info, seal(pk, info, plaintext))), plaintext);

// A broken host RNG must propagate all the way through the generated glue.
const hostRng = mock.method(crypto, "getRandomValues", () => {
  throw new Error("entropy unavailable");
});
try {
  assert.throws(() => seal(pk, info, plaintext), error => error === "host entropy unavailable");
  assert.equal(hostRng.mock.callCount(), 1);
} finally {
  hostRng.mock.restore();
}
assert.deepEqual(Buffer.from(open(seed, info, seal(pk, info, plaintext))), plaintext);
console.log(`PASS Node ${process.version} ${process.platform}/${process.arch}, ${binary.length} bytes, synchronous compile + init ${elapsed.toFixed(2)} ms`);
