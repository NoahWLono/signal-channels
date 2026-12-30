#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Extract Dependencies/rust-sources.tar.gz into build/ before running.
set -euo pipefail
cd "$(dirname "$0")/../engine"
root="$(cd .. && pwd)"
out="$root/build/engine-offline"
dest="$root/build/offline-pkg"
# Avoid leaking machine-specific paths in Wasm panic sites.
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$root=/channels"
cargo build --locked --offline --target wasm32-unknown-unknown --target-dir "$out" \
  --config ../build/cargo-vendor-current.toml --release -j "${JOBS:-2}"
wasm-bindgen --target web --out-name sender --out-dir "$dest" \
  "$out/wasm32-unknown-unknown/release/channels_engine.wasm"
if [ "$#" = 0 ]; then
  for name in sender.js sender.d.ts sender_bg.wasm sender_bg.wasm.d.ts; do
    cmp -- "pkg/$name" "$dest/$name"
  done
  echo "All four engine artifacts match."
fi
