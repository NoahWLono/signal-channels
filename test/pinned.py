"""Run through a disposable TLS front end with a profile-specific test CA.

Called from test/https.ts. The browser has a new empty HOME and NSS store.
Certificate verification stays enabled. Only the generated static directory
is exposed on the loopback listener, with no private configuration or logs.
"""

import json
import os
import subprocess
import sys
from pathlib import Path
from secrets import token_urlsafe

from fixture_assets import local_assets
from playwright.sync_api import expect, sync_playwright

root = Path(sys.argv[1]).resolve()
app = root / "pinned/dist"
home = root / "browser-home"
profile = home / ".pki/nssdb"
profile.mkdir(exist_ok=False, parents=True)
db = "sql:" + str(profile)
subprocess.run(["certutil", "-N", "-d", db, "--empty-password"], check=True)
subprocess.run(
    ["certutil", "-A", "-d", db, "-n", "Disposable local CA", "-t", "C,,", "-i", root / "ca.pem"],
    check=True,
)
# Recent Chromium builds use XDG_DATA_HOME/pki/nssdb instead of ~/.pki/nssdb.
data = home / ".local/share"
data.mkdir(exist_ok=True, parents=True)
(data / "pki").symlink_to(home / ".pki", target_is_directory=True)
relay = json.loads((root / "gateway/connection.json").read_text())["relay"]
assert relay.startswith("https://127.0.0.1:")
files = {p.name: p.read_bytes() for p in app.iterdir() if p.is_file() and not p.is_symlink()}


def click(page, name):
    page.get_by_role("button", name=name, exact=True).filter(visible=True).first.click()


def exercise(origin):
    expect.set_options(timeout=45000)
    tunnel = []
    errors = []
    sent_cookies = []
    with sync_playwright() as engine:
        browser = engine.chromium.launch(
            executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"),
            env={
                **os.environ,
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(home / ".config"),
                "XDG_DATA_HOME": str(data),
            },
        )

        def profile():
            context = browser.new_context()
            context.add_cookies(
                [dict(name="localMarker", value="synthetic", url=origin, secure=True)]
            )
            page = context.new_page()
            page.set_default_timeout(45000)
            page.on("pageerror", lambda e: errors.append(type(e).__name__))

            def request(req):
                if req.url == relay:
                    headers = req.all_headers()
                    tunnel.append(req)
                    assert req.method == "POST"
                    assert headers.get("content-type") == "message/ohttp-req"
                    assert not any(k in headers for k in ("cookie", "referer", "authorization"))
                elif req.url.startswith(origin + "/") and not req.url.endswith("/config.json"):
                    if req.url == origin + "/":
                        sent_cookies.append(
                            "localMarker=synthetic" in req.all_headers().get("cookie", "")
                        )
                else:
                    errors.append("unexpected endpoint")

            context.on("request", request)
            page.goto(origin)
            expect(page.get_by_text("Set up Channels")).to_be_visible()
            expect(page.locator("textarea")).to_have_count(0)
            assert page.evaluate("isSecureContext")
            policy = page.locator("meta[http-equiv='Content-Security-Policy']").get_attribute(
                "content"
            )
            assert "connect-src " + relay + ";" in policy
            password = token_urlsafe(18)
            for index in range(2):
                page.locator("input").nth(index).fill(password)
            click(page, "Continue")
            expect(page.get_by_role("button", name="Add a channel")).to_be_visible()
            return page

        author = profile()
        click(author, "Create a channel")
        title = "Pinned browser test"
        author.locator("dialog input").fill(title)
        click(author, "Create channel")
        expect(author.get_by_role("button", name="Invite followers")).to_be_visible()
        click(author, "Channel details")
        author.get_by_role("button", name="Disappearing messages").click()
        author.get_by_role("combobox", name="Disappear after", exact=True).select_option(
            label="Custom time"
        )
        author.get_by_label("Duration", exact=True).fill("3")
        click(author, "Save timer")
        message = "Private synthetic text " + token_urlsafe(16)
        author.locator(".composer textarea").fill(message)
        click(author, "Publish")
        expect(author.locator("article footer svg")).to_be_visible()
        click(author, "Invite followers")
        invitation = author.locator("dialog textarea").input_value()
        follower = profile()
        click(follower, "Follow with invite")
        follower.locator("dialog textarea").fill(invitation)
        click(follower, "Check invitation")
        click(follower, "Follow channel")
        expect(follower.locator(".posttext")).to_have_text(message)
        expect(follower.locator(".expiry")).to_have_count(1)
        expect(follower.locator(".composer")).to_have_count(0)
        assert len(tunnel) >= 5 and not errors, errors
        assert len(sent_cookies) >= 2 and all(sent_cookies)
        for req in tunnel:
            payload = req.post_data_buffer
            assert payload and all(v.encode() not in payload for v in (title, message, invitation))
        result = {
            "browser": browser.version,
            "tlsCertificateValidation": True,
            "freshContexts": 2,
            "pinnedRelayOnly": True,
            "tunnelRequests": len(tunnel),
            "cookiePresentAtStaticOrigin": True,
            "tunnelWithoutCookieOrReferrer": True,
            "syntheticTextNotInOuterRequests": True,
            "timedTextVerifiedReadOnly": True,
        }
        browser.close()
        return result


with local_assets(root, files) as origin:
    result = exercise(origin)
    (root / "pinned-result.json").write_text(json.dumps(result, indent=2))
