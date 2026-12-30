"""Exercise the same bundled document and assets as native shells on isolated origins."""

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

expect.set_options(timeout=25000)


def run(browser, origin, apple, local, config, invite):
    p = browser.new_page(viewport={"width": 375, "height": 812}, is_mobile=True, has_touch=True)
    p.set_default_timeout(30000)
    problems = []
    taking_screenshot = False
    p.on("pageerror", lambda ex: problems.append(str(ex)[:100]))

    def on_console(message):
        if message.type != "error":
            return
        # Playwright can try to inject a temporary CSS rule when capturing
        # an image. Leave CSP intact and run the main check without this step.
        if taking_screenshot and "style-src" in message.text:
            print("Screenshot helper stylesheet was blocked")
        else:
            problems.append(message.text[:150])

    p.on("console", on_console)

    def serve(route):
        url = route.request.url
        if url.startswith(origin):
            if apple:
                route.fulfill(
                    path="build/ios/PrivateChannelsClient.html",
                    content_type="text/html; charset=utf-8",
                )
            else:
                route.fulfill(path="dist/" + url.rsplit("/", 1)[-1])
        elif url == config["relay"]:
            result = route.fetch(url=local + "/ohttp")
            route.fulfill(response=result)
        else:
            problems.append("unexpected outbound request")
            route.abort()

    p.route("**/*", serve)
    p.goto(origin if apple else origin + "index.html")
    p.locator("textarea").first.fill(json.dumps(config))
    password = token_urlsafe(18)
    p.locator("input").nth(0).fill(password)
    p.locator("input").nth(1).fill(password)

    def click(name):
        p.get_by_role("button", name=name, exact=True).filter(visible=True).click()

    click("Continue")
    click("Create a channel")
    p.locator("dialog input").fill("Ridgeline Notes")
    click("Create channel")
    p.get_by_role("button", name="Invite followers").wait_for()
    click("Channel details")
    p.get_by_role("button", name="Disappearing messages").click()
    p.get_by_role("combobox", name="Disappear after", exact=True).select_option(label="Custom time")
    p.get_by_label("Duration", exact=True).fill("3")
    expect(p.get_by_role("combobox", name="Unit", exact=True)).to_have_value("86400")
    assert p.evaluate(
        "document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth"
    )
    if apple and os.environ.get("CAPTURE_REVIEW") == "1":
        taking_screenshot = True
        p.screenshot(path="evidence/screenshots/timer-mobile.png", caret="initial")
        taking_screenshot = False
    click("Save timer")
    expect(p.locator(".timerLink")).to_contain_text("3 days")
    p.locator(".composer textarea").fill("One post")
    click("Publish")
    expect(p.locator("article footer svg")).to_be_visible(timeout=25000)
    p.reload()
    p.locator("input").first.fill(password)
    click("Unlock")
    p.locator(".row").first.click()
    expect(p.locator(".posttext")).to_have_text("One post")
    expect(p.locator(".expiry")).to_have_count(1)
    expect(p.locator(".timerLink")).to_contain_text("3 days")
    click("Back to channels")
    click("Add a channel")
    click("Follow with invite")
    p.locator("dialog textarea").fill(invite)
    click("Check invitation")
    click("Follow channel")
    expect(p.locator(".posttext")).to_have_text("An independently signed post")
    expect(p.locator(".expiry")).to_have_count(1)
    expect(p.locator(".composer")).to_have_count(0)
    expect(p.locator(".readonly")).to_contain_text("Only the publisher")
    assert not problems, problems
    p.close()
    return {
        "origin": origin,
        "engine": browser.version,
        "bundledDocument": True,
        "publishAndReload": "pass",
        "independentAuthorReadOnly": "pass",
        "customTimerAndTimedPost": "pass",
        "pageAndConsoleErrors": len(problems),
    }


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir="build") as tmp, sync_playwright() as pw:
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = str(s.getsockname()[1])
        origin = "http://127.0.0.1:" + port
        proc = subprocess.Popen(
            ["node", "src/main.ts"],
            env={**os.environ, "PORT": port, "CHANNEL_DATA": tmp, "MODE": "local"},
        )
        try:
            for _ in range(120):
                try:
                    with urllib.request.urlopen(origin + "/config.json", timeout=1) as r:
                        config = json.load(r)
                    break
                except OSError:
                    time.sleep(0.1)
            config["relay"] = "https://relay.invalid/ohttp"
            invite = subprocess.check_output(
                ["node", "test/author-fixture.ts", tmp + "/connection.json"], text=True
            )
            results = []
            for browser, url, apple in [
                (pw.webkit.launch(), "https://channels.local.invalid/", True),
                (
                    pw.chromium.launch(
                        executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium")
                    ),
                    "https://appassets.androidplatform.net/channels/",
                    False,
                ),
            ]:
                results.append(run(browser, url, apple, origin, config, invite))
                browser.close()
            print(results)
            Path("evidence/embedded.json").write_text(json.dumps(results, indent=2) + "\n")
        finally:
            proc.terminate()
            proc.wait()
