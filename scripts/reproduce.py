#!/usr/bin/env python3
"""Compare release artifacts against an independent offline rebuild in a second tree."""

import hashlib
import json
import platform
import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
other = Path(sys.argv[1]).resolve()
if other == root:
    raise ValueError("Provide a separate checkout or extraction")
matches = {}


def compare(name, current, rebuilt):
    if current.samefile(rebuilt):
        raise ValueError("Both paths refer to the same artifact")
    data = current.read_bytes()
    if not data or data != rebuilt.read_bytes():
        raise ValueError("Rebuild differs for " + name)
    matches[name] = hashlib.sha256(data).hexdigest()


for file in ("sender.d.ts", "sender.js", "sender_bg.wasm", "sender_bg.wasm.d.ts"):
    compare(file, root / "engine/pkg" / file, other / "build/offline-pkg" / file)
exe = "channels-issuer.exe" if sys.platform == "win32" else "channels-issuer"
target = Path("native/target/release") / exe
compare(exe, root / target, other / target)
tools = {
    name: subprocess.check_output([name, "--version"], text=True).strip()
    for name in ("rustc", "wasm-bindgen", "protoc")
}
print(
    json.dumps(
        {
            "platform": platform.system() + " " + platform.machine(),
            "toolchain": tools,
            "byteIdentical": True,
            "sha256": matches,
            "scope": "Two builds in separate directories on one host, using the same offline dependency archive and toolchain. This comparison covers the generated WebAssembly, bindings, type declarations and native helper.",
        },
        indent=2,
    )
)
