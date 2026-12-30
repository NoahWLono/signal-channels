"""Real foreground inactivity, disappearing text, locked silence and resumption.

Uses local disposable data, a private X display and the built client files. The
test does not change system clocks or synthesize a visibility or lock event.
"""

import json
import os
import secrets
import selectors
import shutil
import sqlite3
import subprocess as sp
import sys
import time
from contextlib import closing, contextmanager
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from storage_lifetime import click, local_service, send, setup

watcher = Path("test/idle-watch.js").read_text().strip().removesuffix(";")
expect.set_options(timeout=45000)
first, minute, later, after = [
    "Open for three days",
    "One minute only",
    "New while idle",
    "New while locked",
]
bodies = [first, minute, later, after]
trigger = secrets.token_urlsafe
xvfb = os.environ.get("XVFB") or shutil.which("Xvfb")
electron = Path(os.environ["CHANNEL_ELECTRON"]).resolve(strict=True)
assert xvfb and __debug__


def status(step):
    print(step, file=sys.stderr, flush=True)


def cleanup(proc):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=20)
        except sp.TimeoutExpired:
            proc.kill()
            proc.wait()


@contextmanager
def desktop(root):
    descriptor, writer = os.pipe()
    display = sp.Popen(
        [
            xvfb,
            "-nolisten",
            "tcp",
            "-noreset",
            "-screen",
            "0",
            "1280x900x24",
            "-displayfd",
            str(writer),
        ],
        pass_fds=(writer,),
        stdout=sp.DEVNULL,
        stderr=sp.DEVNULL,
    )
    os.close(writer)
    try:
        with selectors.DefaultSelector() as events:
            events.register(descriptor, selectors.EVENT_READ)
            assert events.select(timeout=60)
        number = os.read(descriptor, 16).strip().decode("ascii")
        assert number.isdigit()
        for sub in ("xdg", "home"):
            (root / sub).mkdir(mode=0o700)
        env = {
            k: v
            for k, v in os.environ.items()
            if k
            in {
                "USER",
                "LOGNAME",
                "PATH",
                "LD_LIBRARY_PATH",
                "FONTCONFIG_PATH",
                "XDG_DATA_DIRS",
                "LANG",
            }
        }
        env.update(
            DISPLAY=":" + number,
            HOME=str(root / "home"),
            XDG_RUNTIME_DIR=str(root / "xdg"),
            CHANNEL_IDLE_TEST=str(root),
        )
        with (root / "desktop.log").open("w") as log:
            proc = sp.Popen(
                [
                    str(electron),
                    "--user-data-dir=" + str(root / "profile"),
                    "test/idle-desktop.cjs",
                ],
                stdin=sp.DEVNULL,
                stdout=log,
                stderr=sp.STDOUT,
                env=env,
            )
            try:
                yield proc
            finally:
                cleanup(proc)
                for line in (root / "desktop.log").read_text(errors="replace").splitlines():
                    if line.startswith("Desktop idle check stopped during "):
                        status(line[:108])
    finally:
        os.close(descriptor)
        cleanup(display)


class Reader:
    def __init__(self, engine, origin, code):
        self.version = engine.version
        self.phrase = trigger(26)
        self.page = page = setup(engine, origin, self.phrase)
        self.requests = 0
        self.issues = []

        def request(req):
            if req.url == origin + "/ohttp" and req.method == "POST":
                self.requests += 1
                h = req.all_headers()
                if h.get("content-type") != "message/ohttp-req" or {
                    "cookie",
                    "referer",
                    "authorization",
                }.intersection(h):
                    self.issues.append("unexpected header")
            elif not req.url.startswith(origin + "/"):
                self.issues.append("external endpoint")

        page.on("request", request)
        page.on("pageerror", lambda _: self.issues.append("page error"))
        click(page, "Follow with invite")
        page.locator("dialog textarea").fill(code)
        click(page, "Check invitation")
        click(page, "Follow channel")
        expect(page.locator(".posttext")).to_have_text([first])
        expect(page.locator(".readonly")).to_be_visible()
        expect(page.locator(".composer")).to_have_count(0)

    def start(self):
        click(self.page, "Refresh posts")
        expect(self.page.locator(".posttext")).to_have_text([first, minute])
        self.initial = self.requests
        self.page.evaluate(watcher, bodies[:3])

    def idle(self):
        self.page.get_by_text("Welcome back").wait_for(timeout=345000)
        expect(self.page.locator(".row,.posttext,.readonly,.composer,textarea")).to_have_count(0)
        self.timing = self.page.evaluate("testIdle")
        self.before = self.requests

    def resume(self):
        quiet = self.requests - self.before
        assert quiet == 0
        page = self.page
        unlock(page, self.phrase)
        click(page, "Refresh posts")
        expect(page.locator(".posttext")).to_have_text([first, later, after])
        resumed = self.requests - self.before
        assert resumed >= 2
        assert not self.issues
        return dict(
            version=self.version,
            timing=self.timing,
            idleRequests=self.before - self.initial,
            lockedRequests=quiet,
            requestsAfterUnlock=resumed,
            unexpectedRequests=len(self.issues),
        )


def unlock(page, phrase):
    page.get_by_text("Welcome back").wait_for()
    page.locator("input[type=password]").fill(phrase)
    click(page, "Unlock")
    page.locator("button.row").click()


def check(row):
    assert row["idleRequests"] >= 1
    assert row["lockedRequests"] == row["unexpectedRequests"] == 0
    assert row["requestsAfterUnlock"] >= 2
    t = row["timing"]
    assert t["hidden"] == t["activity"] == t["errors"] == 0
    assert 0 < t["expired"] < 75000 and t["expired"] < t["delivered"] < 230000
    assert 299900 <= t["locked"] < 335000


def run(origin, data, root, pw):
    chromium = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"))
    webkit = pw.webkit.launch()
    phrase = trigger(26)
    writer = setup(chromium, origin, phrase)
    click(writer, "Create a channel")
    writer.locator("dialog input").fill("Inactivity exercise")
    click(writer, "Create channel")
    writer.get_by_role("button", name="Invite followers", exact=True).wait_for()
    send(writer, "Days", 3, first)
    click(writer, "Invite followers")
    code = writer.locator("dialog textarea").input_value()
    assert code.startswith("channels:1:")
    click(writer, "Cancel")
    settings = json.loads((data / "connection.json").read_text())
    assert settings["relay"] == origin + "/ohttp"
    (root / "case.json").write_text(
        json.dumps(
            dict(connection=settings, passphrase=trigger(26), invitation=code, bodies=bodies)
        )
    )
    readers = {"chromium": Reader(chromium, origin, code), "webkit": Reader(webkit, origin, code)}
    with desktop(root) as client:

        def observed(key, seconds=110):
            deadline = time.monotonic() + seconds
            path = root / (key + ".json")
            while not path.exists():
                assert client.poll() is None, key
                assert time.monotonic() < deadline, key
                writer.wait_for_timeout(150)
            return json.loads(path.read_text())

        observed("joined")
        with closing(
            sqlite3.connect((data / "db.sqlite").as_uri() + "?mode=ro", uri=True)
        ) as connection:
            assert connection.execute("SELECT members FROM channel").fetchall() == [(3,)]
        status("Three readers joined. Publishing one-minute update.")
        send(writer, "Minutes", 1, minute)
        (root / "minute.go").touch()
        for r in readers.values():
            r.start()
        observed("idle")
        send(writer, "Days", 3, later)
        status("Waiting for timer, automatic refresh and five-minute lock.")
        for r in readers.values():
            r.idle()
            assert r.timing["delivered"] is not None
        observed("locked")
        unlock(writer, phrase)
        send(writer, "Days", 3, after)
        status("Readers locked. Checking for traffic beyond the longest ordinary poll interval.")
        start = time.monotonic()
        writer.wait_for_timeout(186000)
        seconds = round(time.monotonic() - start, 2)
        assert seconds >= 185
        (root / "resume.go").touch()
        results = {name: r.resume() for name, r in readers.items()}
        status("Both browsers caught up. Checking a hidden Electron window.")
        results["electron"] = observed("result", 155)
        assert client.wait(timeout=20) == 0
        for item in results.values():
            check(item)
    chromium.close()
    webkit.close()
    return dict(
        platform="Linux",
        subscriptions=3,
        postRows=4,
        timerSeconds=[259200, 60, 259200, 259200],
        clientTimes="milliseconds since the last synthetic Shift keydown",
        quietObservationSeconds=seconds,
        readers=results,
        positionsAfterUnlock=[0, 2, 3],
        scope="Three independent readers in local Chromium, Playwright WebKit and the packaged Electron app. Actual foreground activity timers and a real Electron window hide on a private X display. Counts cover channel POST requests, with a full poll interval after lock. No physical suspension, OS lock, secure deletion or memory inspection.",
    )


if __name__ == "__main__":
    with local_service() as params, sync_playwright() as playwright:
        print(json.dumps(run(*params, playwright), indent=2))
