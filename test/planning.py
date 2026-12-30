"""Compare the offline worksheet with independently computed values in two engines."""

import hashlib
import json
import math
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

html = Path("build/Delivery-calculator.html").resolve()
data = json.loads(Path("evidence/traffic.json").read_text())
sizes = data["measurements"]


def show(value, places):
    return f"{value:,.{places}f}".rstrip("0").rstrip(".")


def units(value):
    scales = ["B", "kB", "MB", "GB", "TB"]
    while value >= 1000 and len(scales) > 1:
        scales.pop(0)
        value /= 1000
    return f"{show(value, 2)} {scales[0]}"


def exercise(browser, width, name):
    scenarios = 0
    cycles = []
    context = browser.new_context(viewport={"width": width, "height": 878})
    page = context.new_page()
    page.set_default_timeout(60000)
    errors = []
    requests = []
    page.on("request", lambda request: requests.append(request.url))
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on(
        "console", lambda message: errors.append(message.text) if message.type == "error" else None
    )
    if name == "chromium":
        page.add_init_script(path="node_modules/axe-core/axe.min.js")
    url = "http://127.0.0.1/Delivery-calculator.html"
    page.route(
        "**/*",
        lambda route: (
            route.fulfill(path=html, content_type="text/html; charset=utf-8")
            if route.request.url == url
            else route.abort()
        ),
    )
    page.goto(url)
    assert not errors, errors

    def content(which):
        return page.locator("#" + which).text_content()

    def check(n, seconds, part, label, cold):
        nonlocal scenarios
        scenarios += 1
        assert content("rValue") == f"{n:,}"
        assert content("sValue") == str(seconds) + " s"
        assert content("fValue") == str(part) + "%"
        issued = n if cold else n * seconds / 900
        assert content("rate") == show((issued + n) / seconds, 1)
        directions = []
        for metric, key in [("in", "request"), ("out", "response")]:
            transferred = (
                issued * sizes["issue"][key]
                + n * (part * sizes[label][key] + (100 - part) * sizes["empty"][key]) / 100
            )
            directions.append(transferred)
            assert content(metric) == units(transferred / seconds) + "/s", (
                metric,
                content(metric),
                transferred / seconds,
            )
        assert content("total") == units(sum(directions))
        assert page.locator("#cycle").is_visible() == (not cold)
        if not cold:
            # Use the measured total minus the averaged issuance contribution
            # to get page-only traffic. Integrate the bars over the full cycle.
            issue_bytes = sum(sizes["issue"][k] for k in ("request", "response"))
            warm = (sum(directions) - issued * issue_bytes) / seconds
            early = warm + n * issue_bytes / seconds
            assert content("earlyLabel") == f"First {seconds} seconds"
            assert content("lateLabel") == f"Next {900 - seconds} seconds"
            assert content("earlyRate") == show(2 * n / seconds, 1) + " requests/s"
            assert content("lateRate") == show(n / seconds, 1) + " requests/s"
            assert content("earlyTraffic") == units(early) + "/s on one hop"
            assert content("lateTraffic") == units(warm) + "/s on one hop"
            assert math.isclose(
                (early * seconds + warm * (900 - seconds)) / 900, sum(directions) / seconds
            )
            bars = page.locator("#minuteBars rect").evaluate_all(
                "nodes => nodes.map(r => [r.getAttribute('class'), +r.getAttribute('x'), +r.getAttribute('height')])"
            )
            assert [(x, h) for t, x, h in bars if t == "read"] == [
                (m * 60 + 3, 50) for m in range(15)
            ]
            extra = [(x, h) for t, x, h in bars if t == "issue"]
            assert [x for x, _ in extra] == [m * 60 + 3 for m in range(math.ceil(seconds / 60))]
            assert math.isclose(sum(h for _, h in extra) * 60 / 50, seconds)
            assert all(0 < h <= 50 for _, h in extra)
            cycles.append(seconds)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert page.evaluate(
            "Array.from(document.querySelectorAll('.card,.row,table,input,select')).every(x=>x.scrollWidth<=x.clientWidth+1)"
        )

    def slide(widget, key):
        page.locator("#" + widget).focus()
        page.keyboard.press(key)

    check(5000000, 150, 20, "timed", False)
    assert page.locator("#samples tr").count() == 8
    if name == "chromium":
        violations = page.evaluate(
            """async ()=> (await axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]}})).violations.map(x=>[x.id,x.nodes.map(n=>n.target)])"""
        )
        assert not violations, violations
    for key, seconds in [("Home", 120), ("ArrowRight", 125), ("End", 180)]:
        slide("seconds", key)
        check(5000000, seconds, 20, "timed", False)
    page.locator("#scenario").select_option("cold")
    slide("fraction", "End")
    check(5000000, 60, 100, "timed", True)
    slide("readers", "Home")
    slide("seconds", "Home")
    for label in ["page", "timedPage", "long", "short", "timedLong"]:
        page.locator("#payload").select_option(label)
        check(1000, 5, 100, label, True)
    slide("fraction", "Home")
    check(1000, 5, 0, "timedLong", True)
    page.locator("#reset").click()
    check(5000000, 150, 20, "timed", False)
    assert not errors, errors
    assert requests == [url], requests
    context.close()
    return {
        "engine": name,
        "version": browser.version,
        "width": width,
        "scenarios": scenarios,
        "renewalIntervals": cycles,
        "externalRequests": 0,
        "reflow": "PASS",
        "estimates": "PASS",
    }


with sync_playwright() as pw:
    result = []
    for browser, width, name in [
        (
            pw.chromium.launch(executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium")),
            1240,
            "chromium",
        ),
        (pw.webkit.launch(), 350, "webkit"),
    ]:
        result.append(exercise(browser, width, name))
        browser.close()
    print(
        json.dumps(
            {
                "engines": result,
                "calculatorSHA256": hashlib.sha256(html.read_bytes()).hexdigest(),
                "axeChromiumViolations": 0,
                "scope": "Self-contained worksheet, simulated loopback origin. Arithmetic uses the captured message sizes. No traffic projection is a service capacity result.",
            },
            indent=2,
        )
    )
