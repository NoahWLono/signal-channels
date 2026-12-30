"""Run an optional loopback XCTest in one new, disposable iOS Simulator.

Use via test/https.ts on a Mac. Never targets a named user device or alters
host trust. The TLS root exists only in this newly created simulator.
Use --parse on other Swift hosts to check assembly of the test source.
"""

import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

here = Path(__file__).resolve().parent
source = here.parents[1]
built = source / "build/ios"
program = here / "relay-flow.js"
tests = "ChannelsHostTests.swift"


def write_test(parent, data):
    target = parent / "ios-test"
    shutil.copytree(
        built, target, ignore=shutil.ignore_patterns("xcuserdata", "*.xcuserstate", "build")
    )
    hook = (here / "RelayChecks.swift").read_text()
    for name, value in [("PROGRAM", program.read_bytes()), ("FIXTURE", data)]:
        marker = "CHANNEL_TEST_" + name
        assert hook.count(marker) == 1 and 0 < len(value) < 32768
        hook = hook.replace(marker, base64.b64encode(value).decode("ascii"))
    with (target / tests).open("a") as file:
        file.write("\n" + hook)
    for path in (
        built / "ChannelsViewController.swift",
        built / "ChannelsLifecycle.swift",
        built / "PrivacyInfo.xcprivacy",
        built / "ChannelsApplication.swift",
        built / "PrivateChannelsClient.html",
    ):
        assert path.read_bytes() == (target / path.name).read_bytes()
    pbx = (target / "Channels.xcodeproj/project.pbxproj").read_text()
    assert "ChannelsHostTests.swift in Sources" in pbx
    return target


def parse():
    # Parse the conditional simulator code as well as the standalone tests.
    with tempfile.TemporaryDirectory(dir=source / "build") as tmp:
        app = write_test(Path(tmp), b'{"synthetic":true}')
        subprocess.run(
            [
                "swiftc",
                "-frontend",
                "-parse",
                "-target",
                "arm64-apple-ios17.0-simulator",
                tests,
                "ChannelsViewController.swift",
                "ChannelsLifecycle.swift",
                "ChannelsApplication.swift",
            ],
            cwd=app,
            check=True,
        )
    print(
        json.dumps(
            {
                "assembledTestSourceParsed": True,
                "relayFlowSha256": hashlib.sha256(program.read_bytes()).hexdigest(),
                "scope": "Swift parsing of the temporary test source only. No type check, SDK build, simulator or device run.",
            },
            indent=2,
        )
    )


def execute(workspace):
    if sys.platform != "darwin":
        raise SystemExit("This invocation needs a Mac with Xcode 16 or newer")
    assert workspace.parent == source / "build" and re.fullmatch(
        r"https-[a-zA-Z0-9]{6}", workspace.name
    )
    runtime = os.environ["CHANNEL_IOS_RUNTIME"]
    device = os.environ["CHANNEL_IOS_DEVICE"]
    version = re.fullmatch(
        r"com\.apple\.CoreSimulator\.SimRuntime\.iOS-(\d+)(?:-\d+){1,2}", runtime
    )
    assert version and int(version[1]) >= 17
    assert re.fullmatch(
        r"com\.apple\.CoreSimulator\.SimDeviceType\.i(?:Phone|Pad)[A-Za-z0-9.-]{1,80}", device
    )
    data = (workspace / "device.json").read_bytes()
    assert re.fullmatch(
        r"https://127\.0\.0\.1:[0-9]{1,5}/ohttp", json.loads(data)["connection"]["relay"]
    )
    app = write_test(workspace, data)
    output = workspace / "checks.xcresult"

    def sim(*args, timeout=120):
        return subprocess.check_output(
            ["xcrun", "simctl", *args], text=True, timeout=timeout
        ).strip()

    def devices():
        by_runtime = json.loads(sim("list", "devices", "--json"))["devices"]
        return {
            row["udid"].upper(): (os_name, row["name"])
            for os_name, rows in by_runtime.items()
            for row in rows
        }

    existing = devices()
    label = "Channels-check-" + uuid.uuid4().hex
    udid = str(uuid.UUID(sim("create", label, device, runtime))).upper()
    if udid in existing or devices().get(udid) != (runtime, label):
        raise RuntimeError("Could not identify a newly created isolated simulator")
    try:
        sim("bootstatus", udid, "-b", timeout=600)
        sim("keychain", udid, "add-root-cert", str(workspace / "ca.pem"))
        subprocess.run(
            [
                "xcodebuild",
                "-scheme",
                "Channels",
                "-project",
                "Channels.xcodeproj",
                "-configuration",
                "Debug",
                "-destination",
                "platform=iOS Simulator,id=" + udid,
                "-parallel-testing-enabled",
                "NO",
                "-derivedDataPath",
                str(workspace / "derived"),
                "-resultBundlePath",
                str(output),
                "test",
                "-only-testing:ChannelsHostTests/ChannelsHostTests/testTimedRelayOnFreshSimulator",
            ],
            cwd=app,
            check=True,
            timeout=1500,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        summary = json.loads(
            subprocess.check_output(
                ["xcrun", "xcresulttool", "get", "test-results", "summary", "--path", str(output)],
                text=True,
                timeout=120,
            )
        )
        assert (
            summary["passedTests"] == 1 and summary["failedTests"] == summary["skippedTests"] == 0
        )
    finally:
        if devices().get(udid) != (runtime, label):
            raise RuntimeError(
                "Simulator identity changed. Check the disposable simulator " + label
            )
        try:
            sim("shutdown", udid)
        finally:
            sim("delete", udid)
        assert udid not in devices()
    (workspace / "ios-result.json").write_text(
        json.dumps(
            {
                "simulatorTestPassed": True,
                "simulatorDeleted": True,
                "deviceType": device,
                "runtime": runtime,
                "timersSeconds": [259200, 60],
                "relayFlowSha256": hashlib.sha256(program.read_bytes()).hexdigest(),
                "scope": "New Simulator with a temporary local CA, test-only fixture, real WKWebView and loopback service. A controller reload, not process death. No phone or production signing.",
            }
        )
    )


if __name__ == "__main__":
    if not __debug__ or len(sys.argv) != 2:
        raise SystemExit("Run via test/https.ts with assertions enabled, or use --parse")
    if sys.argv[1] == "--parse":
        parse()
    else:
        execute(Path(sys.argv[1]).resolve())
