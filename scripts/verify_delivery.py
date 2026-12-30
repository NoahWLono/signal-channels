#!/usr/bin/env python3
"""Compare a handoff with an independently obtained Git commit, without extracting.

A checksum file inside the ZIP can only check consistency. This command takes
the Source tree and hashes for the remaining release files from local Git HEAD.
It never executes anything in the ZIP. Private correspondence has no public
digest and is explicitly excluded from the public comparison.
"""

import argparse
import hashlib
import io
import json
import stat
import subprocess
import tarfile
import zipfile
from pathlib import Path

import handoff

INDEX = "evidence/delivery-files.json"
DRAFT = {"Draft/Signal-draft.eml", "Draft/Signal-draft.txt"}


def attributes(length, sha, executable):
    return {"bytes": length, "sha256": sha, "executable": executable}


def fingerprint(data, executable):
    return attributes(len(data), hashlib.sha256(data).hexdigest(), executable)


def build_record(name, path):
    if name in {"start-local.cmd", "Desktop/start-desktop.cmd"}:
        data = path.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
        return fingerprint(data, False)
    executable = name.endswith(".sh") or name == "Service/native/channels-issuer-linux-x64"
    return attributes(path.stat().st_size, handoff.digest(path), executable)


def record(directory):
    core = handoff.core(None)
    release = handoff.large(core, directory)
    rows = {"core": {}, "extras": {}}
    for name, path in sorted(release.items()):
        if name.startswith("Source/"):
            continue
        assert not name.startswith("Draft/")
        rows["core" if name in core else "extras"][name] = build_record(name, path)
    for kind, data in rows.items():
        print("Indexed", kind, len(data))
    target = handoff.root / INDEX
    assert not target.is_symlink()
    target.write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")


def reference():
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=handoff.root)

    commit = git("rev-parse", "--verify", "HEAD^{commit}").decode().strip()
    source = {}
    builds = None
    with tarfile.open(
        fileobj=io.BytesIO(git("archive", "--format=tar", commit)), mode="r:"
    ) as tree:
        for obj in tree:
            if obj.isdir():
                continue
            assert obj.isfile(), obj.name
            handoff.validate_path(obj.name)
            contents = tree.extractfile(obj).read()
            source["Source/" + obj.name] = fingerprint(contents, bool(obj.mode & 0o111))
            if obj.name == INDEX:
                builds = json.loads(contents)
    assert builds and builds["core"] and builds["extras"], "No committed release file index"
    assert set(source).isdisjoint(builds["core"]) and set(source).isdisjoint(builds["extras"])
    assert set(builds["core"]).isdisjoint(builds["extras"])
    return commit, source, builds


def inspect(archive):
    commit, source, builds = reference()
    prefix = handoff.base + "/"
    with zipfile.ZipFile(archive) as z:
        members = {}
        for entry in z.infolist():
            assert entry.filename.startswith(prefix)
            name = entry.filename[len(prefix) :]
            handoff.validate_path(name)
            assert name not in members and not entry.is_dir(), name
            assert entry.create_system == 3 and stat.S_ISREG(entry.external_attr >> 16), name
            members[name] = entry
        extras = builds["extras"]
        full = bool(set(members).intersection(extras))
        if archive.name == handoff.base + "-review.zip":
            assert full
        if archive.name == handoff.base + "-core.zip":
            assert not full
        public = source | builds["core"] | (extras if full else {})
        has_mail = bool(DRAFT.intersection(members))
        optional = DRAFT if has_mail else set()
        assert set(members) == set(public) | optional | {"SHA256SUMS"}, "Different file list"
        for name in optional | {"SHA256SUMS"}:
            entry = members[name]
            assert entry.file_size <= 8 * 1024 * 1024 and (entry.external_attr >> 16) == 0o100644, (
                name
            )
        for name, expected in public.items():
            entry = members[name]
            assert entry.file_size == expected["bytes"], name
            mode = 0o100755 if expected["executable"] else 0o100644
            assert (entry.external_attr >> 16) == mode, name
            with z.open(entry) as stream:
                assert hashlib.file_digest(stream, "sha256").hexdigest() == expected["sha256"], name
    # Check the producer's own manifest as well, including any local draft.
    handoff.verify(archive)
    print(
        "PASS",
        commit,
        "full" if full else "core",
        len(source),
        "source files and",
        len(public) - len(source),
        "additional release files",
    )
    if has_mail:
        print(
            "Unsent flag, matching plain text, PDF and internal draft hashes checked. Review the recipient and content privately."
        )
    return len(public)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run with Python assertions enabled.")
    p = argparse.ArgumentParser()
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--verify", type=Path, metavar="ARCHIVE")
    g.add_argument(
        "--record", type=Path, metavar="RUNTIMES", help="maintainer build step on a clean tree"
    )
    args = p.parse_args()
    if args.verify:
        inspect(args.verify)
    else:
        record(args.record)
