#!/usr/bin/env python3
"""Check Swift grammar, target wiring, icon, resources and inline CSP hashes on a built tree."""

import argparse
import base64
import hashlib
import json
import platform
import plistlib
import re
import struct
import subprocess
from pathlib import Path
from xml.etree import ElementTree

parser = argparse.ArgumentParser()
parser.add_argument("--host", type=Path, help="optional patched Signal-iOS tree")
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
built = root / "build" / "ios"
project = built / "Channels.xcodeproj"
pbx = project / "project.pbxproj"
scheme = ElementTree.parse(project / "xcshareddata/xcschemes/Channels.xcscheme")
subprocess.run(["plutil", "-lint", "--", pbx], stdout=subprocess.PIPE, check=True)
source = pbx.read_text()
defined = re.findall(r"^\s*([0-9A-F]{24})(?: /\*.*?\*/)? = \{isa =", source, re.M)
assert len(defined) == len(set(defined))
assert set(defined) == set(re.findall(r"\b[0-9A-F]{24}\b", source))
for ref in scheme.findall(".//BuildableReference"):
    assert ref.attrib["BlueprintIdentifier"] in defined
    assert "name = " + ref.attrib["BlueprintName"] + ";" in source
    assert "path = " + ref.attrib["BuildableName"] + ";" in source
tests = scheme.findall(".//TestableReference/BuildableReference")
assert len(tests) == 1 and tests[0].attrib["BlueprintName"] == "ChannelsHostTests"
assert source.count("ChannelsHostTests.swift in Sources") == 1
assert source.count("ChannelsLifecycle.swift in Sources") == 1
assert source.count("PrivacyInfo.xcprivacy in Resources") == 1
privacy = plistlib.loads((built / "PrivacyInfo.xcprivacy").read_bytes())
assert privacy["NSPrivacyTracking"] is False
assert any(
    row["NSPrivacyAccessedAPIType"] == "NSPrivacyAccessedAPICategoryUserDefaults"
    and "CA92.1" in row["NSPrivacyAccessedAPITypeReasons"]
    for row in privacy["NSPrivacyAccessedAPITypes"]
)
for name in [
    "ChannelsApplication.swift",
    "ChannelsLifecycle.swift",
    "PrivacyInfo.xcprivacy",
    "ChannelsViewController.swift",
    "ChannelsHostTests.swift",
    "PrivateChannelsClient.html",
    "Assets.xcassets",
]:
    assert "path = " + name + ";" in source and (built / name).exists()
for files in [
    ["ChannelsApplication.swift", "ChannelsViewController.swift", "ChannelsLifecycle.swift"],
    ["ChannelsHostTests.swift"],
]:
    subprocess.run(["swiftc", "-frontend", "-parse", *files], cwd=built, check=True)
if args.host:
    controllers = args.host / "Signal/src/ViewControllers/AppSettings"
    subprocess.run(
        [
            "swiftc",
            "-frontend",
            "-parse",
            "AppSettingsViewController.swift",
            "ChannelsViewController.swift",
            "ChannelsLifecycle.swift",
            str((args.host / "Signal/AppLaunch/SignalApp.swift").resolve()),
        ],
        cwd=controllers,
        check=True,
    )
    assert (controllers / "ChannelsViewController.swift").read_bytes() == (
        built / "ChannelsViewController.swift"
    ).read_bytes()
    assert (controllers / "ChannelsLifecycle.swift").read_bytes() == (
        built / "ChannelsLifecycle.swift"
    ).read_bytes()
    settings = (controllers / "AppSettingsViewController.swift").read_text()
    assert (
        "registration.isRegistered" in settings and "requireRegistration(changesNamed:" in settings
    )
    assert (
        "ChannelsViewController.forgetLocalProfile()"
        in (args.host / "Signal/AppLaunch/SignalApp.swift").read_text()
    )
    assert (args.host / "Signal/PrivateChannelsClient.html").read_bytes() == (
        built / "PrivateChannelsClient.html"
    ).read_bytes()
png = (built / "Assets.xcassets/AppIcon.appiconset/AppIcon.png").read_bytes()
assert png[0:8] == b"\x89PNG\r\n\x1a\n" and struct.unpack(">IIBB", png[16:26]) == (1024, 1024, 8, 2)
doc = (built / "PrivateChannelsClient.html").read_text()
for kind in ["script", "style"]:
    contents = re.findall(f"<{kind}>(.*?)</{kind}>", doc, re.S)
    assert len(contents) == 1
    digest = base64.b64encode(hashlib.sha256(contents[0].encode()).digest()).decode()
    assert kind + "-src 'sha256-" + digest + "'" in doc
assert "connect-src https:" in doc and "worker-src 'none'" in doc
assert not re.search(r"<(?:link|script\s+src|iframe)\b", doc, re.I)
print(
    json.dumps(
        {
            "platform": platform.system(),
            "swift": subprocess.check_output(["swiftc", "--version"], text=True).splitlines()[0],
            "standaloneSourcesParsed": True,
            "hostAvailabilityAndResetHooksPresent": args.host is not None,
            "standalonePrivacyManifestChecked": True,
            "testSourcesParsed": True,
            "patchedHostSourcesParsed": args.host is not None,
            "projectAndSchemeChecked": True,
            "scriptAndStyleHashesMatch": True,
            "icon": "1024x1024 RGB",
            "scope": "Static checks only. The Apple SDK, XCTest execution, Simulator, device launch, code signing and App Store validation are separate requirements.",
        },
        indent=2,
    )
)
