#!/usr/bin/env python3
"""Validate the pinned worktrees and already-built Android and Desktop outputs.

Run after the host build commands in docs/PLATFORMS.md. No builds, source
changes, network requests, local paths or build logs are part of the report.
"""

import argparse
import hashlib
import json
import re
import subprocess
import tempfile
import tomllib
from pathlib import Path

root = Path(__file__).resolve().parents[1]
bases = json.loads((root / "platforms/signal/revisions.json").read_text())
files = {
    "app.js",
    "app.css",
    "index.html",
    "icon-192.png",
    "icon-512.png",
    "manifest.webmanifest",
    "mark.svg",
}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def patch(target, name):
    def git(*args):
        return subprocess.check_output(["git", "-C", target, *args], text=True).strip()

    label = "Signal-" + name
    assert git("rev-parse", "HEAD") == bases[label]
    p = root / "build/patches" / (label + ".patch")
    git("apply", "--reverse", "--check", p)
    entries = git("apply", "--numstat", p).splitlines()
    expected = {line.split("\t")[-1] for line in entries}
    assert expected
    # Inspect only the exact integration files, because a host build can
    # update unrelated generated content or dependency caches.
    # A reverse application can succeed even with unrelated edits elsewhere
    # in a touched file. Reapply the patch to the original blobs in an empty
    # directory, then compare every byte with the host build's input files.
    with tempfile.TemporaryDirectory() as folder:
        clean = Path(folder)
        originals = git("ls-tree", "-r", "HEAD", "--", *sorted(expected))
        for entry in originals.splitlines():
            fields, item = entry.split("\t", 1)
            mode, kind, blob = fields.split()
            assert mode in {"100644", "100755"} and kind == "blob"
            assert (
                item in expected and not Path(item).is_absolute() and ".." not in Path(item).parts
            )
            output = clean / item
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(
                subprocess.check_output(["git", "-C", target, "cat-file", "blob", blob])
            )
            if mode == "100755":
                output.chmod(0o755)
        subprocess.run(["git", "apply", str(p)], cwd=clean, check=True)
        for item in expected:
            source = target / item
            assert source.is_file() and not source.is_symlink()
            assert digest(source) == digest(clean / item), item
    return {
        "base": bases[label],
        "patchSha256": digest(p),
        "reverseApplyCheck": True,
        "matchesReappliedFiles": True,
        "paths": len(expected),
    }


def assets(folder):
    assert {p.name for p in folder.iterdir()} == files
    for filename in files:
        assert digest(folder / filename) == digest(root / "dist" / filename)
    return len(files)


def android(target):
    result = patch(target, "Android")
    classes = (
        target
        / "app/build/intermediates/javac/playProdDebug/compilePlayProdDebugJavaWithJavac/classes/org/privatechannels/app"
    )
    host = classes / "ChannelsActivity.class"
    main = host.read_bytes()
    assert main.startswith(bytes.fromhex("cafebabe"))
    source = target / "app/src/main/java/org/privatechannels/app"
    policy = classes / "ChannelsHostAccess.class"
    checks = policy.read_bytes()
    assert checks.startswith(bytes.fromhex("cafebabe"))
    assert digest(source / "ChannelsHostAccess.java") == digest(
        root / "platforms/signal/android/ChannelsHostAccess.java"
    )
    for marker in [
        b"androidx/webkit/WebViewCompat",
        b"androidx/webkit/WebViewFeature",
        b"isFeatureSupported",
        b"MULTI_PROFILE",
        b"setProfile",
        b"getProfile",
        b"getAci",
        b"getPreferenceDataStore",
        b"channels.localProfileKey.v1",
        b"HmacSHA256",
        b"getRegisteredAtTimestamp",
        b"isUnauthorizedReceived",
        b"isRegistered",
        b"isRegistrationComplete",
        b"isClientDeprecated",
        b"isLocked",
        b"elapsedRealtime",
        b"postDelayed",
        b"removeCallbacks",
        b"observe",
    ]:
        assert marker in checks, marker
    for api in [
        b"org/privatechannels/app/ChannelsHostAccess",
        b"isolate",
        b"onMasterSecretCleared",
        b"setVisibility",
        b"org/thoughtcrime/securesms/PassphraseRequiredActivity",
        b"setSaveEnabled",
        b"setImportantForContentCapture",
        b"setFilterTouchesWhenObscured",
        b"addFlags",
        b"setAllowFileAccess",
        b"setAllowContentAccess",
    ]:
        assert api in main, api
    interception = (classes / "ChannelsActivity$1.class").read_bytes()
    for marker in [
        b"shouldInterceptRequest",
        b"onRenderProcessGone",
        b"releaseClient",
        b"appassets.androidplatform.net",
        b"/ohttp",
        b"getEncodedPath",
    ]:
        assert marker in interception, marker
    compiled = (
        target
        / "feature/app-settings/build/intermediates/built_in_kotlinc/debug/compileDebugKotlin/classes/org/signal/appsettings/home/AppSettingsScreenKt.class"
    )
    assert b"org.privatechannels.app.ChannelsActivity" in compiled.read_bytes()
    manifest = (target / "app/src/main/AndroidManifest.xml").read_text()
    assert re.search(
        r'<activity\b[^>]*"org\.privatechannels\.app\.ChannelsActivity"[^>]*android:exported="false"',
        manifest,
    )
    versions = tomllib.loads((target / "gradle/libs.versions.toml").read_text())["versions"]
    assert (
        'implementation("androidx.webkit:webkit:1.15.0")'
        in (target / "app/build.gradle.kts").read_text()
    )
    wrapper = (target / "gradle/wrapper/gradle-wrapper.properties").read_text()
    gradle = re.search(r"gradle-([0-9.]+)-", wrapper)
    assert gradle
    return {
        **result,
        "task": ":Signal-Android:compilePlayProdDebugJavaWithJavac",
        "gradle": gradle[1],
        "androidPlugin": versions["android-gradle-plugin"],
        "compileSdk": int(versions["compileSdk"]),
        "activityClassSha256": digest(host),
        "accessClassSha256": digest(policy),
        "activitySourceSha256": digest(source / "ChannelsActivity.java"),
        "accessSourceSha256": digest(source / "ChannelsHostAccess.java"),
        "androidxWebkit": "1.15.0",
        "compiledProfileSelection": True,
        "compiledHostChecks": True,
        "compiledSettingsEntry": True,
        "compiledPassphraseActivity": True,
        "compiledWebViewRestrictions": True,
        "compiledRendererCleanup": True,
        "matchingAssets": assets(target / "app/src/main/assets/channels"),
        "scope": "Compiled JVM output and source resources of the patched host. No production signing, account registration or launch of Signal Android.",
    }


def desktop(target):
    result = patch(target, "Desktop")
    main = target / "bundles/main.js"
    bundle = main.read_text()
    preload = target / "bundles/preload/main.js"
    preload_text = preload.read_text()
    for marker in ["channels:ready", "channels:erase"]:
        assert marker in bundle and marker in preload_text
    for marker in ["channellocal", "persist:channels-1", "lock-screen", "Channels", "channels"]:
        assert marker in bundle, marker
    start = bundle.index("persist:channels-1")
    partition = bundle[start : start + 512]
    assert re.search(r"setSpellCheckerEnabled\((?:!1|false)\)", partition)
    assert "setSpellCheckerLanguages([])" in partition
    pkg = json.loads((target / "package.json").read_text())
    assert "channels/**" in pkg["build"]["files"]

    def version(name):
        return json.loads((target / "node_modules" / name / "package.json").read_text())["version"]

    return {
        **result,
        "tasks": ["pnpm exec tsc --noEmit", "pnpm run build:rolldown:prod"],
        "desktopVersion": pkg["version"],
        "typescript": version("typescript"),
        "rolldown": version("rolldown"),
        "mainBundleSha256": digest(main),
        "preloadBundleSha256": digest(preload),
        "accountLifecycleIpcInBundles": True,
        "persistentPartitionAndLockInBundle": True,
        "dedicatedSessionSpellingDisabledInBundle": True,
        "matchingAssets": assets(target / "channels"),
        "scope": "JS bundle and packaging inputs. The unpacked Linux host, standalone Electron client and menu tests have separate records.",
    }


def ios(target):
    result = patch(target, "iOS")
    for name in [
        "PrivateChannelsClient.html",
        "ChannelsViewController.swift",
        "ChannelsLifecycle.swift",
    ]:
        actual = target / "Signal"
        if name.endswith(".swift"):
            actual = actual / "src/ViewControllers/AppSettings"
        assert digest(actual / name) == digest(root / "build/ios" / name)
    return {
        **result,
        "matchedEmbeddedDocument": True,
        "matchedSwiftController": True,
        "matchedSwiftLifecycle": True,
        "scope": "Resource and source comparisons. Swift syntax and Xcode structure are covered separately. No Apple build or runtime is claimed.",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for name in ["android", "desktop", "ios"]:
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit("Run the verifier without Python optimization flags.")
    print(
        json.dumps(
            {
                "android": android(args.android.resolve()),
                "desktop": desktop(args.desktop.resolve()),
                "ios": ios(args.ios.resolve()),
            },
            indent=2,
        )
    )
