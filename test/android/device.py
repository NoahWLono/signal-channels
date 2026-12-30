"""Build and, on request, run a disposable Android instrumentation pair.

Invoked by test/https.ts. The host uses the original unsigned evaluation APK's
DEX, assets and icon. The package name, test-only flag, signing identity
and trust configuration change. The test trusts its own CA within this
disposable package only. It installs no system trust anchors. No test
code, credentials or test CA ship in the product.

The separate --control mode checks a static HTML page and an empty Wasm
module in a tiny app that has no Channels code or network permission.
"""

import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import zipfile
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree as xml

from target import select, vacant

if not __debug__:
    raise RuntimeError("Run the Android checks with Python assertions enabled")

target = select(os.environ)
source = Path(__file__).resolve().parents[2]
control_dir = (
    tempfile.TemporaryDirectory(prefix="android-view-") if sys.argv[1:] == ["--control"] else None
)
if control_dir:
    fixture = Path(control_dir.name).resolve()
else:
    fixture = Path(sys.argv[1]).resolve()
    assert fixture.parent == source / "build" and fixture.name.startswith("https-")
host_id = "org.privatechannels.checkhost"
check_id = "org.privatechannels.devicechecks"
runtime = Path(os.environ["ANDROID_HOME"])
tools = Path(os.environ.get("BUILD_TOOLS", runtime / "build-tools/36.0.0"))
jar = Path(os.environ.get("ANDROID_JAR", runtime / "platforms/android-36/android.jar"))
stage = fixture / "android"
stage.mkdir()
key = stage / "test.jks"
host = stage / "host"
check = stage / "check"
password = secrets.token_urlsafe(30)
manifest = "AndroidManifest.xml"
ns = "{http://schemas.android.com/apk/res/android}"
xml.register_namespace("android", ns[1:-1])


def run(*args, cwd=stage, signing=False, timeout=600):
    env = os.environ.copy()
    if signing:
        env["TEMPORARY_TEST_PASSWORD"] = password
    if args[0] == "adb":
        try:
            return subprocess.check_output(
                list(map(str, args)),
                cwd=cwd,
                timeout=timeout,
                env=env,
                text=True,
                stderr=subprocess.DEVNULL,
            )
        except (OSError, subprocess.SubprocessError):
            raise RuntimeError("ADB failed during " + args[3]) from None
    return subprocess.check_output(
        list(map(str, args)), cwd=cwd, timeout=timeout, env=env, text=True
    )


def compile_app(path):
    args = ["-A", path / "assets"]
    if (path / "res").exists():
        run(tools / "aapt2", "compile", "--dir", path / "res", "-o", path / "res.zip")
        args.append(path / "res.zip")
    run(
        tools / "aapt2",
        "link",
        "-o",
        path / "base.apk",
        "-I",
        jar,
        "--manifest",
        path / manifest,
        "--min-sdk-version",
        "29",
        "--target-sdk-version",
        "36",
        "--version-code",
        "1",
        "--version-name",
        "1.0.0",
        *args,
    )
    with zipfile.ZipFile(path / "base.apk", "a") as pack:
        pack.write(path / "classes.dex", "classes.dex")
    run(tools / "zipalign", "-p", "4", path / "base.apk", path / "aligned.apk")
    apk = path / "signed.apk"
    run(
        tools / "apksigner",
        "sign",
        "--ks",
        key,
        "--ks-pass",
        "env:TEMPORARY_TEST_PASSWORD",
        "--out",
        apk,
        path / "aligned.apk",
        signing=True,
    )
    run(tools / "apksigner", "verify", apk)
    return apk


def signing_key():
    run(
        "keytool",
        "-genkeypair",
        "-alias",
        "synthetic",
        "-keyalg",
        "RSA",
        "-keysize",
        "2048",
        "-validity",
        "2",
        "-keystore",
        key,
        "-dname",
        "CN=Disposable Local Android Check",
        "-storepass:env",
        "TEMPORARY_TEST_PASSWORD",
        "-keypass:env",
        "TEMPORARY_TEST_PASSWORD",
        signing=True,
    )


def package():
    signing_key()
    for folder in [
        check / "classes",
        check / "assets",
        host / "res/xml",
        host / "res/raw",
        host / "res/drawable-nodpi",
        host / "assets/channels",
    ]:
        folder.mkdir(parents=True)
    tree = xml.parse(source / "platforms/android/src/main/AndroidManifest.xml")
    tree.getroot().set("package", host_id)
    app = tree.find("application")
    app.set(ns + "networkSecurityConfig", "@xml/test_policy")
    app.set(ns + "testOnly", "true")
    app.find("activity").set(ns + "name", "org.privatechannels.app.ChannelsActivity")
    tree.write(host / manifest, encoding="utf-8", xml_declaration=True)
    (host / "res/xml/test_policy.xml").write_text(
        '<network-security-config><base-config cleartextTrafficPermitted="false">'
        '<trust-anchors><certificates src="@raw/testca"/></trust-anchors>'
        "</base-config></network-security-config>"
    )
    shutil.copyfile(fixture / "ca.pem", host / "res/raw/testca.pem")
    shutil.copyfile(source / "web/icon-192.png", host / "res/drawable-nodpi/mark.png")
    original = source / "build/channels-unsigned.apk"
    names = ["classes.dex"] + [
        "assets/channels/" + s
        for s in [
            "app.js",
            "app.css",
            "index.html",
            "mark.svg",
            "icon-192.png",
            "icon-512.png",
            "manifest.webmanifest",
        ]
    ]
    with zipfile.ZipFile(original) as before:
        for name in names:
            contents = before.read(name)
            if name.startswith("assets/"):
                assert contents == (source / "dist" / Path(name).name).read_bytes()
            (host / name).write_bytes(contents)
        apka = compile_app(host)
        with zipfile.ZipFile(apka) as after:
            for name in names:
                assert before.read(name) == after.read(name)
    shutil.copyfile(fixture / "device.json", check / "assets/fixture.json")
    shutil.copyfile(source / "test/android" / manifest, check / manifest)
    apkb = build_test(source / "test/android/DeviceCheck.java")
    return apka, apkb, hashlib.sha256(original.read_bytes()).hexdigest()


def build_test(java):
    run(
        "javac",
        "--release",
        "11",
        "-classpath",
        jar,
        "-d",
        check / "classes",
        java,
    )
    run(
        tools / "d8",
        "--release",
        "--min-api",
        "29",
        "--lib",
        jar,
        "--output",
        check,
        *sorted((check / "classes").rglob("*.class")),
    )
    return compile_app(check)


def instrument(serial):
    """Show only known test stages while the device is busy. Do not log device output."""
    expected = [
        "launch",
        "secure-entry",
        "create-profile",
        "subscribe",
        "read-only-decryption",
        "custom-timer",
        "publish",
        "lock-and-unlock",
    ]
    command = ["adb", "-s", serial, "shell", "am", "instrument", "-w", check_id + "/.DeviceCheck"]
    seen = []
    results = []
    with subprocess.Popen(
        command,
        cwd=stage,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
    ) as proc:
        # On builders without virtualization, a single WebView launch can take
        # many minutes. Preserve a wall-clock limit even if Android stops replying.
        deadline = threading.Timer(7200, proc.kill)
        deadline.start()
        try:
            for line in proc.stdout:
                phase = re.fullmatch(r"INSTRUMENTATION_STATUS: phase=([a-z-]+)", line.strip())
                if phase and phase[1] in expected:
                    seen.append(phase[1])
                    print("Android check", phase[1], flush=True, file=sys.stderr)
                if line.startswith("INSTRUMENTATION_RESULT: "):
                    results.append(line)
            status = proc.wait()
        finally:
            deadline.cancel()
    output = "".join(results)
    if status != 0 or seen != expected or "INSTRUMENTATION_RESULT: checks=PASS" not in output:
        failure = re.findall(r"INSTRUMENTATION_RESULT: (?:failed|type)=([A-Za-z-]{1,60})", output)
        raise RuntimeError("Android test did not finish successfully " + str(failure))
    version = re.search(r"INSTRUMENTATION_RESULT: webviewVersion=([0-9.]+)", output)
    api = re.search(r"INSTRUMENTATION_RESULT: api=([0-9]+)", output)
    assert version and api
    return int(api[1]), version[1], seen


def exercise(device, apka, apkb):
    serial = device.serial

    def adb(*args, timeout=600):
        return run("adb", "-s", serial, *args, timeout=timeout)

    expected_api = device.check(adb)
    relay = json.loads((fixture / "device.json").read_text())["connection"]["relay"]
    url = urlsplit(relay)
    assert (
        url.scheme == "https" and url.hostname == "127.0.0.1" and url.port and url.path == "/ohttp"
    )
    tunnel = "tcp:" + str(url.port)
    vacant(adb, host_id, tunnel)
    vacant(adb, check_id)
    installed = []
    adb("reverse", "--no-rebind", tunnel, tunnel)
    try:
        for apk, app_id in [(apka, host_id), (apkb, check_id)]:
            # Stage the full file before installation. Slow software emulators
            # can otherwise exceed the incremental installer's data deadline.
            assert "Success" in adb("install", "--no-streaming", "-t", apk, timeout=2400)
            installed.append(app_id)
            print("Installed test package", app_id, flush=True, file=sys.stderr)
        api, version, phases = instrument(serial)
        assert api == expected_api
        return {
            "target": device.description,
            "executed": True,
            "androidApi": api,
            "androidWebView": version,
            "completedPhases": phases,
            "checks": [
                "secure origin",
                "first-run profile",
                "timed read-only follow",
                "custom three-day timer",
                "publish",
                "lock and unlock",
            ],
            "scope": "Synthetic channel and loopback Caddy service with per-test CA. Identical DEX and seven assets in a test-only package, fresh identity and certificate trust policy. No Signal account or live service.",
        }
    finally:
        # Only remove packages installed in this test, never pre-existing apps.
        cleanup_errors = []
        for app_id in reversed(installed):
            try:
                assert "Success" in adb("uninstall", app_id, timeout=1200)
            except (AssertionError, RuntimeError, subprocess.SubprocessError, OSError):
                cleanup_errors.append(app_id)
        adb("reverse", "--remove", tunnel)
        if cleanup_errors:
            raise RuntimeError(
                "Check the dedicated test device. Cleanup failed for " + str(cleanup_errors)
            )


def control(device):
    folder = source / "test/android/control"
    pkg = "local.webview.control"
    assert not xml.parse(folder / manifest).findall("uses-permission")
    signing_key()
    (check / "classes").mkdir(parents=True)
    (check / "assets").mkdir()
    shutil.copyfile(folder / manifest, check / manifest)
    apk = build_test(folder / "ControlActivity.java")
    if device is None:
        return {"compiled": True, "executed": False}
    serial = device.serial

    def adb(*args):
        return run("adb", "-s", serial, *args, timeout=2400).strip()

    api = device.check(adb)
    vacant(adb, pkg)
    expected = ["LAUNCH", "LOAD", "PAGE", "TEXT", "API", "EMPTY_MODULE", "DONE"]
    known = set(expected) | {"CRASH", "STOP", "TEXT_FAIL", "API_FAIL", "MODULE_FAIL"}
    seen = []
    assert "Success" in adb("install", "--no-streaming", "-t", apk)
    try:
        log = [
            "adb",
            "-s",
            serial,
            "logcat",
            "-b",
            "main",
            "-v",
            "raw",
            "-T",
            "1",
            "-s",
            "LocalViewTest:I",
        ]
        with subprocess.Popen(
            log, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, errors="replace"
        ) as proc:
            deadline = threading.Timer(2700, proc.kill)
            deadline.start()
            try:
                assert "Starting:" in adb("shell", "am", "start", "-n", pkg + "/.ControlActivity")
                for raw in proc.stdout:
                    value = raw.strip()
                    if value not in known or (not seen and value != "LAUNCH"):
                        continue
                    seen.append(value)
                    print("WebView control", value, file=sys.stderr, flush=True)
                    if value in {"DONE", "CRASH", "STOP"}:
                        break
            finally:
                deadline.cancel()
                if proc.poll() is None:
                    proc.terminate()
    finally:
        assert "Success" in adb("uninstall", pkg)
    return {
        "target": device.description,
        "androidApi": api,
        "compiled": True,
        "executed": True,
        "observed": seen,
        "success": seen == expected,
        "testPackageRemoved": True,
        "scope": "Standalone WebView control, no Channels resources. Local HTML first, then script evaluation and an empty WebAssembly module. No INTERNET permission.",
    }


if __name__ == "__main__" and control_dir:
    with control_dir:
        report = control(target)
        print(json.dumps(report, indent=2))
        if report["executed"] and not report["success"]:
            raise SystemExit(1)
elif __name__ == "__main__":
    host_apk, test_apk, original_hash = package()
    result = {
        "compiled": True,
        "signedTestPackages": 2,
        "sameDex": True,
        "sameAssets": 7,
        "originalUnsignedSha256": original_hash,
    }
    if target:
        result.update(exercise(target, host_apk, test_apk))
    else:
        result.update(
            executed=False, scope="Packaging and byte comparisons only. No Android runtime check."
        )
    (fixture / "android-result.json").write_text(json.dumps(result, indent=2))
