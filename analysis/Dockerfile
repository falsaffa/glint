# Tests the analysis and compiles it to WebAssembly, always with the same
# compiler, so nobody needs to install Rust. scripts/build-analysis.sh runs it.
# The three parts run at once, and the file only comes out if all of them pass.
FROM rust:1.100.1-slim AS source
RUN rustup target add wasm32-unknown-unknown && rustup component add clippy rustfmt
WORKDIR /analysis
COPY Cargo.toml Cargo.lock rustfmt.toml ./
RUN mkdir src && touch src/lib.rs && cargo fetch --locked
COPY src src
COPY tests tests
COPY examples examples

FROM source AS lint
RUN cargo fmt --check && cargo clippy --locked --all-targets -- --deny warnings && touch /passed

FROM source AS test
RUN cargo test --locked --release && touch /passed

FROM source AS compile
RUN cargo build --locked --release --lib --target wasm32-unknown-unknown

FROM scratch
COPY --from=lint /passed /lint
COPY --from=test /passed /test
COPY --from=compile /analysis/target/wasm32-unknown-unknown/release/glint_analysis.wasm /analysis.wasm
