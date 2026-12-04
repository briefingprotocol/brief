# Briefing Protocol HPKE core

The crate `briefingprotocol`, the one cryptographic core of the Briefing Protocol's clients. The Node CLI in [`node/`](https://github.com/briefingprotocol/brief/tree/main/node) bundles its WebAssembly build from [`rust/dist/`](https://github.com/briefingprotocol/brief/tree/main/rust/dist); native builds for other languages come later.

This crate seals and opens one message per HPKE context using X-Wing, HKDF-SHA256 and AES-256-GCM in base mode. Callers supply the exact `info` bytes. Additional authenticated data is empty.

| Function | Byte interface |
|---|---|
| `xwing_public_key(seed)` | Derive a 1,216-byte public key from a 32-byte X-Wing private seed. |
| `check_public_key(bytes)` | Return the result of the library's public-key import. It checks the length and the ML-KEM encapsulation key. |
| `seal(public_key, info, plaintext)` | Return the 1,120-byte encapsulation followed by ciphertext and the 16-byte GCM tag. Each call draws fresh host entropy. |
| `open(seed, info, sealed)` | Authenticate and recover the plaintext, or fail. |

The wasm loader accepts and returns `Uint8Array` for bytes. Every failure from `xwing_public_key`, `seal` or `open` throws a JavaScript string containing the reason. Native callers receive the same string in `Err(String)`. Before each seal, the core reads 32 bytes from the host to seed a fresh ChaCha20 RNG for HPKE. If the read fails, `seal` reports `"host entropy unavailable"`. Callers can retry the same module once host entropy is available again.

## Build and verify

The build scripts, `dist/`, the tests and the vectors live in the [repository](https://github.com/briefingprotocol/brief/tree/main/rust), not in the published crate, which carries only the Rust sources, `Cargo.lock`, the licence and the notices. Run these from a clone's `rust/` directory, with rustup, Docker, Python 3 and Node 22, 24 or 26. Rustup installs the pinned toolchain, wasm target and `rust-src` component used to generate the licence notices. The pinned Linux builder produces the committed wasm and generated ES module loader. The check independently rebuilds and compares both files and their SHA-256 manifest.

```sh
cargo test --locked
./scripts/build-linux.sh --check
node scripts/check-node.mjs
./scripts/check-node-linux.sh
```

To regenerate `dist/` after a source change, run `./scripts/build-linux.sh`. Node can load those bytes synchronously.

```js
import { readFileSync } from 'node:fs';
import { initSync, xwing_public_key } from './dist/briefingprotocol.mjs';

const module = readFileSync(new URL('./dist/briefingprotocol_bg.wasm', import.meta.url));
initSync({ module });
const publicKey = xwing_public_key(new Uint8Array(32)); // Public example seed.
```

For a native-host build comparison, install the matching wasm-bindgen CLI, build to a temporary directory, and compare manifests. On the tested macOS host the wasm digest differs from Linux. Both hosts produced the same loader. The Linux Node matrix uses the committed bytes for all four runs.

```sh
cargo +stable install --locked --version 0.2.130 wasm-bindgen-cli
native_dir="$(mktemp -d)"
./build-wasm.sh --out-dir "$native_dir"
diff dist/SHA256SUMS "$native_dir/SHA256SUMS"
```

```sh
cargo +stable install --locked --version 0.23.0 cargo-audit
cargo audit
rustup component add rust-src
python3 scripts/notices.py > THIRD-PARTY-NOTICES.txt
```

The notices cover the wasm target's normal dependencies, including the BearSSL code adapted by `polyval`, and the pinned Rust toolchain's standard library, allocator and `compiler_builtins` implementation of `memcmp`. Regenerate them when the dependencies or toolchain change. The iOS app's tests check the same vectors with CryptoKit.

## Fixtures

The draft keys, encapsulations and shared secrets come from Appendix C. The generator uses the first draft key and encapsulation as the control for its test-only HPKE key schedule. Both Rust variants check the seven low-order encodings from the pinned curve library, their seven high-bit twins and three accepted noncanonical encodings. The recipient-key cases record import and seal verdicts for the core and CryptoKit. To refresh the derived fields after a fixture change, run the generator and then rerun the Rust, wasm and CryptoKit tests.

```sh
cargo test --locked --test xwing generate_fixture -- --ignored
cargo test --locked
```

## Reference KEM comparisons

The Rust and CryptoKit suites read the [shared fixture](https://github.com/briefingprotocol/brief/blob/main/vectors/crypto/xwing-kem.json). The optional probes below print raw decapsulation verdicts for two additional libraries. Each verifies the ordinary Appendix C control first. Run from a clone's `rust/` directory. They install their dependencies in a temporary directory and are independent of the CLI.

```sh
core_dir="$PWD"
probe_dir="$(mktemp -d)"
npm install --prefix "$probe_dir" --no-save @hpke/hybridkem-x-wing@0.7.1 @hpke/common@1.13.0 mlkem@2.7.2
(cd "$probe_dir" && node "$core_dir/tests/reference/hpke-js.cjs")
python3 -m venv "$probe_dir/venv"
"$probe_dir/venv/bin/python" -m pip install pycryptodome==4.7.0
"$probe_dir/venv/bin/python" tests/reference/pycryptodome.py
```

## License

Copyright 2026 Fresko Digital LLC. Apache-2.0; see [LICENSE](https://github.com/briefingprotocol/brief/blob/main/rust/LICENSE). The dependencies' licences are in `THIRD-PARTY-NOTICES.txt`.
