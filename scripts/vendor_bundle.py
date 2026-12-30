#!/usr/bin/env python3
"""Create an offline Rust source archive from the exact versioned Cargo vendor tree."""

import json
import os
import subprocess
import tomllib
from hashlib import sha256
from pathlib import Path

root = Path(__file__).resolve().parents[1]
build = root / "build"
inputs = build / "vendor-current"
config = build / "cargo-vendor-current.toml"
records = {}
for name in ("engine", "native"):
    with (root / name / "Cargo.lock").open("rb") as f:
        for dep in tomllib.load(f)["package"]:
            if "source" in dep:
                key = dep["name"] + "-" + dep["version"]
                if key in records:
                    assert records[key] == dep.get("checksum")
                records[key] = dep.get("checksum")
assert not config.is_symlink()
with config.open("rb") as f:
    assert tomllib.load(f)["source"]["vendored-sources"]["directory"] == "build/vendor-current"
assert {p.name for p in inputs.iterdir()} == set(records)
for name, checksum in records.items():
    path = inputs / name
    assert path.is_dir() and not path.is_symlink()
    checks = json.loads((path / ".cargo-checksum.json").read_text())
    assert checks["package"] == checksum
    files = checks["files"]
    present = set()
    for item in path.rglob("*"):
        assert not item.is_symlink()
        if item.is_file() and item.name != ".cargo-checksum.json":
            relative = item.relative_to(path).as_posix()
            assert sha256(item.read_bytes()).hexdigest() == files[relative], relative
            present.add(relative)
    assert present == set(files), name
print("Cargo inputs verified for", len(records), "source packages", flush=True)
output = build / "rust-sources.tar.gz"
tmp = build / "rust-sources.tar.gz.partial"
with tmp.open("wb") as f:
    tar = subprocess.Popen(
        [
            "tar",
            "--sort=name",
            "--format=gnu",
            "--mtime=@0",
            "--owner=0",
            "--group=0",
            "--numeric-owner",
            "--mode=u+rwX,go+rX,go-w",
            "-cf",
            "-",
            inputs.name,
            config.name,
        ],
        cwd=build,
        stdout=subprocess.PIPE,
    )
    subprocess.run(["gzip", "-n", "-4"], stdin=tar.stdout, stdout=f, check=True)
    tar.stdout.close()
    assert tar.wait() == 0
os.replace(tmp, output)
print(sha256(output.read_bytes()).hexdigest(), output.name, output.stat().st_size, "bytes")
