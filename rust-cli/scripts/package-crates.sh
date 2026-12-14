#!/usr/bin/env bash
# Packages what a release publishes to crates.io, as cargo publish would: the HPKE core
# briefingprotocol (rust/) and this CLI, briefingprotocol-cli, whose .crate it then builds and tests
# on its own. Like cargo publish, it refuses uncommitted changes in either.
#
#   scripts/package-crates.sh [--release]
#
# The CLI depends on the core's exact version from crates.io, which a release may not have
# published yet, so the CLI is packaged and tested against rust/ in its place: the sources the
# core's .crate holds.
#
# With --release, it also stops if crates.io already has the core's version with other sources than
# these, because the CLI from crates.io would then build with other code than its binaries: bump
# the version in rust/Cargo.toml. The release publishes the core only when crates.io lacks it.
# ci.yml runs it with --release on every pull request and every push to main, which stops such a
# change before a tag can release it.
set -euo pipefail
cd "$(dirname "$0")/../.."

die() {
  echo "package-crates: $*" >&2
  exit 1
}
release=no
case "${1:-}" in
  --release) release=yes ;;
  "") ;;
  *) die "usage: $0 [--release]" ;;
esac

version() { sed -n 's/^version = "\(.*\)"$/\1/p' "$1/Cargo.toml" | head -n 1; }
core="$(version rust)"
cli="$(version rust-cli)"
work="$(mktemp -d)"
trap 'rm -r -f "$work"' EXIT

# rust/'s rust-toolchain.toml picks its toolchain; the CLI's is the release builds' 1.92.0.
(cd rust && cargo package --locked)
patch="patch.crates-io.briefingprotocol.path='$PWD/rust'"
(cd rust-cli && cargo +1.92.0 package --locked --config "$patch")
tar -xzf "rust-cli/target/package/briefingprotocol-cli-$cli.crate" -C "$work"
(
  cd "$work/briefingprotocol-cli-$cli"
  CARGO_TARGET_DIR="$work/target" cargo +1.92.0 test --locked --config "$patch"
)

[[ $release == yes ]] || exit 0
# This runs on every pull request, so a passing crates.io error is retried rather than failing it:
# timeouts, refused connections, 408, 429 and 5xx, but not a 404, which is crates.io's answer.
fetch() {
  curl -sSf --retry 3 --retry-connrefused \
    -A "briefingprotocol release (https://github.com/briefingprotocol/brief)" "$@"
}
fetch -o "$work/index" https://index.crates.io/br/ie/briefingprotocol ||
  die "could not read briefingprotocol from the crates.io index"
checksum="$(jq -r --arg version "$core" 'select(.vers == $version) | .cksum' "$work/index")"
[[ -n "$checksum" ]] || exit 0
fetch -o "$work/published.crate" \
  "https://static.crates.io/crates/briefingprotocol/briefingprotocol-$core.crate"
[[ "$(shasum -a 256 "$work/published.crate" | cut -d ' ' -f 1)" == "$checksum" ]] ||
  die "the briefingprotocol $core downloaded does not match the index's checksum"
mkdir "$work/published" "$work/local"
tar -xzf "$work/published.crate" -C "$work/published"
tar -xzf "rust/target/package/briefingprotocol-$core.crate" -C "$work/local"
# Only what the CLI compiles of the core must match: not the commit each was packaged from, nor
# Cargo.toml, which another cargo may normalize differently from the same Cargo.toml.orig, nor the
# files nothing compiles, so a pull request that only touches those needs no new version. A crate
# that depends on a library ignores its Cargo.lock.
diff -r -x .cargo_vcs_info.json -x Cargo.toml -x Cargo.lock -x README.md -x LICENSE \
  -x THIRD-PARTY-NOTICES.txt "$work/published" "$work/local" ||
  die "crates.io has other sources under briefingprotocol $core; bump the version in rust/Cargo.toml"
