#!/usr/bin/env python3
"""Verify the checked-in public review materials using Python 3.11+.

This checks report consistency, not the authenticity of a checkout or the
security of a protocol. --refresh copies only the listed public build files.
"""

import argparse
import hashlib
import json
import re
import shutil
from pathlib import Path

root = Path(__file__).resolve().parents[1]
review = root / "review"
pinfile = root / "platforms/signal/revisions.json"
versions = json.loads(pinfile.read_text())
public = {
    "Channels-review.pdf": "Channels-review.pdf",
    "Delivery-calculator.html": "Delivery-calculator.html",
    "SBOM.cdx.json": "inventory/SBOM.cdx.json",
    "Rust-notices.txt": "inventory/Rust-notices.txt",
    "Third-party.txt": "NOTICES.txt",
}
for platform in ["Android", "Desktop", "iOS"]:
    public["Patches/Signal-" + platform + ".patch"] = "patches/Signal-" + platform + ".patch"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def evidence(name):
    return json.loads((root / "evidence" / (name + ".json")).read_text())


def check_preparation(files, name, slots):
    result = evidence(name)
    assert result["sourceSHA256"] == digest(root / "ops/prepare-restore.ts")
    assert result["packagedSHA256"] == files["core"]["Recovery/prepare-restore.mjs"]["sha256"]
    assert result["initialSlots"] == slots
    assert slots - result["eligibleAfterSweep"] == result["expiredLeases"] == 4096
    assert result["spentRows"] == result["encryptedBodies"] == [2, 1]
    assert result["prunedOldHeaders"] == 1 and result["retainedHeaders"] == 3
    assert result["elapsedTimerSeconds"] == 60 and result["longerTimerSeconds"] == 259200
    assert result["visibleAfterRecovery"] == [1, 3] and not result["promoted"]
    assert result["unchangedSource"] and result["checkedFirstAnchor"] and result["matchedAuthorTip"]
    assert result["ciphertextMarkerInOriginal"] and not result["ciphertextMarkerInCandidate"]
    assert result["candidateFileMode"] == "0600" and result["candidateDirectoryMode"] == "0700"
    assert result["remainingFreePages"] == 0 and result["successfulPreparations"] == 1
    assert result["competingPreparations"] == 2 and len(set(result["rejected"])) == 10
    assert "bad signature on overdue history" in result["rejected"]
    assert "earlier valid snapshot with current approval" in result["rejected"]
    return result


def check_elapsed():
    live = evidence("elapsed-timers")
    assert live["edgeTls"] == live["gatewayTls"] == "1.3" and live["ledger"] == "mutual TLS 1.3"
    assert live["serviceProcesses"] == 3 and live["proxyProcesses"] == 2
    assert (
        live["verifiedDecryption"]
        and live["privatePathsHidden"]
        and live["selectedLogMarkersAbsent"]
    )
    run = live["elapsedTimers"]
    assert run["observedSeconds"] >= run["timerSeconds"] == 28800
    assert run["pollSeconds"] == 150 and run["refreshes"] == 193
    assert run["utcCredentialWindows"] == run["multipleExchangeRefreshes"] == 33
    assert run["singleExchangeRefreshes"] == 160 and run["encryptedActiveReaderRequests"] == 226
    assert run["encryptedBodyRows"] == [2, 1] and run["visiblePostsAfterCatchUp"] == [0, 2]
    assert run["originalSignedHeadersUnchanged"] and run["noExpiredBodyOnWire"]
    assert run["linkedRenewalRejectedAfterDeparture"] and run["prunedOnVaultUnlock"]
    assert run["verifiedThroughGap"] and run["remaining"] == 0


def check_day_boundaries(files):
    trial = evidence("channel-days")
    assert trial["serviceSHA256"] == files["core"]["Service/server.mjs"]["sha256"]
    assert trial["clientSHA256"] == files["core"]["Service/dist/app.js"]["sha256"]
    assert trial["customDays"] == [1, 3, 28, 90]
    assert trial["rejectedDayEntries"] == ["0", "-1", "1.5", "91"]
    assert trial["simulatedStart"] == "2027-03-13T17:07:15.000+00:00"
    writer, reader = trial["publisherAndReader"]
    assert writer["zone"] == "America/New_York" and reader["zone"] == "Pacific/Auckland"
    assert writer["utcOffsetMinutes"] == [-300, -240, -240, -240, -240]
    assert reader["utcOffsetMinutes"] == [780, 780, 780, 720, 720]
    assert writer["deadlines"][1] == "Disappears Mar 16, 2027 at 1:07 PM"
    assert reader["deadlines"][1] == "Disappears Mar 17, 2027 at 6:07 AM"
    assert trial["offlineUnlocks"] == 16 and len(trial["boundaries"]) == 8
    for step, record in enumerate(trial["boundaries"]):
        day, exact = divmod(step, 2)
        assert record["day"] == trial["customDays"][day] and record["offsetMs"] == exact - 1
        live = list(range(1 + day + exact, 5))
        assert record["visibleToEach"] == [0, *live, 5] and record["bodyRows"] == live
    assert trial["signedPostsRetained"] == 6 and trial["dormantReaderAfter90Days"] == [0, 5]


def check_lost_replies(files):
    loss = evidence("lost-replies")
    assert loss["serviceSHA256"] == files["core"]["Service/server.mjs"]["sha256"]
    assert loss["clientSHA256"] == files["core"]["Service/dist/app.js"]["sha256"]
    browsers = [("Chromium", "WebKit"), ("WebKit", "Chromium")]
    for run, (publisher, reader) in zip(loss["runs"], browsers, strict=True):
        assert (run["publisher"], run["reader"]) == (publisher, reader)
        assert run["publisherEngine"] and run["readerEngine"]
        assert run["withheldHttp200"] == [
            "create",
            "join",
            "timed publish",
            "cold refresh",
            "warm refresh",
            "leave",
        ]
        assert run["peakSubscriptions"] == run["spentRows"] == 1
        assert run["signedPosts"] == 4 and run["remaining"] == run["pageErrors"] == 0
        assert run["timedBodies"] == [1, 0, 0] and run["visibleBeforeLeaving"] == [0, 2, 3]
        assert run["readBeforePublisherAcknowledgement"] and run["stableTipsOnRetry"]


def check_timing():
    for name, version in [("http-timing", "v24.22.3"), ("http-timing-minimum", "v24.14.0")]:
        control = evidence(name)
        assert control["sourceSHA256"] == digest(root / "test/http-timing.mjs")
        assert control["node"] == version and control["platform"] == "linux"
        cases = [(0, 1000), (900, 1000)] + [(6300, 1000), (6300, 4000)] * 3
        for result, (pause, buffer) in zip(control["trials"], cases, strict=True):
            assert result["pauseMs"] == pause and result["heldMs"] >= pause - 1
            assert result["idleMs"] == 5000 and result["bufferMs"] == buffer
            assert result["first"] == result["third"] == "ok"
            timed_out = pause > 5000 + buffer
            assert result["second"] == ("ECONNRESET" if timed_out else "ok")
            assert result["timeouts"] == int(timed_out)
            assert result["connections"] == 1 + timed_out and result["replies"] == 3 - timed_out


def check_stalled(files):
    trial = evidence("stalled")
    assert trial["serviceSHA256"] == files["core"]["Service/server.mjs"]["sha256"]
    assert trial["sourceSHA256"] == digest(root / "test/stalled.ts")
    assert trial["node"] == "v24.22.3"
    for run, pause in zip(trial["runs"], [900, 6300], strict=True):
        assert run["pauseMs"] == pause and run["heldMs"] >= pause - 1
        assert run["idleMs"] == 5000 and run["bufferMs"] == 1000
        assert run["observedMs"] >= run["timerMs"] == 60000
        accepted = pause == 900
        assert run["firstPublish"] == ("accepted" if accepted else "NETWORK")
        assert run["receivedForPublish"] == run["bodiesBeforeRetry"] == int(accepted)
        assert run["postsBeforeRetry"] == 1 + accepted
        assert run["visibleBeforeExpiry"] == ([0, 1] if accepted else [0])
        assert (run["timeouts"] == 0) == accepted
        assert run["bodiesAfterRetry"] == run["remaining"] == 0 and run["stableTipOnRetry"]
        assert run["signedPosts"] == 3 and run["positionsAfterRecovery"] == [0, 2]


def check_occupied(capacity):
    fixture = evidence("occupied")
    assert fixture["gatewayTls"] == fixture["edgeTls"] == "1.3"
    assert fixture["ledger"] == "mutual TLS 1.3" and fixture["preprovisionedLedger"]
    assert fixture["serviceProcesses"] == 3 and fixture["proxyProcesses"] == 2
    assert fixture["privatePathsHidden"] and fixture["selectedLogMarkersAbsent"]
    run = fixture["busyRoster"]
    assert run["roster"] == run["finalCount"] == capacity
    width = run["activeClients"]
    assert run["bulkTicketRows"] + width == capacity and width == 48
    assert run["waves"] == run["wholeWave"]["count"] == 97 and run["pollSeconds"] == 150
    assert run["observedSeconds"] >= 14400
    assert run["refreshes"] == 97 * width and run["emptyRefreshes"] == 76 * width
    assert run["signedPosts"] == 22 and run["verifiedDeliveries"] == 22 * width
    single = run["singleExchange"]["count"]
    multiple = run["multipleExchanges"]["count"]
    assert single + multiple == run["refreshes"] and multiple >= 16 * width
    assert single > 0 and run["encryptedRefreshRequests"] >= single + 2 * multiple
    assert run["utcCredentialWindows"] >= 16 and run["overflowChecks"] == 2
    assert run["slotsReleasedAndReplaced"] == width
    assert run["outageReported"] and run["retriedWithoutDuplication"]
    assert run["expiredAttachmentRemoved"] and run["offlineCatchUpAfterExpiry"]
    for metric in ["singleExchange", "multipleExchanges", "wholeWave"]:
        time = run[metric]
        assert 0 < time["medianMs"] <= time["p95Ms"] <= time["p99Ms"] <= time["maxMs"]
    backup = run["adminSnapshot"]
    assert backup["validation"] == "PASS" and backup["matchedPublisherTip"]
    assert 1 <= backup["signedPrefixLength"] <= run["signedPosts"]
    assert backup["writeReturnedDuringCopy"] and backup["roster"] == capacity
    assert 0 <= backup["bytesBeforePublish"] <= backup["bytesAfterPublish"] < backup["sourceBytes"]
    assert not backup["gatewayKeyIncluded"]


def check_desktop_accounts(archive, files):
    app = evidence("desktop-account")
    assert app["platform"] == archive["platform"] == "linux"
    assert app["architecture"] == archive["architecture"] == "x64"
    assert app["electron"] == archive["electron"] and app["hostVersion"] == archive["version"]
    for bundle in ["mainBundleSha256", "preloadBundleSha256"]:
        assert app[bundle] == archive[bundle]
    assert app["serviceSha256"] == files["core"]["Service/server.mjs"]["sha256"]
    assert app["transportInterfaces"] == ["lo"] and app["issues"] == 0
    assert app["mockLinkedProfiles"] == app["unlinkClosedAndHidMenu"] == 2
    assert app["syntheticAccounts"] == 3 and app["linkScreenChecks"] == 4
    assert app["signInMenusAbsent"] and app["menuAfterLink"] and app["reusedWindow"]
    assert app["sandboxed"] and app["partitionSeparate"] and app["mainWindowHideClosedChannels"]
    assert app["fingerprintMatched"] and app["subscriptionCounts"] == [0, 1, 0]
    assert app["timersSeconds"] == [259200, 60, 259200] and app["beforeHide"] == [0, 1]
    assert app["afterReopen"] == app["afterAppRestart"] == [0, 2]
    assert app["lockedOnReopen"] and app["lockedOnRestart"] and app["readOnly"]
    assert not app["expiredTextObservedAfterUnlock"] and app["visibleHostPostMarkers"] == 0
    assert app["passphraseRequiredOnSameAccountRelink"]
    assert app["confirmedAccountSwitch"] and app["freshSetupForReplacement"]
    assert app["requests"]["publisher"] > 0 and app["requests"]["reader"] > 0


def check_verified(capacity):
    # The issuer and sources cover the three large independent fixtures.
    inputs = evidence("verified-inputs")
    assert inputs["issuerSHA256"] == evidence("reproduction")["sha256"]["channels-issuer"]
    check = {
        "test/verified.ts",
        "package-lock.json",
        "engine/Cargo.lock",
        "native/Cargo.lock",
    }
    for pattern in ["src/*.ts", "engine/pkg/*", "engine/src/*.rs", "native/src/*.rs"]:
        check.update(p.relative_to(root).as_posix() for p in root.glob(pattern) if p.is_file())
    assert len(check) == 25
    assert inputs["sourceSHA256"] == {name: digest(root / name) for name in check}
    profiles = {
        "verified": (capacity, 4, 16, "in-process"),
        "verified-http": (1024, 2, 8, "OHTTP loopback"),
        "verified-ohttp": (1_000_000, 8, 128, "OHTTP loopback"),
    }
    for name, (total, workers, maximum, transport) in profiles.items():
        measured = evidence(name)
        assert measured["transport"] == transport and measured["verifier"] == "native"
        assert measured["node"] == "v24.22.3" and measured["platform"] == "linux"
        assert measured["gatewayWorkers"] == workers and measured["maximumReadsInFlight"] == maximum
        assert (
            measured["distinctSubscriptions"]
            == measured["acceptedPresentations"]
            == measured["verifiedAndDecryptedTimedPosts"]
            == total
        )
        issued = measured["successfulIssuanceChecks"]
        assert issued >= total
        assert measured["postRows"] == measured["attachmentRows"] == 1
        calls = measured["encryptedHttpRequests"]
        if transport == "in-process":
            assert calls == 0
        else:
            assert calls >= total + issued
        seconds = measured["readElapsedSeconds"]
        assert 0 < seconds < 3 * 86400 and measured["setupSeconds"] > 0
        assert abs(measured["readsPerSecond"] - total / seconds) <= 0.00501

    log = evidence("verification-attempts")
    assert log["observerSHA256"] == digest(root / "test/verified-diagnostics.mjs")
    assert log["node"] == "v24.22.3" and log["platform"] == "linux"
    attempts = log["attempts"]
    assert set(attempts) == {"verified-ohttp", "verified-ohttp-full"}
    assert [x["completedDistinct"] for x in attempts["verified-ohttp"][:3]] == [
        163_840,
        516_096,
        778_240,
    ]
    assert [x["completedDistinct"] for x in attempts["verified-ohttp-full"][:2]] == [0, 573_440]
    assert [x["exit"] for x in attempts["verified-ohttp"][:3]] == [134, 1, 134]
    assert [x["exit"] for x in attempts["verified-ohttp-full"][:2]] == [1, 1]
    for name, records in attempts.items():
        partial = name == "verified-ohttp-full"
        total = capacity if partial else profiles[name][0]
        workers = 8
        previous = [0] * workers
        for i, record in enumerate(records):
            through = record["throughByRange"]
            assert len(through) == workers
            assert all(a <= b <= total // workers for a, b in zip(previous, through, strict=True))
            assert sum(through) == record["completedDistinct"]
            if partial and i == len(records) - 1:
                assert record["exit"] is None and record["outcome"] == "in progress at export"
                assert record["target"] == total and sum(through) == 2_308_096 < total
                assert record["observer"] and record["maxOldSpaceSizeMiB"] == 384
                break
            assert record["lastPrintedCount"] <= sum(through)
            previous = through
            status = record["exit"]
            assert (status == 0) == (i == len(records) - 1)
            assert (
                record["outcome"]
                == {
                    0: "completed",
                    1: "NETWORK",
                    134: "Node assertion in EC key generation callback",
                }[status]
            )
            assert record["maxOldSpaceSizeMiB"] == (384 if i else None)
            assert record["observer"] == (i >= 2)
            if record["observer"]:
                stats = record["diagnostics"]
                assert 0 <= stats["workersReporting"] <= workers
                if stats["workersReporting"]:
                    assert stats["created"] >= stats["completed"] + stats["errors"]
                    assert stats["maxLoopDelayMs"] >= 0 and stats["maxCompletedMs"] >= 0
        if not partial:
            assert sum(previous) == total
            final = records[-1]["diagnostics"]
            assert final["workersReporting"] == 8 and final["errors"] == 0
            assert final["created"] == final["completed"] == 444936
    sample = attempts["verified-ohttp"][2]["diagnostics"]
    assert (
        sample["workersReporting"] == 1
        and sample["errors"] == 16
        and sample["maxLoopDelayMs"] == 6090
    )
    assert [s["category"] for s in sample["sampledErrors"]] == ["ECONNRESET"] * 3
    assert [s["durationMs"] for s in sample["sampledErrors"]] == [6156, 6194, 6195]


def check_metrics():
    files = evidence("delivery-files")
    assert len(files["core"]) == 47 and len(files["extras"]) == 72
    for item in json.loads((root / "scripts/runtime-lock.json").read_text()):
        assert files["extras"][item["folder"] + "/" + item["name"]]["sha256"] == item["sha256"]
    minimum = evidence("minimum-node")
    assert check_preparation(files, "restore-minimum", 8192)["node"] == minimum["node"]
    assert minimum["node"] == minimum["https"]["node"] == "v24.14.0"
    assert (
        minimum["https"]["verifiedDecryption"] and minimum["https"]["upstreamOutageStatus"] == 502
    )
    for sample, size in [("sourceTests", 41), ("packagedTests", 11)]:
        observed = minimum[sample]
        assert observed["pass"] == observed["tests"] == size
        assert not any(observed[key] for key in ["fail", "cancelled", "skipped", "todo"])
    for name, value in minimum["packagedDigests"].items():
        assert files["core"]["Service/" + name]["sha256"] == value
    capacity = evidence("capacity")
    assert capacity["winners"] == 1 and capacity["deniedFull"] == 7
    assert capacity["slots"] == 5_000_000 and capacity["overflow"] == "FULL"
    assert capacity["databaseConstraint"] == capacity["restart"] == "PASS"
    assert check_preparation(files, "restore-preparation", capacity["slots"])["node"] == "v24.22.3"
    check_occupied(capacity["slots"])
    for fixture in ["fanout", "timed-fanout"]:
        walk = evidence(fixture)
        assert walk["subscribers"] == walk["authenticatedLocalReads"] == capacity["slots"]
        assert walk["postRows"] == 1 and walk["allEnvelopesMatch"]
    timed = evidence("timed-fanout")
    assert timed["timerDays"] == 3 and timed["expiredAttachmentRows"] == 0
    check_verified(capacity["slots"])
    bench = evidence("credentials")
    assert (
        bench["sample"] == 512 and bench["interoperation"] == bench["overlapAndShutdown"] == "PASS"
    )
    for engine in ["native", "wasm"]:
        for task in ["verify", "issue", "verifyBurst", "issueBurst"]:
            assert bench[engine][task]["count"] == bench["sample"]
    wave = evidence("expiry-wave")
    assert wave["cleanupBatches"] == [500, 500, 1] and wave["expiredHiddenBeforeSweep"]
    assert wave["tipMatches"] and wave["remainingAttachments"] == 1
    check_elapsed()
    check_day_boundaries(files)
    check_lost_replies(files)
    check_timing()
    check_stalled(files)
    stored = evidence("storage-lifetime")
    assert stored["profiles"] == 2 and stored["timerSeconds"] == [259200, 60]
    assert stored["lockedSnapshotFields"] == ["data", "iv", "revision", "salt"]
    assert stored["cachedFilesMatchingBuild"] == {"chromium": 7, "webkit": 7}
    assert stored["otherWebStorageEntries"] == stored["appCookies"] == 0
    assert stored["deviceStringMarkersAbsent"] == 9 and stored["ledgerStringMarkersAbsent"] == 8
    assert stored["publicHandleAndCommitmentObserved"]
    assert stored["unchangedWhileLocked"] and stored["changedOnOfflineUnlock"]
    assert stored["visibleAfterUnlock"] == 1 and stored["signedHeaders"] == 2
    assert stored["liveAttachmentRows"] == [2, 1] and stored["backupAttachmentRows"] == [2, 2]
    idle = evidence("auto-lock")
    assert idle["subscriptions"] == 3 and idle["postRows"] == 4
    assert idle["timerSeconds"] == [259200, 60, 259200, 259200]
    assert idle["quietObservationSeconds"] >= 185 and idle["positionsAfterUnlock"] == [0, 2, 3]
    assert set(idle["readers"]) == {"electron", "chromium", "webkit"}
    assert 44900 <= idle["readers"]["electron"]["hiddenLockMs"] < 65000
    for row in idle["readers"].values():
        assert row["idleRequests"] > 0 and row["requestsAfterUnlock"] >= 2
        assert row["lockedRequests"] == row["unexpectedRequests"] == 0
        events = row["timing"]
        assert events["activity"] == events["hidden"] == events["errors"] == 0
        assert 0 < events["expired"] < 75000 and events["expired"] < events["delivered"] < 230000
        assert 299900 <= events["locked"] < 335000
    upgrade = evidence("upgrade")
    assert (
        upgrade["sourceSchema"] == 1
        and upgrade["targetSchema"] == evidence("fanout")["schema"] == 3
    )
    assert upgrade["subscribers"] == capacity["slots"] and upgrade["readSpots"] == 5
    assert upgrade["overflow"] == "FULL" and upgrade["archiveVerification"] == "PASS"
    restore = evidence("recovery")
    assert restore["initialSubscriptions"] == restore["activeAfterRefill"] == capacity["slots"]
    assert restore["readmittedAfterRestart"] == sum(restore["sweepBatches"]) == 4096
    assert restore["verifiedTicketSamples"] == 5 and restore["startupRosterAudits"] == 2
    assert restore["fullIndexAndSchemaChecks"] == "PASS" and restore["postRows"] == 1
    assert restore["originalHeadPreserved"] and restore["offlineIntegrityAfterRefill"] == "PASS"
    assert not restore["gatewayKeyIncluded"]
    soak = evidence("soak")
    assert soak["verifiedDeliveries"] == 3 * soak["readers"] and soak["remaining"] == 0
    assert soak["verifiedExpiredHeaders"] == soak["readers"] == 2048
    assert soak["startupRosterAudit"] and soak["signedPostRows"] == 4
    assert soak["encryptedAttachmentRows"] == 1 and soak["overlap"] == 32
    expired = soak["expiredBeforeRestart"]
    assert expired["timerSeconds"] == 60 and expired["retainedSignedHeaders"] == 1
    assert expired["remainingBodyRows"] == 0 and expired["clock"] == "real elapsed time"
    assert soak["finalConsistency"] == soak["gatewayRestartWithFullRoster"] == "PASS"
    tls = evidence("https")
    assert tls["verifiedDecryption"] and tls["gatewayTls"] == tls["edgeTls"] == "1.3"
    assert tls["pinnedBrowser"]["timedTextVerifiedReadOnly"]
    assert (
        tls["pinnedBrowser"]["tlsCertificateValidation"]
        and tls["pinnedBrowser"]["tunnelWithoutCookieOrReferrer"]
    )
    assert (
        tls["android"]["compiled"]
        and tls["android"]["sameDex"]
        and tls["android"]["sameAssets"] == 7
    )
    linked = evidence("linked")["linked"]
    assert linked["androidAssetsFromApk"] == 7 and linked["directChromiumTls"]
    assert linked["channels"] == linked["activeSubscriptions"] == 1
    assert linked["readerDevices"] == 2 and linked["afterLeave"] == 0
    assert linked["timerSeconds"] == [259200, 60, 259200]
    assert linked["offlineWebKitExpiry"] and linked["laterPostReadOnBoth"]
    assert linked["pageOrUnexpectedRequestErrors"] == 0
    assert linked["encryptedPostsToRelay"] == linked["http200Replies"]
    assert [profile["stage"] for profile in linked["desktop"]] == ["link", "reopen"]
    assert linked["desktop"][0]["lockedBeforeExit"]
    assert linked["desktop"][1]["lockedAtStart"] and not linked["desktop"][1]["expiredTextObserved"]
    for profile in linked["desktop"]:
        assert profile["readOnly"] and profile["matchingOrderedPosts"] == 2
    for name, count in [("publisherTransport", 10), ("streamCheck", 26)]:
        net = linked[name]
        assert net["bytesPerBody"] == 1110 and net["missingOrShortBodies"] == 0
        assert (
            net["finishedEvents"] + net["canceledAfterFullBody"]
            == net["http200WithFullBody"]
            == count
        )
    assert (
        linked["streamCheck"]["completeReads"] == 26
        and linked["streamCheck"]["abortedFetchSignals"] == 0
    )
    control = evidence("fetch-control")
    assert control["browser"] == linked["chromium"]
    assert control["requestBytes"] == 1188 and control["replyBytes"] == 1110
    assert [t["mode"] for t in control["tests"]] == ["bytes", "reader", "release"]
    for sample, canceled in zip(control["tests"], [0, 18, 27], strict=True):
        assert sample["http"] == ["h2"] and sample["canceledAfterFullBody"] == canceled
        assert sample["finishedEvents"] + canceled == sample["verifiedAtEnd"] == 80
    for filename in ["network", "network-native"]:
        n = evidence(filename)
        assert n["subscriptions"] == n["readerStates"] == 32
        assert n["signedPostDeliveries"] == 128 and n["remainingAfterLeave"] == 0
    for filename in ["tests", "bundled-cluster", "bundled-native"]:
        lines = (root / "evidence" / (filename + ".txt")).read_text()
        totals = {
            k: int(v)
            for k, v in re.findall(r"^ℹ (tests|pass|fail|cancelled|skipped) ([0-9]+)$", lines, re.M)
        }
        assert totals["tests"] == totals["pass"] and totals["pass"] > 0
        assert totals["fail"] == totals["cancelled"] == totals["skipped"] == 0
    for observation in evidence("browser")[-1]["receivedByLocalServer"].values():
        assert observation["controlCookies"] > 0 and observation["tunnel"] > 0
        assert observation["cookie"] == observation["authorization"] == observation["referer"] == 0
    desktop = evidence("desktop")
    assert (
        desktop["secureContext"] and desktop["profileStartsLocked"] and not desktop["nodeExposed"]
    )
    assert not desktop["sessionSpellchecking"]
    menu = evidence("desktop-menu")
    assert menu["base"] == versions["Signal-Desktop"]
    assert menu["platform"] == desktop["platform"] and menu["electron"] == desktop["version"]
    assert menu["checkedTemplates"] == ["darwin", "win32", "linux"]
    assert menu["hiddenDuringSetup"] and menu["duplicateOpensReuseWindow"]
    assert menu["isolatedSession"] and menu["rendererSandbox"] and menu["secureEntry"]
    assert menu["hiddenBeforeAccountReady"] and menu["staleMenuClickIgnored"]
    assert menu["otherFrameRejected"] and menu["channelSenderRejected"]
    assert menu["storageMarkersCleared"] and menu["failedCleanupBlockedAccess"]
    assert menu["interruptedRetryStayedClosed"]
    assert menu["destroyedOn"] == [
        "hide",
        "setup",
        "account",
        "did-navigate",
        "render-process-gone",
        "lock-screen",
        "suspend",
        "closed",
    ]
    launches = evidence("desktop-startup")["launches"]
    assert [row["profile"] for row in launches] == ["new", "reopened"]
    for launch in launches:
        assert (
            launch["windowShown"] and launch["logChecked"] and launch["secondsAfterVisible"] >= 15
        )
        assert launch["webUrlsInNetworkEvents"] == launch["proxyConnections"] == 0
    package = evidence("launchers")
    runtimes = evidence("runtimes")
    assert runtimes["architectureHeadersMatch"] and runtimes["licenseFilesPresent"]
    assert runtimes["launcherDigestsMatch"]
    locked = json.loads((root / "scripts/runtime-lock.json").read_text())
    assert len(locked) == len(runtimes["archives"]) == 12
    by_name = {item["name"]: item for item in locked}
    platform_pairs = {
        (platform, arch) for platform in ["win32", "linux", "darwin"] for arch in ["arm64", "x64"]
    }
    for binary in ["electron", "node"]:
        rows = [item for item in runtimes["archives"] if item["name"].startswith(binary + "-")]
        assert {(item["platform"], item["arch"]) for item in rows} == platform_pairs
        for item in rows:
            tag = "win" if binary == "node" and item["platform"] == "win32" else item["platform"]
            assert f"-{tag}-{item['arch']}." in item["name"]
            script = "start-local" if binary == "node" else "start-desktop"
            script += ".cmd" if item["platform"] == "win32" else ".sh"
            assert by_name[item["name"]]["sha256"] in (root / "scripts/launch" / script).read_text()
    assert package["comparedArchiveFiles"] == 24
    assert package["service"]["health"] == 204 and package["service"]["privateFileMode"]
    assert package["desktop"]["privateProfile"]
    for target in ["desktop", "service"]:
        assert package[target]["gracefulShutdown"] and package[target]["temporaryRuntimeRemoved"]
    android = evidence("android-host")
    assert (
        android["tests"] == 10
        and android["failures"] == android["errors"] == android["skipped"] == 0
    )
    assert android["matchingClientAssets"] == 7
    assert re.fullmatch("[a-f0-9]{64}", android["signedAndUnsignedDexSha256"])
    assert "rendererLossClosesOnlyChannelsAndDiscardsView" in android["checks"]
    assert tls["android"]["originalUnsignedSha256"] == android["unsignedApkSha256"]
    atd = evidence("android-atd")
    assert atd["originalUnsignedSha256"] == android["unsignedApkSha256"]
    assert not atd["secureEntryConfirmed"] and atd["rendererExitCode"] == 5
    assert atd["separateControl"]["observed"] == ["LAUNCH", "LOAD", "CRASH"]
    aosp = evidence("android-aosp")
    assert aosp["androidApi"] == 36 and aosp["androidWebView"].startswith("133.")
    assert not aosp["internetPermission"] and not aosp["channelsAssetsOrCode"]
    assert len(aosp["runs"]) == 2
    for observation in aosp["runs"]:
        assert observation["observed"] == ["LAUNCH", "LAUNCH"]
        assert observation["nativeProcessCrashes"] == 2 and not observation["loadReached"]
        assert observation["testPackageRemoved"]
    recheck = evidence("android-recheck")
    assert recheck["originalUnsignedSha256"] == android["unsignedApkSha256"]
    assert recheck["sameDex"] and recheck["sameAssets"] == 7
    assert recheck["phasesStarted"] == ["launch", "secure-entry"]
    assert recheck["rendererExitCode"] == 5 and recheck["instrumentationFailure"] == "ViewClosed"
    assert not recheck["timedDeliveryVerified"] and recheck["packagesAndPortRemoved"]
    assert [row["runs"] for row in recheck["standaloneControls"]] == [2, 1]
    for row in recheck["standaloneControls"]:
        assert row["result"]["observed"] == ["LAUNCH", "LOAD", "CRASH"]
        assert row["result"]["testPackageRemoved"] and not row["result"]["success"]
    if tls["android"]["executed"]:
        device = tls["android"]
        assert device["androidApi"] >= 29 and device["androidWebView"]
        assert device["completedPhases"] == [
            "launch",
            "secure-entry",
            "create-profile",
            "subscribe",
            "read-only-decryption",
            "custom-timer",
            "publish",
            "lock-and-unlock",
        ]
    ios = evidence("ios-static")
    lifecycle = evidence("ios-lifecycle")
    assert lifecycle["elapsedMilliseconds"] == [0, 1, 30000, 44999, 45000, 45001, 300000, 86400000]
    assert lifecycle["relockMilliseconds"] == 45000 and lifecycle["duplicateHidePreservesDeadline"]
    assert lifecycle["clockRegressionLocks"] and lifecycle["protectedDataLossLocks"]
    assert lifecycle["registrationLossCloses"] and lifecycle["sameControllerCannotReopen"]
    assert lifecycle["storesTested"] == 2 and lifecycle["newScopeAfterReset"]
    assert lifecycle["malformedValuesRejected"] == 3
    assert ios["hostAvailabilityAndResetHooksPresent"] and ios["standalonePrivacyManifestChecked"]
    assert (
        ios["projectAndSchemeChecked"]
        and ios["patchedHostSourcesParsed"]
        and ios["scriptAndStyleHashesMatch"]
    )
    profile = evidence("ios-profile")
    assert profile["executedProfileFlowFromXCTestSource"] and profile["externalRequests"] == 0
    assert profile["unlockAfterWrongPassphrase"] and profile["returnsToBlankLockedForm"]
    harness = evidence("ios-runner")
    assert harness["assembledTestSourceParsed"]
    gtk = evidence("webkit-https")["webKitView"]
    assert gtk["sharedSimulatorScript"] and gtk["syntheticReadOnlyFollow"]
    assert (
        digest(root / "test/apple/relay-flow.js")
        == gtk["relayFlowSha256"]
        == harness["relayFlowSha256"]
    )
    assert [row["phase"] for row in gtk["runs"]] == ["create", "reopen"]
    assert all(
        p["secureOrigin"] and p["vaultUnlocked"] and p["relayResourceStarts"] > 0
        for p in gtk["runs"]
    )
    assert gtk["timersSeconds"] == [259200, 60] and gtk["secondsBetweenProcesses"] >= 63
    assert gtk["encryptedBodyRows"] == [2, 1, 2] and gtk["originalHeadersUnchanged"]
    assert (
        not gtk["expiredTextObservedOnReopen"] and gtk["publishedAfterExpiry"] and gtk["relocked"]
    )
    hosts = evidence("host-builds")
    assert all(hosts[target]["reverseApplyCheck"] for target in ["android", "ios", "desktop"])
    assert all(hosts[target]["matchesReappliedFiles"] for target in ["android", "ios", "desktop"])
    assert hosts["desktop"]["dedicatedSessionSpellingDisabledInBundle"]
    archive = evidence("desktop-host")
    assert archive["platform"] == "linux" and archive["architecture"] == "x64"
    assert archive["target"] == "linux-unpacked" and archive["matchingMainBundle"]
    assert archive["matchingAssets"] == 7 and archive["declaredEntryPointsVerified"] == 31
    assert archive["version"] == hosts["desktop"]["desktopVersion"]
    assert archive["mainBundleSha256"] == hosts["desktop"]["mainBundleSha256"]
    assert archive["preloadBundleSha256"] == hosts["desktop"]["preloadBundleSha256"]
    assert archive["matchingPreloadBundle"] and hosts["desktop"]["accountLifecycleIpcInBundles"]
    check_desktop_accounts(archive, files)
    assert hosts["ios"]["matchedSwiftLifecycle"]
    assert archive["electron"] == desktop["version"]
    assert archive["requiredLinuxAddons"] == ["libsignal-client", "sqlcipher", "ringrtc"]
    offline = evidence("desktop-profile")
    assert (
        offline["platform"] == archive["platform"]
        and offline["architecture"] == archive["architecture"]
    )
    assert (
        offline["profiles"] == ["fresh", "reopened"]
        and offline["asarSha256"] == archive["asarSha256"]
    )
    assert offline["transportInterfaces"] == ["lo"] and offline["localDatabaseCreated"]
    assert offline["secondsWithWindow"] >= 20 and offline["noMissingModuleErrorInOutput"]
    assert offline["gracefulShutdown"] and offline["quit"] == "Ctrl+Q"
    assert archive["fuses"] == {
        "RunAsNode": False,
        "EnableCookieEncryption": True,
        "EnableNodeOptionsEnvironmentVariable": False,
        "EnableNodeCliInspectArguments": False,
        "OnlyLoadAppFromAsar": True,
    }
    assert hosts["android"]["matchingAssets"] == hosts["desktop"]["matchingAssets"] == 7
    assert hosts["android"]["compiledRendererCleanup"]
    host_packages = evidence("host-apk")
    assert host_packages["hostAccessMarkersPresent"] and hosts["android"]["compiledHostChecks"]
    assert host_packages["profileSelectionMarkersPresent"]
    assert hosts["android"]["compiledProfileSelection"]
    assert hosts["android"]["androidxWebkit"] == "1.15.0"
    device = evidence("android-access")
    for field in ["patchSha256", "activitySourceSha256", "accessSourceSha256"]:
        assert device[field] == hosts["android"][field]
    assert device["accessSourceSha256"] == digest(
        root / "platforms/signal/android/ChannelsHostAccess.java"
    )
    assert device["failures"] == 0 and device["total"] == 54 and device["matchingAssets"] == 7
    assert device["simulatedApiLevels"] == [35, 36]
    assert len(device["testMethods"]["ChannelsActivityTest"]) == 5
    methods = device["testMethods"]["ChannelsAccessTest"]
    assert len(methods) == 22 and "deepSleepCannotExtendTheDeadline" in methods
    assert "guardChecksExactMonotonicBoundary" in methods
    assert "accountSwitchUsesSeparateStorageAtTheSameOrigin" in methods
    assert "replacementAtSameTimestampClosesTheOpenView" in methods
    assert "unexpectedProviderProfileIsRejected" in methods
    assert "unsupportedProfileNeverLoadsDefaultView" in methods
    assert "corruptLocalKeyFailsWithoutOverwrite" in methods
    assert "masterSecretClearedForwardsToHostAndCloses" in methods
    assert "accountRejectionClosesAnOpenClient" in methods
    assert host_packages["task"] == ":Signal-Android:assemblePlayProdDebug"
    assert host_packages["minimumApi"] == 23 and host_packages["targetApi"] == 36
    assert host_packages["debuggable"] and not host_packages["exported"]
    assert host_packages["signatureVerified"] and host_packages["sameSigner"]
    assert host_packages["sameCode"] and host_packages["sameNativeLibrariesPerArchitecture"]
    assert host_packages["activityAndHandlerStringsPresent"]
    architectures = ["arm64-v8a", "armeabi-v7a", "x86", "x86_64"]
    assert set(host_packages["packages"]) == {"universal", *architectures}
    for name, row in host_packages["packages"].items():
        assert row["architectures"] == (architectures if name == "universal" else [name])
        assert row["dexFiles"] == 27 and row["matchingAssets"] == hosts["android"]["matchingAssets"]
        assert row["nativeLibraryFiles"] == 13 * len(row["architectures"])
        assert row["bytes"] > 0 and re.fullmatch("[0-9a-f]{64}", row["sha256"])
    assert (
        hosts["android"]["compiledSettingsEntry"] and hosts["android"]["compiledPassphraseActivity"]
    )
    assert (
        hosts["android"]["compiledWebViewRestrictions"]
        and hosts["desktop"]["persistentPartitionAndLockInBundle"]
    )
    assert hosts["ios"]["matchedEmbeddedDocument"] and hosts["ios"]["matchedSwiftController"]
    a11y = evidence("accessibility")["checks"]
    assert len(a11y) == 12 and all(not row["issues"] for row in a11y)
    calc = evidence("planning")
    assert len(calc["engines"]) == 2 and not calc["axeChromiumViolations"]
    assert calc["calculatorSHA256"] == files["core"]["Delivery-calculator.html"]["sha256"]
    for result in calc["engines"]:
        assert result["scenarios"] == 12 and result["reflow"] == "PASS"
        assert result["renewalIntervals"] == [150, 120, 125, 180, 150]
    assert all(x["externalRequests"] == 0 and x["estimates"] == "PASS" for x in calc["engines"])
    for filename, checksum in evidence("reproduction")["sha256"].items():
        if filename != "channels-issuer":
            assert digest(root / "engine/pkg" / filename) == checksum


def verify(directory):
    assert (directory / "Channels-review.pdf").read_bytes().startswith(b"%PDF-")
    sheet = (directory / "Delivery-calculator.html").read_text()
    assert (
        digest(directory / "Delivery-calculator.html") == evidence("planning")["calculatorSHA256"]
    )
    assert "SAMPLE_BYTES" not in sheet and sheet.count("'sha256-") == 2
    bom = json.loads((directory / "SBOM.cdx.json").read_text())
    assert bom["bomFormat"] == "CycloneDX" and bom["specVersion"] == "1.6" and bom["components"]
    links = (root / "evidence/patch-checks.txt").read_text()
    for name in public:
        p = directory / name
        assert p.is_file() and not p.is_symlink() and p.stat().st_size > 0, name
        if not name.endswith(".patch"):
            continue
        assert versions[p.stem] in links
        assert p.read_bytes().startswith(b"diff --git")
        if (root / "evidence/host-builds.json").is_file():
            host = evidence("host-builds")[p.stem.split("-")[-1].lower()]
            assert host["base"] == versions[p.stem] and host["patchSha256"] == digest(p)
    for line in (directory / "SHA256SUMS").read_text().splitlines():
        checksum, name = line.split("  ", 1)
        assert name in public and checksum == digest(directory / name), name
    assert (directory / "SHA256SUMS").read_text() == manifest(directory)


def manifest(directory):
    return "".join(digest(directory / name) + "  " + name + "\n" for name in sorted(public))


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run with Python optimization disabled.")
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--refresh",
        action="store_true",
        help="replace generated review artifacts from local build outputs",
    )
    args = parser.parse_args()
    check_metrics()
    if args.refresh:
        (review / "Patches").mkdir(parents=True, exist_ok=True)
        for name, source in public.items():
            path = root / "build" / source
            assert path.is_file() and not path.is_symlink(), source
            assert not (review / name).is_symlink(), name
            shutil.copyfile(path, review / name)
        (review / "SHA256SUMS").write_text(manifest(review))
    verify(review)
    print("PASS   review files, patch revisions, recorded test counts and engine checksums")
    print("Separate sign-off is required for privacy, production capacity and platform release.")
