#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

check() {
  local arch="$1" image="$2"
  docker run --rm --platform "linux/$arch" \
    --mount "type=bind,src=$PWD/rust,dst=/src/rust,readonly" \
    --mount "type=bind,src=$PWD/vectors/crypto,dst=/src/vectors/crypto,readonly" \
    "$image" node /src/rust/scripts/check-node.mjs
}
# Use each platform's manifest; Docker's classic image store can only associate a
# multiarch index digest with one of its platforms at a time.
check amd64 node:22-bookworm-slim@sha256:43aeff40f4afc22e83f7589a2f37e111cff5ca84529571f1c8415bcc5fcc21b2
check amd64 node:24-bookworm-slim@sha256:8e12e31d005d7c14673383bdc64449a483168ec397230792c493fce5c28013e8
check arm64 node:22-bookworm-slim@sha256:f71fb9ca71b1b47d4d1a009af78147ed6cdc74f9c7cfc36cbde78ff985169051
check arm64 node:24-bookworm-slim@sha256:93da562578f137588e8f1c01684c502b82637e2b914c98e70f8fd623499d156e
