#!/usr/bin/env python3
"""Inspect the universal and four architecture-specific debug host APKs.

Use after the patched Signal-Android assemblePlayProdDebug task. This reads
local build outputs only. No Signal-branded binary is installed or shipped.
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import zipfile
from pathlib import Path

source = Path(__file__).resolve().parents[1]
targets = {"arm64-v8a": (2, 183), "armeabi-v7a": (1, 40), "x86": (1, 3), "x86_64": (2, 62)}
assets = {
    "assets/channels/" + file: (source / "dist" / file).read_bytes()
    for file in [
        "index.html",
        "app.js",
        "app.css",
        "mark.svg",
        "icon-192.png",
        "icon-512.png",
        "manifest.webmanifest",
    ]
}
tools = Path(
    os.environ.get("BUILD_TOOLS") or Path(os.environ["ANDROID_HOME"]) / "build-tools/36.0.0"
)


def digest(stream):
    return hashlib.file_digest(stream, "sha256").hexdigest()


def inspect(path):
    def run(name, *args):
        return subprocess.check_output([tools / name, *args, path], text=True)

    verify = run("apksigner", "verify", "--verbose", "--print-certs")
    assert "Verifies" in verify and re.search(r"Verified using v[23] scheme [^\n]*: true", verify)
    identity = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})$", verify, re.M)
    assert len(identity) == 1
    xml = run("aapt2", "dump", "xmltree", "--file", "AndroidManifest.xml")
    for field, expected in [("minSdkVersion", 23), ("targetSdkVersion", 36)]:
        values = re.findall(r"android:" + field + r"\(0x[0-9a-f]+\)=(\d+)\s*$", xml, re.M)
        assert values == [str(expected)], (field, values)
    assert re.search(r"android:debuggable\(0x[0-9a-f]+\)=true", xml)
    groups = re.findall(r"^ *E: activity [^\n]*\n(?: *A: [^\n]*\n)+", xml, re.M)
    activity = [
        g
        for g in groups
        if re.search(
            r'android:name\(0x[0-9a-f]+\)="org\.privatechannels\.app\.ChannelsActivity"', g
        )
    ]
    assert len(activity) == 1
    assert re.search(r"android:exported\(0x[0-9a-f]+\)=false", activity[0])
    libraries = {}
    code = {}
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        assert len(names) == len(set(names))
        assert z.testzip() is None
        assert set(name for name in names if name.startswith("assets/channels/")) == set(assets)
        for name, data in assets.items():
            assert z.read(name) == data
        markers = {
            b"org.privatechannels.app.ChannelsActivity",
            b"Lorg/privatechannels/app/ChannelsActivity;",
            b"Lorg/privatechannels/app/ChannelsActivity$1;",
            b"Lorg/privatechannels/app/ChannelsHostAccess;",
            b"Landroidx/webkit/WebViewCompat;",
            b"Landroidx/webkit/WebViewFeature;",
            b"channels.localProfileKey.v1",
            b"getProfile",
            b"setProfile",
            b"Lorg/thoughtcrime/securesms/PassphraseRequiredActivity;",
            b"onMasterSecretCleared",
            b"getRegisteredAtTimestamp",
            b"isUnauthorizedReceived",
            b"onRenderProcessGone",
            b"releaseClient",
            b"appassets.androidplatform.net",
            b"https://appassets.androidplatform.net/channels/index.html",
        }
        for name in names:
            if re.fullmatch(r"classes\d*\.dex", name):
                binary = z.read(name)
                assert binary.startswith(b"dex\n")
                code[name] = hashlib.sha256(binary).hexdigest()
                markers = {m for m in markers if m not in binary}
            library = re.fullmatch(r"lib/([^/]+)/([^/]+\.so)", name)
            if library:
                arch = library[1]
                bits, machine = targets[arch]
                with z.open(name) as stream:
                    head = stream.read(20)
                    assert head.startswith(b"\x7fELF" + bytes([bits, 1]))
                    assert int.from_bytes(head[18:20], "little") == machine
                    h = hashlib.sha256(head)
                    while block := stream.read(1 << 20):
                        h.update(block)
                    libraries.setdefault(arch, {})[library[2]] = h.hexdigest()
        assert not markers, markers
    assert code and libraries
    with path.open("rb") as f:
        checksum = digest(f)
    return (
        identity[0],
        code,
        libraries,
        {
            "bytes": path.stat().st_size,
            "sha256": checksum,
            "dexFiles": len(code),
            "matchingAssets": len(assets),
            "nativeLibraryFiles": sum(map(len, libraries.values())),
            "architectures": sorted(libraries),
        },
    )


def execute(directory):
    files = sorted(directory.glob("*.apk"))
    assert len(files) == len(targets) + 1, (
        "Use the one directory containing the five playProdDebug APKs"
    )
    seen = {}
    for artifact in files:
        assert not artifact.is_symlink()
        signer, code, libs, row = inspect(artifact)
        if len(libs) == 1:
            tag = next(iter(libs))
        else:
            assert set(libs) == set(targets)
            tag = "universal"
        assert tag not in seen
        seen[tag] = (signer, code, libs, row)
    signer, code, libs, _ = seen["universal"]
    for target in targets:
        other, binary, shared, _ = seen[target]
        assert signer == other
        assert code == binary
        assert shared[target] == libs[target]
    return {
        "task": ":Signal-Android:assemblePlayProdDebug",
        "minimumApi": 23,
        "targetApi": 36,
        "packages": {tag: seen[tag][3] for tag in sorted(seen)},
        "signatureVerified": True,
        "sameSigner": True,
        "sameCode": True,
        "sameNativeLibrariesPerArchitecture": True,
        "debuggable": True,
        "exported": False,
        "activityAndHandlerStringsPresent": True,
        "hostAccessMarkersPresent": True,
        "profileSelectionMarkersPresent": True,
        "scope": "Private local debug assembly of the pinned Android host. APK signatures, manifests, DEX markers and contents, seven bundled resources, native library headers and archive integrity. The branded host APKs were never installed or distributed. No Signal accounts.",
    }


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Enable Python assertions")
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path, help="One directory with all five debug APKs")
    args = parser.parse_args()
    print(json.dumps(execute(args.folder.resolve(strict=True)), indent=2))
