#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Build an optional local credential process for this gateway platform.
set -euo pipefail
cd "$(dirname "$0")/../native"
root="$(cd .. && pwd)"
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$root=/channels"
args=()
if [ -f ../build/cargo-vendor-current.toml ]; then
    args=(--offline --config ../build/cargo-vendor-current.toml)
fi
cargo build --release --locked -j "${JOBS:-2}" "${args[@]}"

