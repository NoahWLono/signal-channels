#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The official runtime stays intact. Review the project before launching.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")" && pwd)
test -f "$root/App/main.js" || { echo "Launch this file in the extracted Desktop directory." >&2; exit 1; }
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    platform=linux-x64
    expected=3cd5f5ac6fceb1a79f4ec6c581ae533f254303836680a9a4144a1fafe889a9e3
    exe=electron
    ;;
  Linux-aarch64|Linux-arm64)
    platform=linux-arm64
    expected=a210f761cc141ddf817c4990c67bbef1c159f4bccc7e4137e65511128738e1b0
    exe=electron
    ;;
  Darwin-x86_64)
    platform=darwin-x64
    expected=e04599b69bab34a497562412bd193d325c8083a6bd55d59cabfe95426220777f
    exe=Electron.app/Contents/MacOS/Electron
    ;;
  Darwin-arm64)
    platform=darwin-arm64
    expected=1eab22e1101e3e3ef23e8a6972a9cf8c10c8e3b0d20609256ab6e6d96166db31
    exe=Electron.app/Contents/MacOS/Electron
    ;;
  *) echo "Supply Electron 45.8.0 for this platform and run it with the App directory." >&2; exit 1;;
esac
archive="$root/Runtimes/electron-v45.8.0-$platform.zip"
if ! test -f "$archive"; then
  echo "Use the full review archive, or supply Electron 45.8.0 for the App directory." >&2
  exit 1
fi
if command -v sha256sum >/dev/null; then
  digest=$(sha256sum <"$archive" | awk '{print $1}')
else
  digest=$(shasum -a 256 <"$archive" | awk '{print $1}')
fi
if [[ "$digest" != "$expected" ]]; then
  echo "Electron checksum mismatch. Stopping." >&2
  exit 1
fi
work=$(mktemp -d "$root/.review-XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
if [[ "$platform" == darwin-* ]]; then
  ditto -x -k "$archive" "$work"
else
  unzip -q "$archive" -d "$work"
fi
unset ELECTRON_RUN_AS_NODE ELECTRON_DISABLE_SANDBOX NODE_OPTIONS
"$work/$exe" "$root/App"
