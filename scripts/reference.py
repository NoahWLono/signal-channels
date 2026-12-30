#!/usr/bin/env python3
"""Archive the exact upstream refs used for review, without git metadata or local changes."""

import json
import re
import sys
import tarfile
from pathlib import Path
from subprocess import check_output, run
from tempfile import TemporaryDirectory

root = Path(__file__).resolve().parents[1]
bases = root / "build/reference"
bases.mkdir(parents=True, exist_ok=True)
clones = Path(sys.argv[1]).resolve()
for repo, sha in json.loads((root / "platforms/signal/revisions.json").read_text()).items():
    assert re.fullmatch(r"[a-zA-Z0-9-]+", repo)
    assert re.fullmatch(r"[0-9a-f]{40}", sha)
    prefix = ["git", "-C", clones / repo]
    assert check_output([*prefix, "rev-parse", "HEAD"]).decode().strip() == sha
    file = bases / f"{repo}.tar.gz"
    if not file.exists():
        run(
            [
                *prefix,
                "archive",
                "--format=tar.gz",
                "--prefix=" + repo + "/",
                "-o",
                str(file) + ".tmp",
                sha,
            ],
            check=True,
        )
        Path(str(file) + ".tmp").rename(file)
    patch = root / "build/patches" / (repo + ".patch")
    originals = set()
    if patch.exists():
        originals = {
            repo + "/" + line[6:]
            for line in patch.read_text().splitlines()
            if line.startswith("--- a/")
        }
    with TemporaryDirectory(dir=root / "build") as tmp, tarfile.open(file, "r:gz") as t:
        assert t.pax_headers.get("comment") == sha
        entries = 0
        for obj in t:
            path = Path(obj.name)
            assert repo == path.parts[0] and ".." not in path.parts and ".git" not in path.parts
            entries += 1
            if obj.name in originals:
                assert obj.isfile()
                out = Path(tmp) / path
                out.parent.mkdir(parents=True, exist_ok=True)
                with t.extractfile(obj) as src:
                    out.write_bytes(src.read())
        if patch.exists():
            run(["git", "init", "-q", Path(tmp) / repo], check=True)
            run(["git", "-C", Path(tmp) / repo, "apply", "--check", patch], check=True)
    print(
        repo,
        sha,
        entries,
        "archive entries",
        file.stat().st_size,
        "bytes",
        ("patch verified" if patch.exists() else "reference"),
        flush=True,
    )
