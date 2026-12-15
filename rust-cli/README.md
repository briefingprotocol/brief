# Native brief CLI

The Rust implementation of the [Briefing Protocol client spec](../spec/clients.md) builds a native `brief` executable for Linux and macOS. It uses the same configuration and relay as the [Node CLI](../node/README.md). The executable runs without Node.js or Swift.

## Build and run

Use Rust 1.92 or later. From crates.io, with the dependencies the release was tested with:

```sh
cargo install --locked briefingprotocol-cli
brief --help
```

Or from a clone, in this directory: `cargo install --locked --path .`

Run `brief pair` in your terminal to scan a code or paste a credential from the app. In a cloud environment, set `BRIEFING_TOKEN` to the environment credential. The remaining commands and configuration are described in `brief --help` and `brief <command> --help`. Set `BRIEFING_API_URL` when working with a development relay. The native CLI is versioned on its own, so `brief --version` prints its version, not the Node CLI's. What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

`brief` never updates itself. Once a day at most, `brief when` and `brief --version` read crates.io's index in the background (never the Briefing Room server) for a newer release of `briefingprotocol-cli`. Once there is one, `brief when` tells the agent to let you know, not to update it itself, once a day at most (at once for an even newer one), and `brief --version` says so on stderr every time. It names `cargo install --locked briefingprotocol-cli`, or however you installed it. Then `brief install --user` updates your copy of the skill if it changed. There is no check where `BRIEFING_TOKEN` is set. Set `"updateCheck"` in `~/.config/briefingroom/config.json`, or `BRIEFING_UPDATE_CHECK` over it, to change how often: whole seconds, or a number with `s`, `m`, `h` or `d` (`12h`, `7d`), from 1 hour up to 365 days, or `off` (or `0`). The Node CLI's [node/docs/harness.md](../node/docs/harness.md), "A newer version", has the details, which this CLI shares.

## Verify

From this directory:

```sh
cargo test --locked
cargo build --locked
npm --prefix ../node ci
npm --prefix ../node run build
node --test tests/interop.mjs
```

The Rust tests consume the published vectors in [vectors](../vectors), including credentials, records and refusal cases, QR pairing, records sealed by the iOS app, and plaintext validation. The interop test runs the Rust and Node executables against the same local relay and uses the Node test phone to scan, decrypt and answer briefs. Set `RUST_BRIEF_BIN` to test another native build.

Wire encoding and key derivation live in `src/crypto.rs`. The CLI calls the [Rust HPKE core](../rust) for X-Wing and embeds the shared agent skill for `brief install`. The relay sees the same requests from both CLI implementations.

## Release binaries

A tag `rust-cli-v<version>` makes a [GitHub release](https://github.com/briefingprotocol/brief/releases) with binaries for Linux (x86-64 and arm64, statically linked against musl, so they run on any distribution) and macOS (Apple silicon and Intel), and their `SHA256SUMS`. The workflow `.github/workflows/rust-cli-release.yml` builds them with `scripts/build-release.sh`, and `brief --version` names the commit they were built from.

To check that a downloaded binary was built by that workflow for its release tag, with the [GitHub CLI](https://cli.github.com), logged in (`gh auth login`; it needs a login even for a public repository):

```sh
gh attestation verify brief-x86_64-unknown-linux-musl --repo briefingprotocol/brief \
  --signer-workflow briefingprotocol/brief/.github/workflows/rust-cli-release.yml \
  --source-ref refs/tags/rust-cli-v<version>
```

To check that a Linux binary is exactly what the tagged source makes, rebuild it, with git and Docker (one with the other architecture's emulation for the other target), and compare the hash with the release's `SHA256SUMS`:

```sh
git clone https://github.com/briefingprotocol/brief && cd brief
git checkout rust-cli-v<version>
rust-cli/scripts/build-release.sh x86_64-unknown-linux-musl aarch64-unknown-linux-musl
```

What this guarantees:

- The attestation proves a binary with that SHA-256 was made by the workflow `.github/workflows/rust-cli-release.yml` of `briefingprotocol/brief` in a run for the tag `rust-cli-v<version>`, and names the commit and the run. Without `--signer-workflow` and `--source-ref`, the command would accept an attestation from any workflow of the repository, run on any branch or tag. It says nothing about whether that source is safe, and it trusts GitHub's runners and signing.
- A Linux rebuild needs neither: the script builds the commit (never uncommitted changes) in a Rust 1.92.0 image pinned by digest, with `Cargo.lock`'s exact dependencies, at fixed paths inside the container, so the same commit gives the same bytes on any machine, for any user, at any time. It still downloads the image, the crates and the musl standard library. The image's digest and the crates' checksums are pinned in this repository; the musl standard library is checked by `rustup` against the Rust 1.92.0 release manifest, which it fetches from rust-lang.org.
- The macOS binaries are attested but not reproducible in general: they are compiled and linked with the host's Xcode and SDK. The script builds them in a clean environment at fixed paths, with a Rust toolchain without the `rust-src` component (which would write the path of the builder's home into the binary), so no path of the checkout or the home reaches them, and builds with the same Xcode should match whoever runs them; the release notes name the Xcode the runner used. A rebuild with another Xcode gives other bytes, and no rebuild has yet been compared with a runner's.

## crates.io

The same tag publishes the CLI to crates.io as `briefingprotocol-cli`, and the [Rust HPKE core](../rust) it depends on as `briefingprotocol` when its version is new, from the same workflow, with crates.io trusted publishing. `scripts/package-crates.sh` packages and tests both as they are published. The skill, the vectors and the licence are symlinks into the repository, which `cargo package` turns into files.

`cargo install --locked` compiles on your computer the sources crates.io holds, with the dependencies their `Cargo.lock` pins by checksum, the core included. What that proves, compared with the release binaries:

- No binary from anyone else runs, but nothing proves those sources are the tagged commit's. crates.io records the repository, commit and workflow run that published each version (`https://crates.io/api/v1/crates/briefingprotocol-cli/<version>`, `trustpub_data`), but that is crates.io's word, not a signed attestation, and `brief --version` names the commit the crate says it was packaged from. To check the sources, compare the downloaded crate (`~/.cargo/registry/src/*/briefingprotocol-cli-<version>/`) with `rust-cli/` at the tag, following its symlinks (`diff -r` does). Expected differences: `Cargo.toml` is cargo's normalized one and `Cargo.toml.orig` the original; `.cargo_vcs_info.json` names the commit; `.cargo-ok` is cargo's mark that it unpacked the crate; in `Cargo.lock`, `briefingprotocol` has a crates.io `source` and `checksum`; and the files the `include` list in `Cargo.toml` leaves out are missing, such as `scripts/`, `tests/interop.mjs` and `vectors/briefs/`. Anything else is a mismatch.
- Your binary will not match the release binaries byte for byte: they are built at fixed paths with Rust 1.92.0 and their own flags. For a binary that matches, rebuild with `scripts/build-release.sh` as above.
- Without `--locked`, cargo picks the newest compatible dependencies, which the release was not tested with.
