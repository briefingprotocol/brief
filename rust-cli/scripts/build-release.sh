#!/usr/bin/env bash
# Builds the release binaries of the native brief CLI from the sources committed at HEAD (never the
# working tree) and prints the SHA-256 of each, in the format of a release's SHA256SUMS.
#
#   scripts/build-release.sh [--out-dir DIR] [TARGET...]
#
# TARGET is x86_64-unknown-linux-musl or aarch64-unknown-linux-musl (the default: both), or
# aarch64-apple-darwin or x86_64-apple-darwin. Binaries are written to DIR (default
# target/release-dist) as brief-<TARGET>.
#
# A Linux target builds with Docker in the pinned Rust image for its architecture, from a fresh copy
# of the commit at fixed paths, so the bytes depend only on the commit: not on the checkout's path,
# the user, the time or the host. Another architecture runs emulated, which is slower but makes the
# same bytes. A macOS target builds with this Mac's Rust 1.92.0 and Xcode, in a clean environment
# at fixed paths under /private/tmp, with a toolchain without rust-src; it matches only a build with
# the same Xcode.
set -euo pipefail
cd "$(dirname "$0")/../.."

die() {
  echo "build-release: $*" >&2
  exit 1
}
out=rust-cli/target/release-dist
targets=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --out-dir) [[ $# -ge 2 ]] || die "usage: $0 [--out-dir DIR] [TARGET...]"; out="$2"; shift 2 ;;
    -*) die "usage: $0 [--out-dir DIR] [TARGET...]" ;;
    *) targets+=("$1"); shift ;;
  esac
done
[[ ${#targets[@]} -gt 0 ]] || targets=(x86_64-unknown-linux-musl aarch64-unknown-linux-musl)
mkdir -p "$out"
out="$(cd "$out" && pwd -P)"

# The full hash: an abbreviated one is as long as the clone needs, which differs between clones.
commit="$(git rev-parse HEAD)"
if [[ -n "$(git status --porcelain -- .)" ]]; then
  echo "build-release: uncommitted changes are not built; building $commit" >&2
fi
# This directory's tree at HEAD: brief/ here, the repository's root once published. From the top,
# because in a subdirectory git archive keeps only the paths under it, read inside the tree given.
prefix="$(git rev-parse --show-prefix)"
top="$(git rev-parse --show-toplevel)"
source_tree() { git -C "$top" archive --format=tar "HEAD:$prefix"; }

linux() {
  local target="$1" platform="$2" image="$3"
  # The archive arrives on stdin and the binary leaves on stdout; the build's output goes to stderr.
  source_tree | docker run --rm -i --platform "$platform" --env BRIEF_BUILD_COMMIT="$commit" "$image" \
    bash -c 'set -euo pipefail
      mkdir /src && tar -x -C /src
      rustup target add "$1" >&2
      cd /src/rust-cli
      # ring compiles C, with the image'"'"'s gcc for this architecture: from the C library it uses
      # only memcpy and the like, whose declarations are the same for musl, which Rust links in.
      export "CC_${1//-/_}=gcc"
      cargo build --release --locked --target "$1" >&2
      cat "target/$1/release/brief"' bash "$target" > "$out/brief-$target.partial"
  chmod 755 "$out/brief-$target.partial"
  mv "$out/brief-$target.partial" "$out/brief-$target"
}

# The same paths on every Mac, as in the container: the paths of the sources, of the crates and of
# what build scripts generate reach the binary, and remapping them with RUSTFLAGS would not do,
# because Cargo hashes RUSTFLAGS into every symbol.
work=/private/tmp/brief-release
macos() {
  local target="$1"
  [[ "$(uname -s)" == Darwin ]] || die "$target builds only on macOS"
  [[ "$(rustc +1.92.0 --version)" == "rustc 1.92.0 "* ]] || die "install Rust 1.92.0: rustup toolchain install 1.92.0 --profile minimal --target $target"
  # With rust-src, which rust-analyzer installs, rustc writes the path of its copy of the standard
  # library's sources, under the builder's home, into the binary instead of /rustc/<hash>/. The
  # release runner's toolchain has the minimal profile, without it.
  local components
  components="$(rustup component list --installed --toolchain 1.92.0)"
  if grep -qx rust-src <<< "$components"; then
    die "Rust 1.92.0 has rust-src, which puts paths under your home into the binary. Build with a
toolchain without it, kept apart from your own, for example:
  export RUSTUP_HOME=\"\$HOME/.rustup-release\"
  rustup toolchain install 1.92.0 --profile minimal --target $target
and run this script again in that shell."
  fi
  mkdir "$work" 2> /dev/null || die "$work exists: another build is running, or remove what an interrupted one left"
  trap 'rm -r -f "$work"' EXIT
  mkdir "$work/src"
  source_tree | tar -x -C "$work/src"
  # A clean environment too, as in the container: RUSTFLAGS, CFLAGS, MACOSX_DEPLOYMENT_TARGET and
  # the like change the bytes. DEVELOPER_DIR, if set, picks the Xcode.
  (
    cd "$work/src/rust-cli"
    env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" ${RUSTUP_HOME:+RUSTUP_HOME="$RUSTUP_HOME"} \
      ${DEVELOPER_DIR:+DEVELOPER_DIR="$DEVELOPER_DIR"} \
      BRIEF_BUILD_COMMIT="$commit" CARGO_HOME="$work/cargo" CARGO_TARGET_DIR="$work/target" \
      cargo +1.92.0 build --release --locked --target "$target" >&2
  )
  cp "$work/target/$target/release/brief" "$out/brief-$target"
  rm -r -f "$work"
  trap - EXIT
}

for target in "${targets[@]}"; do
  case "$target" in
    # rust:1.92.0-bookworm, its manifest for each platform: Docker's classic image store can
    # associate a multi-platform index digest with only one of its platforms at a time.
    x86_64-unknown-linux-musl)
      linux "$target" linux/amd64 rust:1.92.0-bookworm@sha256:5c38a9e735664861e84ce6918e98ce7f05dbac210230d45381bcf870b2d58083 ;;
    aarch64-unknown-linux-musl)
      linux "$target" linux/arm64 rust:1.92.0-bookworm@sha256:6f4766a622f58f6c7d2d75d424caf0505ba1135a09baed69c9c27a1bebe0358c ;;
    aarch64-apple-darwin | x86_64-apple-darwin) macos "$target" ;;
    *) die "unknown target $target" ;;
  esac
done
cd "$out"
for target in "${targets[@]}"; do shasum -a 256 "brief-$target"; done
