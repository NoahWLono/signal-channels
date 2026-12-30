"""Run the patched Android activity against test-only account states.

The Java activity, access checks and web assets come directly from the
integration patch. No production app or account is used. Host and
AndroidX substitutes are compiled only into an isolated JVM test build.
"""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from xml.etree import ElementTree

here = Path(__file__).resolve().parent
root = here.parents[2]
platform = root / "platforms/android"
package = Path("org/privatechannels/app")
host_source = Path("app/src/main/java") / package
prefix = "app/src/main/assets/channels"


def hash_file(source):
    return hashlib.sha256(source.read_bytes()).hexdigest()


def stage(workspace, patch):
    checkout = workspace / "patch"
    checkout.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=checkout, check=True)
    subprocess.run(
        [
            "git",
            "apply",
            "--include=" + str(host_source) + "/*.java",
            "--include=" + prefix + "/*",
            patch,
        ],
        cwd=checkout,
        check=True,
    )
    patched = checkout / host_source
    assert {path.name for path in patched.iterdir()} == {
        "ChannelsActivity.java",
        "ChannelsHostAccess.java",
    }
    assert hash_file(patched / "ChannelsHostAccess.java") == hash_file(
        root / "platforms/signal/android/ChannelsHostAccess.java"
    )
    assert b"extends PassphraseRequiredActivity" in (patched / "ChannelsActivity.java").read_bytes()
    project = workspace / "platforms/android"
    shutil.copytree(
        platform,
        project,
        ignore=shutil.ignore_patterns(
            "build", ".gradle", ".kotlin", ".idea", "local.properties", "*.iml"
        ),
    )
    shutil.copytree(checkout / prefix, workspace / "dist")
    assert len(list((workspace / "dist").iterdir())) == 7
    for asset in (workspace / "dist").iterdir():
        assert hash_file(asset) == hash_file(root / "dist" / asset.name)
    (workspace / "web").mkdir()
    shutil.copy2(workspace / "dist/icon-192.png", workspace / "web/icon-192.png")
    sources = project / "src/main/java"
    shutil.copytree(patched, sources / package, dirs_exist_ok=True)
    for name in [
        "KeyCachingService",
        "SignalStore",
        "Recipient",
        "PassphraseRequiredActivity",
        "WebViewCompat",
        "WebViewFeature",
    ]:
        src = here / (name + ".java")
        shutil.copy2(src, sources / src.name)
    shutil.copy2(
        here / "ChannelsAccessTest.java",
        project / "src/test/java" / package / "ChannelsAccessTest.java",
    )
    return project


def run(project, gradle):
    args = [
        gradle,
        "-p",
        project,
        "--no-daemon",
        "--max-workers=1",
        "--console=plain",
        "-Dorg.gradle.jvmargs=-Xmx1250m -XX:TieredStopAtLevel=1 -XX:ActiveProcessorCount=2",
    ]
    if os.getenv("CHANNEL_ANDROID_OFFLINE") == "1":
        args.append("--offline")
    if os.getenv("ROBOLECTRIC_SDK_JARS"):
        args.append(
            "-PsdkJars=" + str(Path(os.environ["ROBOLECTRIC_SDK_JARS"]).resolve(strict=True))
        )
    reports = project / "build/test-results/testDebugUnitTest"
    try:
        subprocess.run(
            [*args, "testDebugUnitTest"], cwd=project, stdout=sys.stderr, check=True, timeout=5400
        )
    except subprocess.CalledProcessError:
        for file in reports.glob("TEST-*.xml"):
            for case in ElementTree.parse(file).getroot().findall("testcase"):
                failure = case.find("failure")
                if failure is not None:
                    print("Failure:", case.attrib.get("name"), file=sys.stderr)
                    print("\n".join((failure.text or "").splitlines()[:8]), file=sys.stderr)
        raise
    checks = {}
    for name, n in [("ChannelsActivityTest", 5), ("ChannelsAccessTest", 22)]:
        xml = ElementTree.parse(
            reports / ("TEST-org.privatechannels.app." + name + ".xml")
        ).getroot()
        assert all(xml.attrib[field] == "0" for field in ("skipped", "errors", "failures"))
        tests = {case.attrib["name"] for case in xml.findall("testcase")}
        methods = sorted(name.partition("[")[0] for name in tests if name.endswith("[35]"))
        assert len(methods) == n and len(tests) == n * 2 == int(xml.attrib["tests"])
        assert set(methods).issubset(tests)
        checks[name] = methods
    return checks


def main():
    if not __debug__:
        raise SystemExit("Enable Python assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--patch", type=Path, default=root / "review/Patches/Signal-Android.patch")
    parser.add_argument("--gradle", default=os.getenv("GRADLE", "gradle"))
    args = parser.parse_args()
    gradle = shutil.which(args.gradle)
    if not gradle:
        raise SystemExit("Specify a Gradle 9.6 executable or the pinned host gradlew via --gradle")
    patch = args.patch.resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=root / "build", prefix="host-check-") as temp:
        project = stage(Path(temp), patch)
        checks = run(project, Path(gradle).resolve(strict=True))
        sources = project / "src/main/java" / package
        print(
            json.dumps(
                {
                    "patchSha256": hash_file(patch),
                    "activitySourceSha256": hash_file(sources / "ChannelsActivity.java"),
                    "accessSourceSha256": hash_file(sources / "ChannelsHostAccess.java"),
                    "simulatedApiLevels": [35, 36],
                    "testMethods": checks,
                    "total": 2 * sum(len(rows) for rows in checks.values()),
                    "matchingAssets": 7,
                    "failures": 0,
                    "scope": "Robolectric 4.16 on the Java activity and access helper from the Signal Android integration patch. Test substitutes supply host lifecycle, registration, preferences, key lock, recipient notifications and AndroidX profile selection. No actual Signal process, real Android WebView storage or renderer, device or account.",
                },
                indent=2,
            )
        )


if __name__ == "__main__":
    main()
