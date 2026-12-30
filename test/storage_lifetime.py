"""Validate app storage on private, synthetic profiles and a loopback ledger.

Inspect only the locked page's own storage APIs and files this test created.
Do not inspect a user's browser files or change any browser trust setting.
"""

import base64
import hashlib
import http.client
import json
import os
import secrets
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import closing, contextmanager
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

service = Path("build/service").resolve()
script = Path(__file__).with_name("storage-shape.js").read_text().strip().removesuffix(";")
assets = {
    "/" + f.name: hashlib.sha256(f.read_bytes()).hexdigest()
    for f in (service / "dist").iterdir()
    if f.is_file() and f.name != "sw.js"
}
assert len(assets) == 7


def click(page, text):
    page.get_by_role("button", name=text, exact=True).filter(visible=True).first.click()


def setup(engine, origin, phrase, *, timezone=None, at=None, intercept=False):
    options = {"locale": "en-US", "timezone_id": timezone} if timezone else {}
    if intercept:
        # Playwright's page.route cannot reliably intercept a worker-controlled tab.
        options["service_workers"] = "block"
    context = engine.new_context(viewport={"width": 1024, "height": 800}, **options)
    page = context.new_page()
    if at is not None:
        page.clock.set_fixed_time(at)
    page.set_default_timeout(45000)
    page.goto(origin)
    page.get_by_text("Set up Channels").wait_for()
    for i in range(2):
        page.locator("input[type=password]").nth(i).fill(phrase)
    click(page, "Continue")
    page.get_by_role("button", name="Add a channel").wait_for()
    return page


def send(page, unit, amount, message):
    click(page, "Channel details")
    page.get_by_role("button", name="Disappearing messages").click()
    page.get_by_role("combobox", name="Disappear after", exact=True).select_option(
        label="Custom time"
    )
    page.get_by_role("combobox", name="Unit", exact=True).select_option(label=unit)
    page.get_by_label("Duration", exact=True).fill(str(amount))
    click(page, "Save timer")
    page.locator(".composer textarea").fill(message)
    click(page, "Publish")
    expect(page.locator(".posttext").last).to_have_text(message)
    expect(page.locator("article footer").last.locator("svg")).to_be_visible()


def inspect(page, markers):
    assert page.get_by_text("Welcome back").is_visible()
    assert not page.context.cookies()
    result = page.evaluate(script, markers)
    assert result["fields"] == ["data", "iv", "revision", "salt"]
    if result["caches"]:
        assert result["assets"] == assets
    else:
        assert not result["assets"]
    return result


def encode(value):
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def database(directory, invitation, markers, expected):
    target = directory / "db.sqlite"
    with closing(sqlite3.connect(target.as_uri() + "?mode=ro", uri=True)) as db:
        assert db.execute("SELECT COUNT(*) FROM channel").fetchone() == (1,)
        key, grant, head, count = db.execute(
            "SELECT pub,grant,head,members FROM channel"
        ).fetchone()
        assert key == invitation["key"] and head == 2 and count == 1
        assert grant == encode(hashlib.sha256(invitation["grant"].encode()).digest())
        assert db.execute("SELECT n FROM post ORDER BY n").fetchall() == [(0,), (1,)]
        data = db.execute("SELECT n,untilTime FROM attachment ORDER BY n").fetchall()
        assert [row[0] for row in data] == expected
        # Positive controls for the matching check. The public handle and
        # grant commitment really do appear in the combined storage files.
        files = [p for p in directory.glob("db.sqlite*") if p.is_file()]
        disk = [p.read_bytes() for p in files]
        assert all(any(v.encode() in body for body in disk) for v in (key, grant))
        assert not any(v.encode() in body for body in disk for v in markers)
        return dict(data)


def exercise(origin, directory, backup):
    expect.set_options(timeout=45000)
    title, first, second, phrase_a, phrase_b = [secrets.token_urlsafe(22) for _ in range(5)]
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(
            executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium")
        )
        webkit = pw.webkit.launch()
        writer = setup(chromium, origin, phrase_a)
        reader = setup(webkit, origin, phrase_b)
        click(writer, "Create a channel")
        writer.locator("dialog input").fill(title)
        click(writer, "Create channel")
        writer.get_by_role("button", name="Invite followers", exact=True).wait_for()
        send(writer, "Days", 3, first)
        click(writer, "Invite followers")
        code = writer.locator("dialog textarea").input_value()
        assert code.startswith("channels:1:")
        invitation = json.loads(base64.urlsafe_b64decode(code.split(":")[-1] + "==="))
        assert invitation["name"] == title
        click(writer, "Cancel")
        click(reader, "Follow with invite")
        reader.locator("dialog textarea").fill(code)
        click(reader, "Check invitation")
        click(reader, "Follow channel")
        expect(reader.locator(".posttext")).to_have_text(first)
        expect(reader.locator(".composer")).to_have_count(0)
        send(writer, "Minutes", 1, second)
        click(reader, "Refresh posts")
        expect(reader.locator(".posttext")).to_have_text([first, second])
        markers = [
            title,
            first,
            second,
            phrase_a,
            phrase_b,
            code,
            invitation["grant"],
            invitation["distribution"],
        ]
        seen_on_device = markers + [invitation["key"]]
        profiles = [(writer, phrase_a), (reader, phrase_b)]
        locked = []
        for page, _ in profiles:
            click(page, "Lock")
            page.get_by_text("Welcome back").wait_for()
            locked.append(inspect(page, seen_on_device))
        assert locked[0]["change"] != locked[1]["change"]
        assert locked[0]["assets"] == assets
        deadlines = database(directory, invitation, markers, [0, 1])
        # Operator backups are intentionally separate. Verify what the copy
        # retains even after the service sweep has removed the live row.
        subprocess.run(
            ["node", "admin.mjs", "snapshot", directory, backup],
            cwd=service,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            check=True,
            timeout=45,
        )
        assert database(backup, invitation, markers, [0, 1]) == deadlines
        assert not (backup / "gateway.json").exists()
        assert deadlines[0] > deadlines[1] > time.time() * 1000
        print("Both vaults locked and snapshot verified before expiry", file=sys.stderr, flush=True)
        # Keep both windows locked across expiry and reopen without network.
        for page, _ in profiles:
            page.context.set_offline(True)
        target = deadlines[1] / 1000 + 0.15
        while time.time() < target:
            time.sleep(max(0, target - time.time()))
        for j, (page, _) in enumerate(profiles):
            assert inspect(page, seen_on_device) == locked[j]
        for j, (page, phrase) in enumerate(profiles):
            page.locator("input[type=password]").fill(phrase)
            click(page, "Unlock")
            page.locator("button.row").click()
            expect(page.locator(".posttext")).to_have_text(first)
            expect(page.locator("article")).to_have_count(1)
            click(page, "Lock")
            page.get_by_text("Welcome back").wait_for()
            assert inspect(page, seen_on_device)["change"] != locked[j]["change"]
        end = time.monotonic() + 30
        while time.monotonic() < end:
            with closing(
                sqlite3.connect((directory / "db.sqlite").as_uri() + "?mode=ro", uri=True)
            ) as db:
                if db.execute("SELECT COUNT(*) FROM attachment").fetchone() == (1,):
                    break
            time.sleep(0.25)
        assert database(directory, invitation, markers, [0]) == {0: deadlines[0]}
        assert database(backup, invitation, markers, [0, 1]) == deadlines
        result = dict(
            chromium=chromium.version,
            webkit=webkit.version,
            profiles=2,
            lockedSnapshotFields=locked[0]["fields"],
            cachedFilesMatchingBuild={
                "chromium": len(locked[0]["assets"]),
                "webkit": len(locked[1]["assets"]),
            },
            otherWebStorageEntries=0,
            appCookies=0,
            deviceStringMarkersAbsent=len(seen_on_device),
            ledgerStringMarkersAbsent=len(markers),
            publicHandleAndCommitmentObserved=True,
            timerSeconds=[259200, 60],
            unchangedWhileLocked=True,
            changedOnOfflineUnlock=True,
            visibleAfterUnlock=1,
            liveAttachmentRows=[2, 1],
            backupAttachmentRows=[2, 2],
            signedHeaders=2,
            scope="Two disposable browser contexts and one local service. Checks DOM, Web Storage, Cache API, IndexedDB shape, selected literal strings in SQLite files, and an unmodified admin snapshot. No inspection of unrelated browser storage, memory, external backups, disk remnants or physical devices.",
        )
        chromium.close()
        webkit.close()
        return result


@contextmanager
def local_service(*, start_at=None):
    if not __debug__:
        raise RuntimeError("Use Python with assertions enabled")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(dir="build", prefix="storage-review-") as tmp:
        root = Path(tmp).resolve()
        data = root / "live"
        command = ["node", "server.mjs"]
        if start_at is not None:
            assert type(start_at) is int and start_at > 0
            (root / "trial-time-ms").write_text(str(start_at))
            command = ["node", str(Path(__file__).resolve().with_name("day-clock.mjs"))]
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        process = subprocess.Popen(
            command,
            cwd=service,
            env={
                "PORT": str(port),
                "CHANNEL_DATA": str(data),
                "MODE": "local",
                "BIND": "127.0.0.1",
                "PATH": os.environ["PATH"],
            },
            stdout=subprocess.DEVNULL,
        )
        try:
            for _ in range(300):
                assert process.poll() is None
                probe = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
                try:
                    probe.request("GET", "/healthz")
                    assert probe.getresponse().status == 204
                    break
                except ConnectionRefusedError:
                    time.sleep(0.1)
                finally:
                    probe.close()
            else:
                raise TimeoutError("Service startup")
            yield "http://127.0.0.1:" + str(port), data, root
        finally:
            process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == "__main__":
    with local_service() as (origin, data, root):
        print(json.dumps(exercise(origin, data, root / "snapshot"), indent=2))
