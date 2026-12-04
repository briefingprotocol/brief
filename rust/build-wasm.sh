#!/usr/bin/env bash
set -euo pipefail
if [[ $# == 2 && $1 == --out-dir ]]; then
  mkdir -p "$2"
  destination="$(cd "$2" && pwd -P)"
elif [[ $# == 0 || ( $# == 1 && $1 == --check ) ]]; then
  destination=dist
else
  echo "usage: $0 [--check | --out-dir DIR]" >&2
  exit 2
fi
cd "$(dirname "$0")"

if [[ "$(wasm-bindgen --version)" != 'wasm-bindgen 0.2.130' ]]; then
  echo 'Install wasm-bindgen-cli 0.2.130 (see rust/README.md).' >&2
  exit 1
fi
target=wasm32-unknown-unknown
# Panics in dependencies can carry the absolute path to a source file.
repo="$(cd .. && pwd -P)"
cargo_home="$(cd "${CARGO_HOME:-$HOME/.cargo}" && pwd -P)"
sysroot="$(rustc --print sysroot)"
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$repo=/src"$'\x1f'"--remap-path-prefix=$cargo_home=/cargo"$'\x1f'"--remap-path-prefix=$sysroot=/toolchain"
# All outputs must use the same target directory even when the caller overrides Cargo config.
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
cargo build --lib --locked --release --target "$target"

out="$(mktemp -d)"
wasm-bindgen --target web --no-typescript --out-dir "$out" \
  "$CARGO_TARGET_DIR/$target/release/briefingprotocol.wasm"
mv "$out/briefingprotocol.js" "$out/briefingprotocol.mjs"
files=(briefingprotocol.mjs briefingprotocol_bg.wasm)
(cd "$out" && shasum -a 256 "${files[@]}" > SHA256SUMS)
if [[ "${1:-}" == --check ]]; then
  for file in "${files[@]}" SHA256SUMS; do cmp "$out/$file" "$destination/$file"; done
else
  mkdir -p "$destination"
  for file in "${files[@]}" SHA256SUMS; do cp "$out/$file" "$destination/$file"; done
fi
cat "$out/SHA256SUMS"
