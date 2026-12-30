#!/usr/bin/env python3
"""Record repeatable Android host results, omitting machine-specific XML metadata."""

import hashlib
import json
import zipfile
from pathlib import Path
from xml.etree import ElementTree

root = Path(__file__).resolve().parents[1]
out = root / "platforms/android/build"
reports = out / "test-results/testDebugUnitTest"
xml = ElementTree.parse(reports / "TEST-org.privatechannels.app.ChannelsActivityTest.xml").getroot()
assert all(xml.get(k) == "0" for k in ("skipped", "errors", "failures"))
names = sorted(item.attrib["name"] for item in xml.findall("testcase"))
assert len(names) == len(set(names)) == int(xml.attrib["tests"]) == 10
assert sum(name.endswith("[35]") for name in names) == 5
assert len({name.partition("[")[0] for name in names}) == 5
assert "rendererLossClosesOnlyChannelsAndDiscardsView" in names
assets = {
    "app.css",
    "app.js",
    "index.html",
    "icon-192.png",
    "icon-512.png",
    "mark.svg",
    "manifest.webmanifest",
}
apks = [
    out / "outputs/apk/debug/Channels-debug.apk",
    root / "build/channels.apk",
    root / "build/channels-unsigned.apk",
]
for path in apks:
    with zipfile.ZipFile(path) as z:
        assert z.testzip() is None
        assert "classes.dex" in z.namelist()
        assert {n for n in z.namelist() if n.startswith("assets/")} == {
            "assets/channels/" + n for n in assets
        }
        for name in assets:
            assert z.read("assets/channels/" + name) == (root / "dist" / name).read_bytes()
with zipfile.ZipFile(apks[1]) as signed, zipfile.ZipFile(apks[2]) as unsigned:
    dex = signed.read("classes.dex")
    assert dex == unsigned.read("classes.dex")
    assert b"onRenderProcessGone" in dex and b"releaseClient" in dex
    assert b"https://appassets.androidplatform.net/channels/index.html" in dex
print(
    json.dumps(
        {
            "package": "org.privatechannels.app",
            "host": "Robolectric 4.16",
            "apiLevels": [35, 36],
            "tests": len(names),
            "failures": 0,
            "errors": 0,
            "skipped": 0,
            "checks": sorted({name.partition("[")[0] for name in names}),
            "matchingClientAssets": len(assets),
            "packagesChecked": [path.name for path in apks],
            "evaluationApkSha256": hashlib.sha256(apks[1].read_bytes()).hexdigest(),
            "signedAndUnsignedDexSha256": hashlib.sha256(dex).hexdigest(),
            "unsignedApkSha256": hashlib.sha256(apks[2].read_bytes()).hexdigest(),
            "scope": "Standalone host JVM tests on Android 15 and 16 models. Both packaging routes contain the same client bytes. Robolectric does not run the real Android WebView or a physical device.",
        },
        indent=2,
    )
)
