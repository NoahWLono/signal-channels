"""Exercise custom day timers at exact simulated instants in two time zones.

No host time or delivered files are modified. Only the two Playwright browser
clocks and the disposable loopback service's Date.now use fixed timestamps.
"""

import hashlib
import json
import os
import secrets
import sqlite3
import sys
import time
from contextlib import closing
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from playwright.sync_api import expect, sync_playwright
from storage_lifetime import click, local_service, send, service, setup

DAY = 86_400_000
START = int(datetime(2027, 3, 13, 17, 7, 15, tzinfo=UTC).timestamp() * 1000)
DAYS = [1, 3, 28, 90]
REJECT = ["0", "-1", "1.5", "91"]
ZONES = ["America/New_York", "Pacific/Auckland"]
MARKS = ["No timer on the first post"] + [f"Visible for {n} days" for n in DAYS]
MARKS.append("No timer on the last post")
expect.set_options(timeout=60000)


def utc(ms):
    return datetime.fromtimestamp(ms / 1000, UTC).isoformat(timespec="milliseconds")


def lock(page):
    click(page, "Lock")
    page.get_by_text("Welcome back").wait_for()
    expect(page.locator("article")).to_have_count(0)


def unlock(page, phrase):
    page.locator("input[type=password]").fill(phrase)
    click(page, "Unlock")
    page.locator("button.row").click()


def publish_untimed(page, message):
    page.locator(".composer textarea").fill(message)
    click(page, "Publish")
    expect(page.locator(".posttext").last).to_have_text(message)
    expect(page.locator("article footer").last.locator("svg")).to_be_visible()
    expect(page.locator("article").last.locator(".expiry")).to_have_count(0)


def options(writer):
    click(writer, "Channel details")
    writer.get_by_role("button", name="Disappearing messages").click()
    return writer.get_by_role("combobox", name="Disappear after", exact=True)


def choose_invalid(writer):
    options(writer).select_option(label="Custom time")
    writer.get_by_role("combobox", name="Unit", exact=True).select_option(label="Days")
    number = writer.get_by_label("Duration", exact=True)
    save = writer.get_by_role("button", name="Save timer", exact=True)
    for value in REJECT:
        number.fill(value)
        expect(number).to_have_attribute("aria-invalid", "true")
        expect(save).to_be_disabled()
    number.fill("90")
    expect(number).to_have_attribute("aria-invalid", "false")
    expect(save).to_be_enabled()
    click(writer, "Cancel")


def positions(page, shown, publisher=False):
    texts = [MARKS[i] for i in shown]
    expect(page.locator(".posttext")).to_have_text(texts)
    expect(page.locator(".composer")).to_have_count(int(publisher))
    expect(page.locator("article .expiry")).to_have_count(len(shown) - 2)


def display(page, zone):
    # Compare the text to independent IANA time zone data. Normalize spacing
    # (including locale-specific nonbreaking spaces) but keep the time of day.
    expected = []
    offsets = []
    for days in [0, *DAYS]:
        instant = START + DAY * days
        local = datetime.fromtimestamp(instant / 1000, ZoneInfo(zone))
        offset = int(local.utcoffset().total_seconds() / 60)
        assert page.evaluate("t => -new Date(t).getTimezoneOffset()", instant) == offset
        offsets.append(offset)
        if days:
            month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"][local.month - 1]
            hour = local.hour % 12 or 12
            ampm = "AM" if local.hour < 12 else "PM"
            expected.append(
                f"Disappears {month} {local.day}, {local.year} at {hour}:{local.minute:02} {ampm}"
            )
    shown = [" ".join(v.split()) for v in page.locator("article .expiry span").all_text_contents()]
    assert shown == expected, (zone, shown, expected)
    assert len(set(offsets)) == 2
    return {"zone": zone, "utcOffsetMinutes": offsets, "deadlines": shown}


def check_ledger(database, expected):
    end = time.monotonic() + 50
    while time.monotonic() < end:
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as conn:
            rows = conn.execute("SELECT n,untilTime FROM attachment ORDER BY n").fetchall()
            assert conn.execute("SELECT count(*) FROM post").fetchone() == (6,)
            assert conn.execute("SELECT members FROM channel").fetchone() == (2,)
        if rows == [(n, START + DAYS[n - 1] * DAY) for n in expected]:
            return
        time.sleep(0.2)
    raise AssertionError(("wrong stored deadlines", rows, expected))


def travel(root, pages, when):
    pending = root / "trial-time.next"
    pending.write_text(str(when))
    pending.replace(root / "trial-time-ms")
    for page in pages:
        page.clock.set_fixed_time(utc(when))
        assert page.evaluate("Date.now()") == when


def run(pw, origin, data, root):
    print("Setting up three independent local profiles", file=sys.stderr, flush=True)
    chromium = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"))
    webkit = pw.webkit.launch()
    phrases = [secrets.token_urlsafe(24) for _ in range(3)]
    browsers = [chromium, webkit, chromium]
    pages = [
        setup(browser, origin, phrase, timezone=zone, at=utc(START))
        for browser, phrase, zone in zip(browsers, phrases, [*ZONES, "UTC"], strict=True)
    ]
    writer, reader, dormant = pages
    errors = []
    for p in pages:
        p.on("pageerror", lambda _: errors.append("page error"))
        assert p.evaluate("Date.now()") == START
    click(writer, "Create a channel")
    writer.locator("dialog input").fill("Calendar")
    click(writer, "Create channel")
    publish_untimed(writer, MARKS[0])
    click(writer, "Invite followers")
    secret = writer.locator("dialog textarea").input_value()
    click(writer, "Cancel")
    for p in [reader, dormant]:
        click(p, "Follow with invite")
        p.locator("dialog textarea").fill(secret)
        click(p, "Check invitation")
        click(p, "Follow channel")
        expect(p.locator(".posttext")).to_have_text(MARKS[0])
        expect(p.locator(".composer")).to_have_count(0)
    lock(dormant)
    dormant.context.set_offline(True)
    print("Checking day entry and published deadlines", file=sys.stderr, flush=True)
    choose_invalid(writer)
    for i, days in enumerate(DAYS):
        send(writer, "Days", days, MARKS[i + 1])
    options(writer).select_option(label="Off")
    click(writer, "Save timer")
    publish_untimed(writer, MARKS[-1])
    click(reader, "Refresh posts")
    for p in [writer, reader]:
        positions(p, list(range(6)), p is writer)
    views = [display(p, z) for p, z in zip([writer, reader], ZONES, strict=True)]
    database = data / "db.sqlite"
    check_ledger(database, [1, 2, 3, 4])
    for p in [writer, reader]:
        lock(p)
        p.context.set_offline(True)
    checks = []
    for i, days in enumerate(DAYS, 1):
        for delta in [-1, 0]:
            print(f"Checking day {days} with offset {delta} ms", file=sys.stderr, flush=True)
            travel(root, pages, START + DAY * days + delta)
            live = list(range(i + (delta == 0), 5))
            shown = [0, *live, 5]
            for p, phrase in zip([writer, reader], phrases[:2], strict=True):
                assert p.evaluate("!navigator.onLine")
                unlock(p, phrase)
                positions(p, shown, p is writer)
                lock(p)
            check_ledger(database, live)
            checks.append(
                {"day": days, "offsetMs": delta, "visibleToEach": shown, "bodyRows": live}
            )
    print("Checking first read after 90 simulated days", file=sys.stderr, flush=True)
    dormant.context.set_offline(False)
    unlock(dormant, phrases[-1])
    positions(dormant, [0, 5])
    expect(dormant.locator("[role=alert]")).to_have_count(0)
    assert not errors
    result = {
        "chromium": chromium.version,
        "webkit": webkit.version,
        "serviceSHA256": hashlib.sha256((service / "server.mjs").read_bytes()).hexdigest(),
        "clientSHA256": hashlib.sha256((service / "dist/app.js").read_bytes()).hexdigest(),
        "simulatedStart": utc(START),
        "customDays": DAYS,
        "rejectedDayEntries": REJECT,
        "publisherAndReader": views,
        "offlineUnlocks": 16,
        "boundaries": checks,
        "signedPostsRetained": 6,
        "dormantReaderAfter90Days": [0, 5],
        "scope": "Simulated UTC instants in a loopback service and browser contexts. Real UI, vaults, channel credentials, ledger cleanup and read-only catch-up. Two local time zones cross opposite daylight-saving transitions. No elapsed days, native mobile runtime or OS clock changes.",
    }
    chromium.close()
    webkit.close()
    return result


if __name__ == "__main__":
    with local_service(start_at=START) as (origin, data, root), sync_playwright() as pw:
        print(json.dumps(run(pw, origin, data, root), indent=2))
