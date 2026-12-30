#!/usr/bin/env python3
"""Verify each locked runtime and the architecture of its embedded executable.

Read upstream archives directly. Never extract or run a target executable.
"""

import argparse
import hashlib
import json
import struct
import tarfile
import zipfile
from pathlib import Path

source = Path(__file__).resolve().parents[1]
scripts = source / "scripts"
lock = json.loads((scripts / "runtime-lock.json").read_text())
targets = {(os, arch) for os in ("linux", "darwin", "win32") for arch in ("x64", "arm64")}


def binary(header):
    """Identify the CPU from an ELF64, PE32+ or 64-bit Mach-O header."""
    if header.startswith(b"\x7fELF\x02\x01"):
        machine = struct.unpack_from("<H", header, 18)[0]
        return "linux", {62: "x64", 183: "arm64"}[machine]
    if header.startswith(b"MZ"):
        offset = struct.unpack_from("<I", header, 60)[0]
        assert header[offset : offset + 4] == b"PE\0\0"
        assert struct.unpack_from("<H", header, offset + 24)[0] == 0x20B
        machine = struct.unpack_from("<H", header, offset + 4)[0]
        return "win32", {0x8664: "x64", 0xAA64: "arm64"}[machine]
    if header.startswith(b"\xcf\xfa\xed\xfe"):
        machine = struct.unpack_from("<I", header, 4)[0]
        return "darwin", {0x1000007: "x64", 0x100000C: "arm64"}[machine]
    raise ValueError("Unknown executable format")


def contents(path, electron):
    if path.suffix == ".zip":
        with zipfile.ZipFile(path) as z:
            if electron:
                candidates = {"electron", "electron.exe", "Electron.app/Contents/MacOS/Electron"}
                targets_in_zip = candidates.intersection(z.namelist())
                assert len(targets_in_zip) == 1
                program = targets_in_zip.pop()
                notices = ["LICENSE", "LICENSES.chromium.html"]
            else:
                program = path.stem + "/node.exe"
                notices = [path.stem + "/LICENSE"]
            assert z.namelist().count(program) == 1
            for notice in notices:
                assert z.getinfo(notice).file_size > 500
            with z.open(program) as stream:
                return binary(stream.read(8192))
    assert not electron and path.name.endswith((".tar.xz", ".tar.gz"))
    base = path.name.split(".tar.")[0]
    notice = False
    program = None
    with tarfile.open(path, "r|*") as bundle:
        for member in bundle:
            if member.name == base + "/LICENSE":
                assert member.isfile() and member.size > 500
                notice = True
            if member.name == base + "/bin/node":
                assert member.isfile() and member.mode & 0o111 and not program
                with bundle.extractfile(member) as f:
                    program = binary(f.read(8192))
    assert program and notice
    return program


def check(folder):
    seen = {"electron": set(), "node": set()}
    results = []
    for item in lock:
        name = item["name"]
        assert Path(name).name == name and name and "/" not in name and "\\" not in name
        first = folder / name
        path = first if first.is_file() else folder / "runtimes" / name
        assert path.is_file() and not path.is_symlink()
        with path.open("rb") as f:
            assert hashlib.file_digest(f, "sha256").hexdigest() == item["sha256"]
        electron = name.startswith("electron-")
        role = "electron" if electron else "node"
        os_name, arch = contents(path, electron)
        assert (os_name, arch) in targets and (os_name, arch) not in seen[role]
        seen[role].add((os_name, arch))
        tag = os_name if electron or os_name != "win32" else "win"
        assert "-" + tag + "-" + arch + "." in name
        entry = "start-desktop" if electron else "start-local"
        launcher = scripts / "launch" / (entry + (".cmd" if os_name == "win32" else ".sh"))
        assert launcher.read_text().count(item["sha256"]) == 1
        assert item["source"].startswith("https://") and item["source"].endswith("/" + name)
        results.append(
            {"name": name, "platform": os_name, "arch": arch, "bytes": path.stat().st_size}
        )
    assert all(pairs == targets for pairs in seen.values())
    return {
        "archives": results,
        "launcherDigestsMatch": True,
        "architectureHeadersMatch": True,
        "licenseFilesPresent": True,
        "scope": "Per-archive SHA-256, launcher digest, executable header and bundled notice checks. Linux x64 runtime execution is tested separately. No execution on the other targets or verification of OS signatures.",
    }


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Python assertions must be enabled")
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path, help="Folder containing locked upstream archives")
    args = parser.parse_args()
    print(json.dumps(check(args.folder), indent=2))
