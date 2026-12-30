#!/usr/bin/env python3
"""Assemble closed file lists, then verify each copy by reading the resulting ZIP."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import tarfile
import zipfile
from email import policy
from email.parser import BytesParser
from pathlib import Path, PurePosixPath

root = Path(__file__).resolve().parents[1]
build = root / "build"
dist = root / "dist"
base = "Private-Channels-1.0"
assets = [
    "app.js",
    "app.css",
    "icon-192.png",
    "icon-512.png",
    "index.html",
    "manifest.webmanifest",
    "mark.svg",
    "sw.js",
]


def validate_path(name):
    p = PurePosixPath(name)
    if (
        not p.parts
        or p.is_absolute()
        or ".." in p.parts
        or "\\" in name
        or ":" in name
        or any(ord(c) < 32 for c in name)
    ):
        raise ValueError("Unsafe archive path")
    if any(
        x in p.parts
        for x in [
            ".git",
            "node_modules",
            "Local-data",
            "private",
            "target",
            "xcuserdata",
            "__pycache__",
        ]
    ):
        raise ValueError("Unexpected generated file " + name)
    if p.name in [".env", "gateway.json", "connection.json", "local.properties"] or re.search(
        r"\.(?:jks|db|sqlite.*|pfx|p12|keystore|key|log|pem|mobileprovision|csr|idsig)$", name, re.I
    ):
        raise ValueError("Private file " + name)


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def validate_draft(eml, text, pdf):
    """Check the private unsent message and plain-text copy without opening a mail app."""
    assert 0 < len(eml) <= 8 * 1024 * 1024 and 0 < len(text) <= 128 * 1024
    message = BytesParser(policy=policy.default).parsebytes(eml)
    # This draft has no sender, blind recipients, delivery headers or HTML.
    expected = {"x-unsent", "to", "subject", "mime-version", "content-type"}
    assert len(message) == len(expected) and {k.lower() for k in message.keys()} == expected
    assert message["X-Unsent"] == "1" and message["Subject"].strip()
    assert len(message["To"].addresses) == 1 and message["To"].addresses[0].domain
    assert message.get_content_type() == "multipart/mixed"
    parts = list(message.iter_parts())
    assert len(parts) == 2
    body, attachment = parts
    assert not any(p.defects for p in [message, *parts])
    assert not any(v.defects for p in [message, *parts] for v in p.values())
    assert body.get_content_type() == "text/plain" and body.get_content_charset() == "utf-8"
    assert body.get_content_disposition() is None
    assert attachment.get_content_disposition() == "attachment"
    assert attachment.get_filename() == "Channels-review.pdf"
    assert attachment.get_content_type() == "application/pdf"
    assert attachment.get_payload(decode=True) == pdf and not attachment.defects
    plain = body.get_payload(decode=True).decode("utf-8").replace("\r\n", "\n")
    assert plain.strip() and not body.defects
    transcript = f"To: {message['To']}\nSubject: {message['Subject']}\n\n" + plain
    assert "\r" not in transcript and "\x00" not in transcript
    assert text == transcript.encode("utf-8")


def add(collection, name, path):
    validate_path(name)
    if name in collection or not path.is_file() or path.is_symlink():
        raise ValueError("Missing, duplicate or linked archive entry " + name)
    collection[name] = path


def core(draft):
    entries = {}
    if os.environ.get("CHANNEL_CONNECTION"):
        raise ValueError("The review build uses no external pins")
    apk = json.loads((root / "evidence/android-host.json").read_text())
    if apk["evaluationApkSha256"] != digest(build / "channels.apk"):
        raise ValueError("The evaluation APK must match the tested binary")
    if apk["unsignedApkSha256"] != digest(build / "channels-unsigned.apk"):
        raise ValueError("The unsigned APK must match the instrumentation input")
    for app in ("channels-unsigned.apk", "channels.apk"):
        with zipfile.ZipFile(build / app) as package:
            if (
                hashlib.sha256(package.read("classes.dex")).hexdigest()
                != apk["signedAndUnsignedDexSha256"]
            ):
                raise ValueError("Different Android activity binary")
    subprocess.run(["git", "diff", "--exit-code", "--quiet", "HEAD", "--"], cwd=root, check=True)
    tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=root).decode().split("\0")
    for name in filter(None, tracked):
        if name.endswith((".eml", ".apk", ".zip", ".tgz")):
            raise ValueError(name)
        add(entries, "Source/" + name, root / name)
    for name in ["START-HERE.md", "start-local.sh", "start-local.cmd"]:
        add(entries, name, root / "scripts/launch" / name)
    add(entries, "LICENSE", root / "LICENSE")
    add(entries, "Channels-review.pdf", build / "Channels-review.pdf")
    add(entries, "Delivery-calculator.html", build / "Delivery-calculator.html")
    add(entries, "Notices/Third-party.txt", build / "NOTICES.txt")
    for name in ["Rust-notices.txt", "SBOM.cdx.json"]:
        add(entries, "Notices/" + name, build / "inventory" / name)
    for name in ["server.mjs", "admin.mjs"]:
        add(entries, "Service/" + name, build / "service" / name)
    add(entries, "Recovery/prepare-restore.mjs", build / "recovery/prepare-restore.mjs")
    add(
        entries,
        "Service/native/channels-issuer-linux-x64",
        root / "native/target/release/channels-issuer",
    )
    for name in ["main.js", "package.json"]:
        add(entries, "Desktop/App/" + name, build / "desktop" / name)
    for name in assets:
        for target, src in [
            ("Service/dist/", "service/dist"),
            ("Desktop/App/assets/", "desktop/assets"),
        ]:
            f = build / src / name
            assert digest(f) == digest(dist / name), name
            add(entries, target + name, f)
    for kind, name in [
        ("channels.apk", "Channels-evaluation.apk"),
        ("channels-unsigned.apk", "Channels-unsigned.apk"),
    ]:
        path = build / kind
        with zipfile.ZipFile(path) as z:
            assert z.testzip() is None
            bundled = {k for k in z.namelist() if k.startswith("assets/")}
            android_assets = set(assets) - {"sw.js"}
            assert bundled == {"assets/channels/" + name for name in android_assets}
            for asset in android_assets:
                assert z.read("assets/channels/" + asset) == (dist / asset).read_bytes(), asset
        add(entries, "Android/" + name, path)
    for item in [
        "ChannelsApplication.swift",
        "ChannelsLifecycle.swift",
        "PrivacyInfo.xcprivacy",
        "ChannelsViewController.swift",
        "ChannelsHostTests.swift",
        "Channels.xcodeproj/project.pbxproj",
        "Channels.xcodeproj/xcshareddata/xcschemes/Channels.xcscheme",
        "Assets.xcassets/AppIcon.appiconset/AppIcon.png",
        "Assets.xcassets/AppIcon.appiconset/Contents.json",
        "Assets.xcassets/Contents.json",
        "PrivateChannelsClient.html",
    ]:
        add(entries, "iOS/" + item, build / "ios" / item)
    for host in ["Signal-Android", "Signal-Desktop", "Signal-iOS"]:
        add(entries, "Patches/" + host + ".patch", build / "patches" / (host + ".patch"))
    # The small public review tree and the private delivery must agree.
    for public, included in [
        ("Channels-review.pdf", "Channels-review.pdf"),
        ("Delivery-calculator.html", "Delivery-calculator.html"),
        ("SBOM.cdx.json", "Notices/SBOM.cdx.json"),
        ("Rust-notices.txt", "Notices/Rust-notices.txt"),
        ("Third-party.txt", "Notices/Third-party.txt"),
        *((name, name) for name in entries if name.startswith("Patches/")),
    ]:
        source = entries.get("Source/review/" + public)
        if source is None or digest(source) != digest(entries[included]):
            raise ValueError("Outdated public review file " + public)
    if draft:
        validate_draft(
            (draft / "Signal-draft.eml").read_bytes(),
            (draft / "Signal-draft.txt").read_bytes(),
            (build / "Channels-review.pdf").read_bytes(),
        )
        for name in ["Signal-draft.eml", "Signal-draft.txt"]:
            add(entries, "Draft/" + name, draft / name)
    return entries


def large(entries, runtimes):
    result = entries.copy()
    for name in ["start-desktop.sh", "start-desktop.cmd"]:
        add(result, "Desktop/" + name, root / "scripts/launch" / name)
    for dep in json.loads((root / "scripts/runtime-lock.json").read_text()):
        path = runtimes / dep["name"]
        if not path.is_file():
            path = runtimes / "runtimes" / dep["name"]
        assert digest(path) == dep["sha256"], dep["name"]
        add(result, dep["folder"] + "/" + dep["name"], path)
    refs = json.loads((root / "platforms/signal/revisions.json").read_text())
    for repo, sha in refs.items():
        name = repo + ".tar.gz"
        path = build / "reference" / name
        with tarfile.open(path, "r:gz") as t:
            assert t.pax_headers.get("comment") == sha
        add(result, "References/" + name, path)
    add(result, "Dependencies/rust-sources.tar.gz", build / "rust-sources.tar.gz")
    lock = json.loads((root / "package-lock.json").read_text())
    targets = [
        (os_name, arch) for os_name in ("linux", "win32", "darwin") for arch in ("x64", "arm64")
    ]
    import base64

    for key, dep in lock["packages"].items():
        if not key:
            continue
        if not any(o in dep.get("os", [o]) and a in dep.get("cpu", [a]) for o, a in targets):
            assert dep["optional"]
            continue
        name = hashlib.sha256(dep["resolved"].encode()).hexdigest() + ".tgz"
        path = build / "npm" / name
        alg, raw = dep["integrity"].split("-", 1)
        with path.open("rb") as f:
            assert hashlib.file_digest(f, alg).digest() == base64.b64decode(raw)
        if "Dependencies/npm/" + name not in result:
            add(result, "Dependencies/npm/" + name, path)
    return result


def info(path, executable):
    rec = zipfile.ZipInfo(base + "/" + path, (2026, 12, 29, 0, 0, 0))
    rec.create_system = 3
    rec.external_attr = (0o100755 if executable else 0o100644) << 16
    rec.compress_type = (
        zipfile.ZIP_STORED
        if path.endswith((".png", ".zip", ".tar.gz", ".tar.xz", ".tgz", ".apk", ".pdf"))
        else zipfile.ZIP_DEFLATED
    )
    return rec


def verify(archive):
    with zipfile.ZipFile(archive) as z:
        members = z.namelist()
        assert len(set(x.casefold() for x in members)) == len(members)
        prefix = base + "/"
        record = prefix + "SHA256SUMS"
        expected = {}
        for item in z.read(record).decode().splitlines():
            value, name = item.split("  ", 1)
            validate_path(name)
            assert prefix + name not in expected
            expected[prefix + name] = value
        assert set(members) == set(expected) | {record}
        if any(name.startswith(prefix + "Draft/") for name in members):
            eml = prefix + "Draft/Signal-draft.eml"
            plain = prefix + "Draft/Signal-draft.txt"
            brief = prefix + "Channels-review.pdf"
            assert {name for name in members if name.startswith(prefix + "Draft/")} == {eml, plain}
            assert all(
                z.getinfo(entry).file_size <= 8 * 1024 * 1024 for entry in [eml, plain, brief]
            )
            validate_draft(z.read(eml), z.read(plain), z.read(brief))
        for name, value in expected.items():
            with z.open(name) as fp:
                assert hashlib.file_digest(fp, "sha256").hexdigest() == value, name
    print(
        "Verified",
        archive.name,
        len(members),
        "entries including checksums,",
        archive.stat().st_size,
        "bytes",
        flush=True,
    )


def package(entries, target):
    part = target.with_suffix(".part")
    lines = []
    with zipfile.ZipFile(part, "w", allowZip64=True, compresslevel=6) as z:
        for name, source in sorted(entries.items()):
            h = hashlib.sha256()
            executable = name.endswith(".sh") or name == "Service/native/channels-issuer-linux-x64"
            with z.open(info(name, executable), "w") as out, source.open("rb") as file:
                if name in {"start-local.cmd", "Desktop/start-desktop.cmd"}:
                    # Windows launchers use native line endings. The Source
                    # tree remains an exact copy of the checked-in files.
                    data = file.read().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
                    out.write(data)
                    h.update(data)
                else:
                    while data := file.read(1024 * 1024):
                        out.write(data)
                        h.update(data)
            lines.append(h.hexdigest() + "  " + name + "\n")
        z.writestr(info("SHA256SUMS", False), "".join(lines))
    verify(part)
    os.replace(part, target)
    print(digest(target), target.name, flush=True)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run archive checks with Python optimization disabled.")
    p = argparse.ArgumentParser()
    p.add_argument("--output", type=Path)
    p.add_argument("--draft", type=Path, help="optional local directory with an unsent message")
    p.add_argument(
        "--runtimes",
        type=Path,
        help="also include the full offline handoff using the twelve pinned runtimes",
    )
    p.add_argument("--verify", type=Path, help="verify an existing handoff and exit")
    args = p.parse_args()
    if args.verify:
        verify(args.verify)
    else:
        if not args.output:
            p.error("choose an output directory")
        args.output.mkdir(parents=True, exist_ok=True)
        entries = core(args.draft)
        package(entries, args.output / (base + "-core.zip"))
        if args.runtimes:
            package(large(entries, args.runtimes), args.output / (base + "-review.zip"))
