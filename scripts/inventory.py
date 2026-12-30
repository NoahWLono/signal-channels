#!/usr/bin/env python3
"""Lockfile component inventory and license texts from the verified Rust sources."""

import base64
import json
import re
import tomllib
from collections import defaultdict
from pathlib import Path
from urllib.parse import quote

root = Path(__file__).resolve().parents[1]
build = root / "build"
vendor = build / "vendor-current"
out = build / "inventory"
out.mkdir(exist_ok=True)
components = []


def component(kind, name, version, license_name, digest=None, source=None, props=None):
    ref = f"pkg:{kind}/{quote(name, safe='/')}@{quote(version, safe='.-')}"
    info = {"type": "library", "bom-ref": ref, "purl": ref, "name": name, "version": version}
    if license_name:
        info["licenses"] = [{"license": {"name": license_name}}]
    if digest:
        info["hashes"] = [{"alg": digest[0], "content": digest[1]}]
    if source:
        info["externalReferences"] = [
            {"type": "vcs" if source.startswith("git+") else "distribution", "url": source}
        ]
    if props:
        info["properties"] = [{"name": "channels:" + k, "value": v} for k, v in props.items()]
    components.append(info)


npm = json.loads((root / "package-lock.json").read_text())["packages"]
for key, p in npm.items():
    if not key:
        continue
    alg, data = p["integrity"].split("-", 1)
    algo = {"sha512": "SHA-512", "sha256": "SHA-256", "sha1": "SHA-1"}[alg]
    name = key.split("node_modules/")[-1]
    component(
        "npm",
        name,
        p["version"],
        p.get("license"),
        (algo, base64.b64decode(data).hex()),
        p["resolved"],
        {
            "buildOnly": str(bool(p.get("dev"))).lower(),
            "optional": str(bool(p.get("optional"))).lower(),
        },
    )
crates = {}
targets = defaultdict(list)
for target in ["engine", "native"]:
    with (root / target / "Cargo.lock").open("rb") as f:
        for dep in tomllib.load(f)["package"]:
            if "source" not in dep:
                continue
            key = dep["name"] + "-" + dep["version"]
            if key in crates:
                assert dep["source"] == crates[key]["source"]
            crates[key] = dep
            targets[key].append(target)
texts = defaultdict(list)
manifest = []
for key, p in sorted(crates.items()):
    d = vendor / key
    with (d / "Cargo.toml").open("rb") as f:
        pkg = tomllib.load(f)["package"]
    assert (pkg["name"], pkg["version"]) == (p["name"], p["version"])
    license_name = pkg.get("license", pkg.get("license-file", "See upstream source"))
    digest = None
    if "checksum" in p:
        digest = ("SHA-256", p["checksum"])
        assert json.loads((d / ".cargo-checksum.json").read_text())["package"] == p["checksum"]
    source = (
        p["source"]
        if p["source"].startswith("git+")
        else f"https://crates.io/api/v1/crates/{p['name']}/{p['version']}/download"
    )
    component(
        "cargo",
        p["name"],
        p["version"],
        license_name,
        digest,
        source,
        {"locks": ", ".join(targets[key])},
    )
    licenses = []
    for f in sorted(d.iterdir()):
        if f.is_file() and re.match(
            r"^(licen[cs]e|copying|notice|unlicen[cs]e|copyright)", f.name, re.I
        ):
            message = f.read_text(encoding="utf-8").strip()
            if message:
                texts[message].append(key + "/" + f.name)
                licenses.append(f.name)
    manifest.append(
        f"{key}  |  {license_name}  |  "
        + (", ".join(licenses) or "See package source and upstream license")
    )
assert len({x["bom-ref"] for x in components}) == len(components)
output = {
    "$schema": "http://cyclonedx.org/schema/bom-1.6.schema.json",
    "bomFormat": "CycloneDX",
    "specVersion": "1.6",
    "version": 1,
    "metadata": {
        "component": {
            "type": "application",
            "name": "Private Channels",
            "version": "1.0.0-rc.1",
            "licenses": [{"license": {"id": "AGPL-3.0-only"}}],
        },
        "properties": [
            {
                "name": "channels:scope",
                "value": "Source lockfiles, including optional and test dependencies. Excludes external SDKs, host applications and operating systems.",
            }
        ],
    },
    "components": sorted(components, key=lambda x: x["bom-ref"]),
}
(out / "SBOM.cdx.json").write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n")
blocks = [
    "Private Channels  |  Rust package inventory",
    "The engine and optional native helper share source packages. This inventory includes build and target-specific dependencies.\nThe project license file includes the AGPL v3 terms for Signal code. Full third-party sources and any additional notices accompany the large package.",
    "\n".join(manifest),
]
for text, paths in sorted(texts.items(), key=lambda x: x[1][0]):
    blocks.append("\n".join(paths) + "\n\n" + text)
(out / "Rust-notices.txt").write_text("\n\n".join(blocks) + "\n")
print(
    len(components),
    "distinct lockfile components,",
    len(crates),
    "Rust packages,",
    len(texts),
    "distinct upstream notice texts",
)
