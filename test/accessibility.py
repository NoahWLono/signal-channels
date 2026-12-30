"""Keyboard, reflow and automated accessibility checks on a loopback fixture."""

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

expect.set_options(timeout=45000)
issues = []
results = []
tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]


def examine(page, name):
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), name
    assert page.evaluate(
        "Array.from(document.querySelectorAll('dialog[open],.thread,.entry')).every(e=>e.scrollWidth<=e.clientWidth+1)"
    ), name
    report = page.evaluate(
        """async tags=>{
        const r=await window.axe.run(document,{runOnly:{type:"tag",values:tags},resultTypes:["violations"]});
        return {title:r.testEngine.version,pass:r.passes.length,review:r.incomplete.length,issues:r.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
    }""",
        tags,
    )
    if report["issues"]:
        issues.append([name, report["issues"]])
    print(name, report, flush=True)
    results.append({"screen": name, **report})


def check(browser, origin, width, theme):
    c = browser.new_context(
        color_scheme=theme, viewport={"width": width, "height": 740}, reduced_motion="reduce"
    )
    p = c.new_page()
    p.set_default_timeout(50000)
    # This local test dependency is injected into a throwaway page by the
    # automation runner. No accessibility scanner is bundled with the app.
    p.add_init_script(path="node_modules/axe-core/axe.min.js")
    p.goto(origin)
    p.get_by_role("heading", name="Set up Channels").wait_for()
    title = f"{width} {theme} "
    examine(p, title + "setup")
    phrase = token_urlsafe(24)
    p.locator("input").nth(0).fill(phrase)
    p.locator("input").nth(1).fill(phrase)
    p.keyboard.press("Enter")

    def button(name):
        return p.get_by_role("button", name=name, exact=True).filter(visible=True)

    add = button("Add a channel")
    add.wait_for()
    examine(p, title + "empty")
    add.focus()
    p.keyboard.press("Enter")
    p.locator("dialog").wait_for()
    assert p.evaluate("!!document.activeElement.closest('dialog')")
    p.keyboard.press("Escape")
    expect(p.locator("dialog")).to_have_count(0)
    add.click()
    p.get_by_role("dialog").get_by_role("button", name="Create a channel", exact=True).click()
    p.locator("dialog input").fill("Field notes")
    button("Create channel").click()
    button("Invite followers").wait_for()
    p.locator(".composer textarea").fill("Walk starts at ten.")
    button("Publish").click()
    p.locator("article footer svg").wait_for()
    examine(p, title + "publisher")
    button("Channel details").click()
    p.get_by_text("0 subscriptions", exact=False).wait_for()
    examine(p, title + "details")
    p.get_by_role("button", name="Disappearing messages").click()
    p.get_by_role("combobox", name="Disappear after").select_option(label="Custom time")
    p.get_by_label("Duration", exact=True).fill("3")
    examine(p, title + "timer")
    button("Save timer").click()
    p.locator(".timerLink").wait_for()
    button("Invite followers").click()
    p.locator("dialog textarea").wait_for()
    button("Show QR code").click()
    p.locator(".qr svg").wait_for()
    examine(p, title + "invite")
    p.keyboard.press("Escape")
    expect(p.locator("dialog")).to_have_count(0)
    c.close()


def main():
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
            for _ in range(240):
                try:
                    with urllib.request.urlopen(origin + "/healthz", timeout=1):
                        break
                except OSError:
                    time.sleep(0.1)
            b = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"))
            for width, theme in [(1120, "light"), (320, "dark")]:
                check(b, origin, width, theme)
            assert not issues, issues
            output = {
                "chromium": b.version,
                "tags": tags,
                "checks": results,
                "scope": "Automated axe-core results and keyboard, layout width and dialog checks on synthetic profiles. Review counts require human assessment. A full accessibility or screen-reader audit is still required.",
            }
            Path("evidence/accessibility.json").write_text(json.dumps(output, indent=2) + "\n")
            b.close()
        finally:
            proc.terminate()
            proc.wait()


if __name__ == "__main__":
    main()
