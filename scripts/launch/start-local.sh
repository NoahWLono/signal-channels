#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Local review server only. Never downloads software or opens an external URL.
set -euo pipefail
umask 077
unset NODE_OPTIONS REQUIRE_EXISTING_LEDGER
root=$(cd "$(dirname "$0")" && pwd)
if ! test -f "$root/Service/server.mjs"; then
  echo "Run this launcher from an extracted Channels handoff root." >&2
  exit 1
fi
if command -v node >/dev/null && node -e 'let [major,minor]=process.versions.node.split(".").map(Number);process.exit(major===24&&minor>=14?0:1)'; then
  runtime=$(command -v node)
else
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64)
      name=node-v24.22.3-linux-x64
      archive="$root/Runtimes/Node/$name.tar.xz"
      expected=4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb
      ;;
    Linux-aarch64|Linux-arm64)
      name=node-v24.22.3-linux-arm64
      archive="$root/Runtimes/Node/$name.tar.xz"
      expected=6e51a2ada00f0011cc266f65d98922b403d7ad88f809ca2aa615a5fe1ce6e86c
      ;;
    Darwin-x86_64)
      name=node-v24.22.3-darwin-x64
      archive="$root/Runtimes/Node/$name.tar.gz"
      expected=977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7
      ;;
    Darwin-arm64)
      name=node-v24.22.3-darwin-arm64
      archive="$root/Runtimes/Node/$name.tar.gz"
      expected=ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd
      ;;
    *) echo "Install Node 24.14 or later in the 24.x line." >&2; exit 1;;
  esac
  if ! test -f "$archive"; then
    echo "Install Node 24.14+ within 24.x or use the full archive." >&2
    exit 1
  fi
  if command -v sha256sum >/dev/null; then
    checksum=$(sha256sum <"$archive" | awk '{print $1}')
  else
    checksum=$(shasum -a 256 <"$archive" | awk '{print $1}')
  fi
  if [[ "$checksum" != "$expected" ]]; then
    echo "Node runtime checksum mismatch. Stopping." >&2
    exit 1
  fi
  work=$(mktemp -d "$root/.runtime-XXXXXXXX")
  trap 'rm -r -- "$work"' EXIT
  tar -xf "$archive" -C "$work" "$name/bin/node"
  runtime="$work/$name/bin/node"
fi
cd "$root/Service"
unset LOOPBACK_PROXY GATEWAY_URL LEDGER_URL CHANNEL_NATIVE_ISSUER RELAY_URL
export MODE=local BIND=127.0.0.1 PORT=4317 WORKERS=1 CHANNEL_DATA="$root/Local-data"
printf '%s\n' 'After startup open http://127.0.0.1:4317/ in separate profiles. Press Ctrl+C to stop.' 'Never share the Local-data directory.'
"$runtime" server.mjs
