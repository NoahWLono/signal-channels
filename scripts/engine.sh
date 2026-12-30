#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../engine"
cargo build --release --target wasm32-unknown-unknown --locked
wasm-bindgen --target web --out-name sender --out-dir pkg target/wasm32-unknown-unknown/release/channels_engine.wasm
