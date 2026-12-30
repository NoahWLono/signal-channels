"""Run a live disposable service with independent Chromium and WebKit users."""

import json
import os
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path
from secrets import token_urlsafe

from playwright.sync_api import expect, sync_playwright

shots = Path("evidence/screenshots")
shots.mkdir(exist_ok=True, parents=True)
phrase = token_urlsafe(24)
out = []
errors = []
expect.set_options(timeout=20000)


def button(p, name):
    return p.get_by_role("button", name=name, exact=True).filter(visible=True)


def click(p, name):
    button(p, name).click()


def capture(p, filename):
    assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
    assert p.evaluate(
        "document.querySelector('#app').getBoundingClientRect().top===0 && !document.querySelector('.boot')"
    )
    p.screenshot(path=str(shots / (filename + ".png")))


def field(p, selector, s):
    p.locator(selector).filter(visible=True).first.fill(s)


def setup(browser, width, height, mobile=False, theme="light"):
    context = browser.new_context(
        viewport={"width": width, "height": height},
        is_mobile=mobile,
        has_touch=mobile,
        color_scheme=theme,
    )
    p = context.new_page()
    p.set_default_timeout(30000)
    p.on("pageerror", lambda e: errors.append(str(e)[:160]))
    p.on(
        "console",
        lambda m: (
            print("console:", m.text[:120])
            if m.type == "error" and "style-src" not in m.text
            else None
        ),
    )
    # Exercise an origin that already has a cookie. Only the static
    # document may receive it. No subscriber requests may carry it.
    context.add_cookies([dict(name="localMarker", value="synthetic", url=origin)])

    # Check headers on the receiving side with local-observer.ts. Chromium
    # reports provisional headers on failed offline requests that never left.
    p.goto(origin)
    p.get_by_text("Set up Channels").wait_for()
    if width == 1240:
        capture(p, "setup-desktop")
    if width == 390:
        capture(p, "setup-phone")
    p.locator("input[type=password]").nth(0).fill(phrase)
    p.locator("input[type=password]").nth(1).fill(phrase)
    click(p, "Continue")
    button(p, "Add a channel").wait_for()
    return p


def wait_ready(p):
    expect(p.locator(".retry")).to_have_count(0)
    expect(p.locator("[role=alert]")).to_have_count(0)


def publish(p, body):
    field(p, ".composer textarea", body)
    click(p, "Publish")
    expect(p.locator(".posttext").last).to_have_text(body)
    expect(p.locator("article footer").last.locator("svg")).to_be_visible()


def main():
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(
            executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium")
        )
        webkit = pw.webkit.launch()
        out.append(dict(chromium=chromium.version, webkit=webkit.version))
        w = setup(chromium, 1240, 820)
        capture(w, "empty")
        click(w, "Create a channel")
        field(w, "dialog input", "Ridgeline Notes")
        click(w, "Create channel")
        button(w, "Invite followers").wait_for()
        publish(w, "The coast trail is open again. The bridge near mile 4 has been repaired. 🌲")
        click(w, "Invite followers")
        invite = w.locator("dialog textarea")
        invite.wait_for()
        secret = invite.input_value()
        assert secret.startswith("channels:1:")
        click(w, "Show QR code")
        qr = w.get_by_role("img", name="Invitation QR code")
        expect(qr).to_be_visible()
        if os.getenv("VERIFY_QR"):
            import io

            import zxingcpp
            from PIL import Image

            # Decode the temporary invitation entirely in memory.
            scanned = zxingcpp.read_barcode(Image.open(io.BytesIO(qr.screenshot())))
            assert scanned and scanned.text == secret
            out.append("Independent local QR decoder recovered the exact invite")
        click(w, "Hide QR code")
        expect(qr).to_have_count(0)
        click(w, "Cancel")
        r = setup(webkit, 390, 844, True)
        click(r, "Follow with invite")
        field(r, "dialog textarea", secret)
        click(r, "Check invitation")
        button(r, "Follow channel").wait_for()
        capture(r, "check-invitation")
        click(r, "Follow channel")
        expect(r.locator("article")).to_have_count(1, timeout=12000)
        expect(r.locator(".composer")).to_have_count(0)
        wait_ready(r)
        out.append("WebKit independently followed and decrypted a Chromium post")
        publish(
            w,
            "Saturday’s walk starts at 8:30 by the north gate. Bring water and a light jacket. We’ll stop for lunch at the lookout.",
        )
        publish(
            w,
            "A quick update from the ridge\n\nFog is lifting over the bay. If you’re joining us late, meet at Pine Creek by 10.",
        )
        click(r, "Refresh posts")
        expect(r.locator("article")).to_have_count(3)
        capture(w, "publisher")
        capture(r, "reader")
        click(r, "Channel details")
        click(r, "Link a device")
        secrets = r.locator("dialog textarea")
        expect(secrets).to_have_count(2)
        packet, code = secrets.nth(0).input_value(), secrets.nth(1).input_value()
        click(r, "Cancel")
        linked = setup(chromium, 412, 915, True, "dark")
        click(linked, "Add a channel")
        click(linked, "Link a subscription")
        field(linked, "dialog textarea", packet)
        field(linked, "dialog input", code)
        click(linked, "Link subscription")
        expect(linked.locator("article")).to_have_count(1)
        expect(button(linked, "Refresh posts")).to_be_enabled()
        capture(linked, "linked-dark")
        click(w, "Channel details")
        w.get_by_text("1 subscription", exact=False).wait_for()
        capture(w, "details")
        click(w, "Reset invitations")
        click(w, "Reset invitations")
        button(w, "Invite followers").wait_for()
        out.append("Linked mobile reader, one slot and invite reset")
        r.reload()
        field(r, "input[type=password]", phrase)
        click(r, "Unlock")
        r.locator("button.row").click()
        expect(r.locator("article")).to_have_count(3)
        r.context.set_offline(True)
        click(r, "Refresh posts")
        expect(r.locator("[role=alert]")).to_be_visible()
        expect(r.locator("article")).to_have_count(3)
        r.context.set_offline(False)
        click(r, "Refresh posts")
        expect(button(r, "Refresh posts")).to_be_enabled()
        wait_ready(r)
        w.context.set_offline(True)
        publish_off = "Sent after reconnect"
        field(w, ".composer textarea", publish_off)
        click(w, "Publish")
        expect(button(w, "Retry")).to_be_enabled()
        w.context.set_offline(False)
        w.reload()
        field(w, "input[type=password]", phrase)
        click(w, "Unlock")
        w.locator("button.row").click()
        click(w, "Retry")
        expect(w.locator(".composer")).to_be_visible()
        click(r, "Refresh posts")
        expect(r.locator("article")).to_have_count(4)
        out.append("Passphrase unlock, offline cache and durable outbox after reload")
        hostile = "<img src=x onerror='alert(1)'> & 🏕️"
        publish(w, hostile)
        click(r, "Refresh posts")
        expect(r.locator(".posttext").last).to_have_text(hostile)
        assert r.locator("article img").count() == 0

        # An actual wall-clock expiry, including a foreground reader offline
        # at the deadline. Also check a custom day setting and its persistence.
        def timer():
            click(w, "Channel details")
            w.get_by_role("button", name="Disappearing messages").click()
            return w.get_by_role("combobox", name="Disappear after", exact=True)

        preset = timer()
        preset.select_option(label="Custom time")
        duration = w.get_by_label("Duration", exact=True)
        duration.fill("91")
        expect(button(w, "Save timer")).to_be_disabled()
        duration.fill("3")
        capture(w, "disappearing")
        click(w, "Save timer")
        expect(w.locator(".timerLink")).to_contain_text("3 days")
        w.reload()
        field(w, "input[type=password]", phrase)
        click(w, "Unlock")
        w.locator("button.row").click()
        expect(w.locator(".timerLink")).to_contain_text("3 days")
        preset = timer()
        expect(preset).to_have_value("-1")
        w.get_by_role("combobox", name="Unit", exact=True).select_option(label="Minutes")
        w.get_by_label("Duration", exact=True).fill("1")
        click(w, "Save timer")
        body = "Meet at the south trailhead. This update expires in one minute."
        publish(w, body)
        click(r, "Refresh posts")
        expect(r.locator(".posttext").last).to_have_text(body)
        expect(r.locator(".expiry")).to_have_count(1)
        click(r, "Channel details")
        expect(r.get_by_role("button", name="Disappearing messages")).to_have_count(0)
        click(r, "Cancel")
        r.context.set_offline(True)
        timer().select_option(label="Off")
        click(w, "Save timer")
        expect(w.locator(".timerLink")).to_have_count(0)
        expect(w.locator(".expiry")).to_have_count(1)
        expect(r.locator(".expiry")).to_have_count(0, timeout=80000)
        expect(w.locator(".expiry")).to_have_count(0)
        assert body not in w.locator("body").inner_text()
        assert body not in r.locator("body").inner_text()
        expect(r.locator("article")).to_have_count(5)
        r.context.set_offline(False)
        publish(w, "A new post after the timer")
        click(r, "Refresh posts")
        expect(r.locator(".posttext").last).to_have_text("A new post after the timer")
        expect(r.locator("article")).to_have_count(6)
        out.append(
            "Custom three-day setting survives restart. One minute elapsed on Chromium and offline WebKit. Both removed the post and received the next update."
        )
        click(linked, "Channel details")
        click(linked, "Unfollow everywhere")
        click(linked, "Unfollow everywhere")
        expect(linked.locator(".row")).to_have_count(0)
        # Drop any short-lived proof cached before the linked device left.
        r.reload()
        field(r, "input[type=password]", phrase)
        click(r, "Unlock")
        r.locator("button.row").click()
        expect(r.locator("[role=alert]")).to_contain_text("expired")
        click(w, "Channel details")
        click(w, "Close channel")
        click(w, "Close channel permanently")
        w.get_by_text("This channel is closed").wait_for()
        expect(w.locator(".composer")).to_have_count(0)
        click(w, "Lock")
        expect(w.locator("article")).to_have_count(0)
        out.append("Text-only rendering, unlink, final close and lock")
        field(w, "input[type=password]", phrase)
        click(w, "Unlock")
        sibling = w.context.new_page()
        sibling.goto(origin)
        field(sibling, "input[type=password]", phrase)
        click(sibling, "Unlock")
        sibling.locator("button.row").click()
        expect(sibling.locator(".posttext").first).to_be_visible()
        click(w, "Privacy and devices")
        click(w, "Change passphrase")
        replacement = token_urlsafe(24)
        for idx, item in enumerate([phrase, replacement, replacement]):
            w.locator("dialog input").nth(idx).fill(item)
        click(w, "Save and lock")
        w.get_by_text("Welcome back").wait_for(timeout=30000)
        sibling.get_by_text("Welcome back").wait_for(timeout=30000)
        expect(sibling.locator("article")).to_have_count(0)
        sibling.close()
        field(w, "input[type=password]", replacement)
        click(w, "Unlock")
        w.locator("button.row").click()
        w.get_by_text("This channel is closed").wait_for()
        out.append(
            "Local passphrase replacement preserves encrypted state and locks the second open tab"
        )
        assert not errors, errors
        chromium.close()
        webkit.close()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir="build") as tmp:
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = str(s.getsockname()[1])
        origin = "http://127.0.0.1:" + port
        proc = subprocess.Popen(
            ["node", "test/local-observer.ts"],
            env={**os.environ, "PORT": port, "CHANNEL_DATA": tmp, "MODE": "local"},
        )
        try:
            for _ in range(120):
                try:
                    with urllib.request.urlopen(origin + "/healthz", timeout=1):
                        break
                except OSError:
                    time.sleep(0.1)
            main()
        finally:
            proc.terminate()
            proc.wait()
        received = json.loads((Path(tmp) / "headers.json").read_text())
        print(received)
        for group in received.values():
            assert min(group["controlCookies"], group["config"], group["tunnel"]) > 0, received
            assert group["cookie"] == group["referer"] == group["authorization"] == 0, received
        out.append({"receivedByLocalServer": received})
        Path("evidence/browser.json").write_text(json.dumps(out, indent=2) + "\n")
        print(out)
