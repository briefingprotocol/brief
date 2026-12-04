FROM rust:1.92.0-bookworm@sha256:e90e846de4124376164ddfbaab4b0774c7bdeef5e738866295e5a90a34a307a2
RUN rustup target add wasm32-unknown-unknown
# This is wasm-bindgen's published, statically linked Linux x86-64 binary.
RUN curl -fsSLo /tmp/wasm-bindgen.tar.gz https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/wasm-bindgen-0.2.130-x86_64-unknown-linux-musl.tar.gz \
 && echo '9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f  /tmp/wasm-bindgen.tar.gz' | sha256sum -c - \
 && tar -C /usr/local/bin -xzf /tmp/wasm-bindgen.tar.gz --strip-components=1 wasm-bindgen-0.2.130-x86_64-unknown-linux-musl/wasm-bindgen
RUN rustup component add rust-src
ENV CARGO_TARGET_DIR=/tmp/target
WORKDIR /src/rust
