"""Run the exact profile-flow JS from the standalone XCTest bundle in WebKit.

Exercises the embedded app and DOM actions only. The test uses no Apple APIs.
"""

import json
import re
import secrets
import textwrap
from pathlib import Path

from playwright.sync_api import sync_playwright

path = Path("build/ios")
swift = (path / "ChannelsHostTests.swift").read_text()
settings = re.search(r'private let testConnection = #"(.*)"#', swift)[1]
public = json.loads(settings)
assert (
    sorted(public) == ["issuer", "pin", "relay"]
    and public["relay"] == "https://offline.invalid/ohttp"
)
flow = textwrap.dedent(swift.split('private let profileFlow = """', 1)[1].split('"""', 1)[0])
assert "await waitFor(locked)" in flow and "wrong" in flow
with sync_playwright() as pw:
    browser = pw.webkit.launch()
    page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    origin = "https://channels.local.invalid/"
    requests = []
    errors = []
    page.on("request", lambda req: requests.append(req.url))
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    page.route(
        "**/*",
        lambda route: (
            route.fulfill(
                path=path / "PrivateChannelsClient.html", content_type="text/html; charset=utf-8"
            )
            if route.request.url == origin
            else route.abort()
        ),
    )
    page.goto(origin, timeout=80000)
    page.wait_for_selector("main.entry", timeout=80000)
    assert page.evaluate("isSecureContext && !!crypto.subtle && !!indexedDB && !!WebAssembly")
    phrase = secrets.token_urlsafe(30)
    assert page.evaluate(
        "async ({phrase, settings}) => {\n" + flow + "\n}", {"phrase": phrase, "settings": settings}
    )
    assert page.locator("form input[type='password']").count() == 1
    assert page.locator("form input[type='password']").input_value() == ""
    assert page.locator("main.workspace").count() == 0
    assert requests == [origin] and not errors
    print(
        json.dumps(
            {
                "engine": "Playwright WebKit",
                "version": browser.version,
                "executedProfileFlowFromXCTestSource": True,
                "firstSetup": True,
                "unlockAfterWrongPassphrase": True,
                "returnsToBlankLockedForm": True,
                "externalRequests": 0,
                "scope": "Linux WebKit with the generated single-document app at a simulated reserved origin. Runs only the JS test body. No Swift execution, Apple build, Simulator or device.",
            },
            indent=2,
        )
    )
    browser.close()
