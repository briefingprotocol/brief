#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
case "${1:-}" in
  "") mkdir -p rust/dist; output=(--mount "type=bind,src=$PWD/rust/dist,dst=/src/rust/dist") ;;
  --check) output=() ;;
  *) echo "usage: $0 [--check]" >&2; exit 2 ;;
esac
# Build from stdin so the checkout (and its credentials) never enters the image context.
builder="$(docker build --platform linux/amd64 --quiet - < rust/scripts/builder.Dockerfile)"
docker run --rm --platform linux/amd64 \
  --mount "type=bind,src=$PWD/rust,dst=/src/rust,readonly" \
  ${output[@]+"${output[@]}"} "$builder" ./build-wasm.sh "$@"
