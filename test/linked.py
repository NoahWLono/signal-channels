"""One channel, one subscription, two readers and a common wall-clock deadline.

Run only via test/https.ts. Chromium loads the actual evaluation APK's web
resources at a local HTTPS origin. WebKit loads the iOS document at its
reserved origin. Electron starts the real standalone client twice. The
mobile browser simulations don't execute Java or Swift. No production
service, Signal account, personal browser profile or system CA changes.
"""

import json
import os
import secrets
import shutil
import subprocess as sp
import sys
import time
import zipfile
from contextlib import contextmanager
from pathlib import Path

from fixture_assets import local_assets
from playwright.sync_api import expect, sync_playwright

source = Path(__file__).resolve().parents[1]
fixture = Path(sys.argv[1]).resolve()
assert __debug__ and fixture.parent == source / "build" and fixture.name.startswith("https-")
state = fixture / "linked"
state.mkdir(mode=0o700)
connection = json.loads((fixture / "gateway/connection.json").read_text())
relay = connection["relay"]
assert relay.startswith("https://127.0.0.1:") and relay.endswith("/ohttp")
ios_base = "https://channels.local.invalid/"
home = fixture / "browser-home"
assert (home / ".pki/nssdb/cert9.db").is_file()
display_bin = os.environ.get("XVFB") or shutil.which("Xvfb")
electron = Path(os.environ["CHANNEL_ELECTRON"]).resolve(strict=True)
assert display_bin
configuration = {
    "HOME": str(home),
    "XDG_DATA_HOME": str(home / ".local/share"),
    "XDG_CONFIG_HOME": str(home / ".config"),
    "XDG_CACHE_HOME": str(home / ".cache"),
}
first = "The library opens at nine."
expiring = "Use the side door for the next minute."
last = "The main doors are open."
observations = {"android": 0, "ios": 0}
responses = {"android": 0, "ios": 0}
issues = []
os.umask(0o077)
# Only the disposable Playwright driver needs the private CA for route.fetch.
# Chromium and Electron use the per-fixture NSS store created by pinned.py.
os.environ["NODE_EXTRA_CA_CERTS"] = str(fixture / "ca.pem")
with zipfile.ZipFile(source / "build/channels.apk") as apk:
    assets = {
        n.removeprefix("assets/channels/"): apk.read(n)
        for n in apk.namelist()
        if n.startswith("assets/channels/")
    }
assert len(assets) == 7
assert all((source / "dist" / n).read_bytes() == value for n, value in assets.items())
document = (source / "build/ios/PrivateChannelsClient.html").read_bytes()


def step(name):
    print("Linked clients", name, flush=True, file=sys.stderr)


class PublisherExchanges:
    """Count browser network events without recording request contents.

    Chromium's Network domain may report ERR_ABORTED even *after* returning
    the complete response. Classify those events separately. A short reply,
    a missing final event, any other failure or a rejected application result
    must still fail the run.
    """

    def __init__(self, page):
        self.rows = {}
        self.network = page.context.new_cdp_session(page)
        self.network.on("Network.requestWillBeSent", self.request)
        self.network.on("Network.responseReceived", self.headers)
        self.network.on("Network.dataReceived", self.data)
        self.network.on("Network.loadingFinished", self.done)
        self.network.on("Network.loadingFailed", self.done)
        self.network.send("Network.enable")

    def request(self, event):
        req = event["request"]
        if req["url"] == relay and req["method"] == "POST":
            ident = event["requestId"]
            assert ident not in self.rows
            self.rows[ident] = {"status": None, "bytes": 0, "end": None}

    def headers(self, event):
        row = self.rows.get(event["requestId"])
        if row is not None:
            row["status"] = event["response"]["status"]

    def data(self, event):
        row = self.rows.get(event["requestId"])
        if row is not None:
            row["bytes"] += event["dataLength"]

    def done(self, event):
        row = self.rows.get(event["requestId"])
        if row is not None:
            assert row["end"] is None
            if "errorText" in event:
                assert event["errorText"] == "net::ERR_ABORTED" and event.get("canceled")
                row["end"] = "canceled"
            else:
                row["end"] = "finished"

    def report(self, page, key="android", expected=10):
        until = time.monotonic() + 10
        while any(row["end"] is None for row in self.rows.values()) and time.monotonic() < until:
            page.wait_for_timeout(100)
        # All publisher operations in this scenario are acknowledgements or
        # channel stats. They occupy the same 1 KiB padded reply class.
        ack = json.loads((source / "evidence/traffic.json").read_text())["measurements"][
            "write_timed"
        ]["response"]
        assert ack == 1110
        assert len(self.rows) == observations[key] == responses[key] == expected
        for row in self.rows.values():
            assert row["status"] == 200 and row["bytes"] == ack and row["end"] is not None
        canceled = sum(r["end"] == "canceled" for r in self.rows.values())
        return {
            "http200WithFullBody": len(self.rows),
            "bytesPerBody": ack,
            "finishedEvents": len(self.rows) - canceled,
            "canceledAfterFullBody": canceled,
            "missingOrShortBodies": 0,
            "scope": "Every publisher POST must return HTTP 200 and all 1,110 expected bytes. The UI separately checks each acknowledgement, membership count and the posts on independent readers. The browser's terminal event is reported even when it follows a complete encrypted response.",
        }


def prepare(browser, apple, label=None):
    context = browser.new_context(
        viewport={"width": 390, "height": 844},
        is_mobile=True,
        has_touch=True,
        service_workers="block",
    )
    page = context.new_page()
    page.set_default_timeout(65000)
    source_origin = ios_base if apple else android_base
    key = label or ("ios" if apple else "android")
    observations.setdefault(key, 0)
    responses.setdefault(key, 0)
    page.on("pageerror", lambda error: issues.append((key, type(error).__name__)))

    def failed(request):
        # Chromium's request terminal event is independently paired with
        # its HTTP status and byte count in PublisherExchanges below.
        if apple or request.method != "POST" or request.url != relay:
            issues.append((key, "request failed"))

    page.on("requestfailed", failed)

    def observe(req):
        if req.url != relay:
            if not req.url.startswith(source_origin):
                issues.append((key, "unexpected endpoint"))
            return
        if req.method == "POST":
            headers = req.all_headers()
            assert headers.get("content-type") == "message/ohttp-req"
            assert not {"cookie", "referer", "authorization"}.intersection(headers)
            assert all(m.encode() not in req.post_data_buffer for m in [first, expiring, last])
            observations[key] += 1
        else:
            assert req.method == "OPTIONS"

    def received(response):
        if response.url == relay and response.request.method == "POST":
            assert response.status == 200
            responses[key] += 1

    page.on("request", observe)
    page.on("response", received)

    def serve(route):
        req = route.request
        url = req.url
        if url == ios_base and apple:
            route.fulfill(body=document, content_type="text/html; charset=utf-8")
            return
        if url != relay:
            issues.append((key, "unexpected endpoint"))
            route.abort()
            return
        # Linux WebKit does not share the Chromium certificate store.
        # Its encrypted request goes directly to the exact test relay via
        # Playwright with certificate verification and no redirects.
        reply = route.fetch(max_redirects=0)
        assert reply.status == (204 if req.method == "OPTIONS" else 200)
        route.fulfill(response=reply)

    if apple:
        page.route("**/*", serve)
    page.goto(source_origin if apple else source_origin + "index.html")
    assert page.evaluate("isSecureContext")
    page.locator("form textarea").fill(json.dumps(connection))
    phrase = secrets.token_urlsafe(26)
    for i in range(2):
        page.locator("form input").nth(i).fill(phrase)
    click(page, "Continue")
    expect(button(page, "Add a channel")).to_be_visible()
    return page


def button(page, name):
    return page.get_by_role("button", name=name, exact=True).filter(visible=True).first


def click(page, name):
    button(page, name).click()


def timer(page, days, readers=1):
    click(page, "Channel details")
    # Wait for the actual count before navigating away from the dialog.
    # That way the exercise also checks the enrollment state between posts.
    count = "1 subscription" if readers == 1 else "0 subscriptions"
    expect(page.get_by_text(count + " · Only you can post", exact=True)).to_be_visible()
    page.get_by_role("button", name="Disappearing messages").click()
    page.get_by_role("combobox", name="Disappear after", exact=True).select_option(
        label="Custom time"
    )
    page.get_by_role("combobox", name="Unit", exact=True).select_option(
        value="86400" if days else "60"
    )
    page.get_by_label("Duration", exact=True).fill("3" if days else "1")
    click(page, "Save timer")
    expect(page.locator(".timerLink")).to_contain_text("3 days" if days else "1 minute")


def publish(page, text):
    page.locator(".composer textarea").fill(text)
    click(page, "Publish")
    expect(page.locator(".posttext").last).to_have_text(text)
    expect(page.locator("article").last.locator("footer svg")).to_be_visible()
    expect(page.locator("[role=alert]")).to_have_count(0)


def check_reader(page, posts):
    expect(page.locator("article .posttext")).to_have_text(posts)
    expect(page.locator(".expiry")).to_have_count(len(posts))
    expect(page.locator(".readonly")).to_be_visible()
    expect(page.locator(".composer")).to_have_count(0)
    expect(page.locator("[role=alert]")).to_have_count(0)


@contextmanager
def monitor():
    read, write = os.pipe()
    proc = sp.Popen(
        [
            display_bin,
            "-screen",
            "0",
            "1280x900x24",
            "-noreset",
            "-nolisten",
            "tcp",
            "-displayfd",
            str(write),
        ],
        pass_fds=(write,),
        stdout=sp.DEVNULL,
        stderr=sp.DEVNULL,
    )
    os.close(write)
    try:
        with os.fdopen(read, "rb") as pipe:
            number = pipe.readline().decode("ascii").strip()
            assert number.isdigit()
            yield ":" + number
    finally:
        if proc.poll() is None:
            proc.terminate()
        proc.wait(timeout=30)


@contextmanager
def app(display, stage):
    settings = {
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
    settings.update(configuration)
    settings.update(
        DISPLAY=display,
        CHANNEL_LINKED_STAGE=stage,
        CHANNEL_LINKED_FIXTURE=str(state),
        XDG_RUNTIME_DIR=str(state / "xdg"),
    )
    with (state / (stage + ".log")).open("w") as log:
        proc = sp.Popen(
            [
                str(electron),
                "--user-data-dir=" + str(state / "electron"),
                "test/linked-desktop.cjs",
            ],
            cwd=source,
            env=settings,
            stdin=sp.DEVNULL,
            stdout=log,
            stderr=sp.STDOUT,
        )

        def result():
            code = proc.wait(timeout=400)
            assert code == 0, "Desktop check failed"
            return json.loads((state / ("result-" + stage + ".json")).read_text())

        try:
            yield proc, result
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=30)
                except sp.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=30)
            if proc.returncode:
                for line in (state / (stage + ".log")).read_text(errors="replace").splitlines():
                    if line.startswith("Linked desktop check stopped at"):
                        step(line[:96])


def exercise(chromium, webkit, display):
    expect.set_options(timeout=65000)
    writer = prepare(chromium, False)
    coverage = PublisherExchanges(writer)
    follower = prepare(webkit, True)
    step("two fresh mobile views")
    click(writer, "Create a channel")
    writer.locator("dialog input").fill("Library notices")
    click(writer, "Create channel")
    try:
        expect(button(writer, "Invite followers")).to_be_enabled(timeout=35000)
    except AssertionError:
        step(
            "publisher relay submissions "
            + str(observations["android"])
            + " alerts "
            + str(writer.locator("[role=alert]").count())
        )
        raise
    timer(writer, True, readers=0)
    publish(writer, first)
    click(writer, "Invite followers")
    invitation = writer.locator("dialog textarea").input_value()
    assert invitation.startswith("channels:1:")
    click(writer, "Cancel")
    click(follower, "Follow with invite")
    follower.locator("dialog textarea").fill(invitation)
    click(follower, "Check invitation")
    click(follower, "Follow channel")
    check_reader(follower, [first])
    click(follower, "Channel details")
    click(follower, "Link a device")
    parts = follower.locator("dialog textarea")
    expect(parts).to_have_count(2)
    (state / "transfer.json").write_text(
        json.dumps({"packet": parts.nth(0).input_value(), "code": parts.nth(1).input_value()})
    )
    (state / "parameters.json").write_text(
        json.dumps(
            {
                "passphrase": secrets.token_urlsafe(24),
                "connection": connection,
                "first": first,
                "expiring": expiring,
                "last": last,
            }
        )
    )
    click(follower, "Cancel")
    (state / "xdg").mkdir(mode=0o700)
    step("Android assets published and iOS document followed")
    with app(display, "link") as (proc, result):
        end = time.monotonic() + 250
        while not (state / "ready.json").exists():
            assert proc.poll() is None and time.monotonic() < end
            writer.wait_for_timeout(250)
        (state / "transfer.json").unlink()
        click(writer, "Channel details")
        expect(writer.get_by_text("1 subscription · Only you can post", exact=True)).to_be_visible()
        click(writer, "Cancel")
        step("Electron shares the WebKit subscription")
        timer(writer, False)
        published = time.monotonic()
        publish(writer, expiring)
        (state / "published").touch()
        click(follower, "Refresh posts")
        check_reader(follower, [first, expiring])
        follower.context.set_offline(True)
        initial = result()
        assert time.monotonic() - published < 60
    step("desktop stopped and WebKit offline")
    timer(writer, True)
    # Both remain on screen until the common signed deadline. Switching the
    # channel's timer must not extend or remove either existing post.
    expect(writer.locator("article .posttext")).to_have_text([first, expiring])
    expect(follower.locator(".expiry")).to_have_count(1, timeout=90000)
    expect(writer.locator("article .posttext")).to_have_text([first])
    check_reader(follower, [first])
    assert time.monotonic() - published >= 59.4
    publish(writer, last)
    follower.context.set_offline(False)
    click(follower, "Refresh posts")
    check_reader(follower, [first, last])
    step("expired across both mobile views and read the later post")
    with app(display, "reopen") as (_, result):
        reopened = result()
    step("desktop passed after restart")
    click(writer, "Channel details")
    expect(writer.get_by_text("1 subscription · Only you can post", exact=True)).to_be_visible()
    click(writer, "Cancel")
    click(follower, "Channel details")
    click(follower, "Unfollow everywhere")
    click(follower, "Unfollow everywhere")
    expect(follower.locator(".row")).to_have_count(0)
    click(writer, "Channel details")
    expect(writer.get_by_text("0 subscriptions · Only you can post", exact=True)).to_be_visible()
    publisher = coverage.report(writer)
    assert min(observations.values()) > 0 and not issues and observations == responses
    return {
        "chromium": chromium.version,
        "webkit": webkit.version,
        "androidAssetsFromApk": len(assets),
        "directChromiumTls": True,
        "encryptedPostsToRelay": observations.copy(),
        "http200Replies": responses.copy(),
        "publisherTransport": publisher,
        "desktop": [initial, reopened],
        "channels": 1,
        "readerDevices": 2,
        "activeSubscriptions": 1,
        "afterLeave": 0,
        "timerSeconds": [259200, 60, 259200],
        "offlineWebKitExpiry": True,
        "elapsedClock": "wall clock",
        "laterPostReadOnBoth": True,
        "pageOrUnexpectedRequestErrors": len(issues),
        "scope": "Android assets served over loopback HTTPS to Linux Chromium on a separate port from the relay. The iOS document ran in Linux WebKit. A linked Electron reader used two real standalone processes on a private display. One disposable Caddy service with distinct local relay, gateway and ledger. Chromium and Electron trust the test CA via temporary NSS. The Playwright driver validates TLS on behalf of the WebKit route. No mobile hardware, Java or Swift runtime, Apple build or production service.",
    }


def inspect_streams(chromium):
    # This second context observes the consumer's reads through completion.
    # It does not change the client during the cross-device test above.
    step("observing encrypted reply completion in a separate profile")
    writer = prepare(chromium, False, "streams")
    network = PublisherExchanges(writer)
    script = (source / "test/observe-streams.js").read_text().strip().removesuffix(";")
    writer.evaluate(script)
    click(writer, "Create a channel")
    writer.locator("dialog input").fill("Transport fixture")
    click(writer, "Create channel")
    expect(button(writer, "Invite followers")).to_be_enabled()
    timer(writer, True, readers=0)
    for i in range(12):
        publish(writer, "Test update " + str(i + 1))
        expect(writer.locator("article")).to_have_count(i + 1)
        click(writer, "Channel details")
        expect(
            writer.get_by_text("0 subscriptions · Only you can post", exact=True)
        ).to_be_visible()
        click(writer, "Cancel")
    report = network.report(writer, "streams", 26)
    reads = writer.evaluate("window.inspectTransfers()")
    assert len(reads) == report["http200WithFullBody"] and not issues
    for row in reads:
        assert row["status"] == 200 and row["received"] == report["bytesPerBody"]
        assert row["complete"] and not row["aborted"]
    report.update(
        completeReads=len(reads),
        abortedFetchSignals=0,
        acknowledgedPosts=12,
        scope="Separate temporary Chromium context. Test-only browser observers count each received byte, end of stream, HTTP status and fetch abort signal. The UI checks creation, 12 acknowledged posts and 13 subscription counts. Browser terminal events are counted independently. No mobile app process or field network.",
    )
    writer.context.close()
    return report


with (
    sync_playwright() as pw,
    monitor() as display,
    local_assets(fixture, assets, "/channels/") as host,
):
    android_base = host + "/channels/"
    chromium = pw.chromium.launch(
        executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"),
        env={**os.environ, **configuration},
    )
    webkit = pw.webkit.launch()
    try:
        report = exercise(chromium, webkit, display)
        report["streamCheck"] = inspect_streams(chromium)
        (fixture / "linked-result.json").write_text(json.dumps(report, indent=2))
    finally:
        webkit.close()
        chromium.close()
