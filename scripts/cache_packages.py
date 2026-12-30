#!/usr/bin/env python3
"""Collect lockfile-verified npm tarballs for all supplied desktop runtimes."""

import json
import subprocess
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from hashlib import new, sha256
from pathlib import Path
from urllib.parse import urlsplit

targets = [(os, arch) for os in ("linux", "win32", "darwin") for arch in ("x64", "arm64")]
root = Path(__file__).resolve().parents[1]
dest = root / "build/npm"
dest.mkdir(parents=True, exist_ok=True)
packages = json.loads((root / "package-lock.json").read_text())["packages"]


def collect(p):
    if not any(o in p.get("os", [o]) and c in p.get("cpu", [c]) for o, c in targets):
        if not p.get("optional"):
            raise ValueError("Unmatched required dependency")
        return
    url = p["resolved"]
    if urlsplit(url).netloc != "registry.npmjs.org" or urlsplit(url).scheme != "https":
        raise ValueError("Non-registry tarball")
    path = dest / (sha256(url.encode("ascii")).hexdigest() + ".tgz")
    if not path.exists():
        subprocess.run(
            [
                "curl",
                "--fail",
                "--silent",
                "--show-error",
                "--max-time",
                "240",
                "--retry",
                "3",
                url,
                "--output",
                str(path) + ".tmp",
            ],
            check=True,
        )
        candidate = Path(str(path) + ".tmp")
    else:
        candidate = path
    algorithm, expect = p["integrity"].split("-", 1)
    h = new(algorithm)
    with candidate.open("rb") as stream:
        for block in iter(lambda: stream.read(262144), b""):
            h.update(block)
    if b64encode(h.digest()).decode("ascii") != expect:
        raise ValueError("Integrity check failed")
    if path != candidate:
        candidate.rename(path)
    return path.name


with ThreadPoolExecutor(3) as pool:
    results = sorted(set(filter(None, pool.map(collect, (v for k, v in packages.items() if k)))))
print(len(results), "verified npm archives")
