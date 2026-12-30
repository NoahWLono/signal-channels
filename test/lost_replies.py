"""Lose encrypted replies only after a local service has produced them.

This exercises the packaged client and service. Playwright intercepts just
the local test endpoint. None of the test instrumentation ships in the app.
"""

import hashlib
import json
import os
import secrets
import sqlite3
import sys
import time
from contextlib import closing

from channel_days import START, lock, options, publish_untimed, travel, unlock, utc
from playwright.sync_api import expect, sync_playwright
from storage_lifetime import click, local_service, service, setup

expect.set_options(timeout=60000)
first = "Before the lost reply"
timed = "Accepted before the disconnect"
after = "Following the expired update"
last = "Following another disconnect"


def snapshot(data):
    db = (data / "db.sqlite").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(db, uri=True)) as conn:
        conn.execute("BEGIN")
        assert conn.execute("SELECT count(*) FROM channel").fetchone() == (1,)
        members, head, tip = conn.execute("SELECT members,head,tip FROM channel").fetchone()
        assert conn.execute("SELECT count(*) FROM follower").fetchone() == (members,)
        assert conn.execute("SELECT count(*) FROM post").fetchone() == (head,)
        bodies = conn.execute("SELECT count(*) FROM attachment").fetchone()[0]
        spent = conn.execute("SELECT count(*) FROM spent").fetchone()[0]
        return (members, head, bodies, spent, tip)


class Loss:
    def __init__(self, origin, owner):
        self.url = origin + "/ohttp"
        self.events = []
        self.owner = owner

    def next_reply(self, name):
        print("Withholding " + self.owner + " " + name, file=sys.stderr, flush=True)

        def drop(route):
            request = route.request
            assert request.url == self.url and request.method == "POST"
            assert request.headers.get("content-type") == "message/ohttp-req"
            assert not {"cookie", "authorization", "referer"}.intersection(request.headers)
            response = route.fetch(max_retries=0, max_redirects=0, timeout=45000)
            assert response.status == 200
            assert response.headers.get("content-type") == "message/ohttp-res"
            assert len(response.body()) > 32
            self.events.append(name)
            response.dispose()
            route.abort("connectionreset")

        return drop

    def lose(self, page, name, submit, message=None):
        before = len(self.events)
        page.route(self.url, self.next_reply(name), times=1)
        submit()
        expect(page.locator("[role=alert]")).to_contain_text("Check your connection and retry")
        assert len(self.events) == before + 1 and self.events[-1] == name
        if message:
            expect(page.locator(".retry")).to_contain_text(message)
            expect(page.get_by_role("button", name="Retry", exact=True)).to_be_enabled()
        else:
            expect(page.locator(".retry")).to_have_count(0)
            expect(page.locator(".composer")).to_have_count(0)


def refresh(page, posts):
    click(page, "Refresh posts")
    expect(page.get_by_role("button", name="Refresh posts", exact=True)).to_be_enabled()
    expect(page.locator(".posttext")).to_have_text(posts)
    expect(page.locator("[role=alert], .composer")).to_have_count(0)


def retry(page):
    click(page, "Retry")
    expect(page.locator(".retry, [role=alert]")).to_have_count(0)


def exercise(writer_engine, reader_engine, writer_name, reader_name):
    with local_service(start_at=START) as (origin, data, root):
        a, b = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
        writer = setup(writer_engine, origin, a, at=utc(START), intercept=True)
        reader = setup(reader_engine, origin, b, at=utc(START), intercept=True)
        lost = Loss(origin, writer_name + " to " + reader_name)
        errors = []
        for page in (writer, reader):
            page.on("pageerror", lambda _: errors.append("error"))
        click(writer, "Create a channel")
        writer.locator("dialog input").fill("Recovery exercise")
        lost.lose(writer, "create", lambda: click(writer, "Create channel"), "Waiting to create")
        before = snapshot(data)
        assert before[:4] == (0, 0, 0, 0)
        retry(writer)
        assert snapshot(data) == before
        publish_untimed(writer, first)
        click(writer, "Invite followers")
        invitation = writer.locator("dialog textarea").input_value()
        click(writer, "Cancel")
        click(reader, "Follow with invite")
        reader.locator("dialog textarea").fill(invitation)
        click(reader, "Check invitation")
        lost.lose(reader, "join", lambda: click(reader, "Follow channel"), "Waiting to follow")
        before = snapshot(data)
        assert before[:4] == (1, 1, 0, 0)
        reader.reload()
        unlock(reader, b)
        retry(reader)
        expect(reader.locator(".posttext")).to_have_text([first])
        assert snapshot(data) == before
        options(writer).select_option(label="Custom time")
        writer.get_by_role("combobox", name="Unit", exact=True).select_option(label="Minutes")
        writer.get_by_label("Duration", exact=True).fill("1")
        click(writer, "Save timer")
        writer.locator(".composer textarea").fill(timed)
        lost.lose(writer, "timed publish", lambda: click(writer, "Publish"), "Waiting to send")
        accepted = snapshot(data)
        assert accepted[:4] == (1, 2, 1, 0)
        refresh(reader, [first, timed])
        lock(reader)
        lock(writer)
        travel(root, [reader, writer], START + 60_000)
        deadline = time.monotonic() + 60
        while snapshot(data)[2] and time.monotonic() < deadline:
            time.sleep(0.2)
        without_body = snapshot(data)
        assert without_body[:4] == (1, 2, 0, 0) and without_body[4] == accepted[4]
        unlock(writer, a)
        expect(writer.locator(".posttext")).to_have_text([first])
        expect(writer.locator(".retry")).to_contain_text("This post expired")
        retry(writer)
        expect(writer.locator(".composer")).to_be_visible()
        assert snapshot(data) == without_body
        options(writer).select_option(label="Off")
        click(writer, "Save timer")
        publish_untimed(writer, after)
        reader.locator("input[type=password]").fill(b)
        click(reader, "Unlock")
        row = reader.locator("button.row")
        row.wait_for()
        lost.lose(reader, "cold refresh", row.click)
        expect(reader.locator(".posttext")).to_have_text([first])
        refresh(reader, [first, after])
        publish_untimed(writer, last)
        lost.lose(reader, "warm refresh", lambda: click(reader, "Refresh posts"))
        expect(reader.locator(".posttext")).to_have_text([first, after])
        refresh(reader, [first, after, last])
        expect(writer.locator(".posttext")).to_have_text([first, after, last])
        click(reader, "Channel details")
        click(reader, "Unfollow everywhere")
        lost.lose(
            reader, "leave", lambda: click(reader, "Unfollow everywhere"), "Waiting to unfollow"
        )
        before = snapshot(data)
        assert before[:4] == (0, 4, 0, 1)
        retry(reader)
        expect(reader.locator("button.row")).to_have_count(0)
        assert snapshot(data) == before
        assert len(lost.events) == 6 and not errors
        writer.context.close()
        reader.context.close()
        return {
            "publisher": writer_name,
            "reader": reader_name,
            "publisherEngine": writer_engine.version,
            "readerEngine": reader_engine.version,
            "withheldHttp200": lost.events,
            "peakSubscriptions": 1,
            "remaining": before[0],
            "signedPosts": before[1],
            "timedBodies": [accepted[2], without_body[2], before[2]],
            "spentRows": before[3],
            "stableTipsOnRetry": True,
            "readBeforePublisherAcknowledgement": True,
            "visibleBeforeLeaving": [0, 2, 3],
            "pageErrors": 0,
        }


if __name__ == "__main__":
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(
            executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium")
        )
        webkit = pw.webkit.launch()
        runs = [
            exercise(chromium, webkit, "Chromium", "WebKit"),
            exercise(webkit, chromium, "WebKit", "Chromium"),
        ]
        chromium.close()
        webkit.close()
        print(
            json.dumps(
                {
                    "runs": runs,
                    "serviceSHA256": hashlib.sha256(
                        (service / "server.mjs").read_bytes()
                    ).hexdigest(),
                    "clientSHA256": hashlib.sha256(
                        (service / "dist/app.js").read_bytes()
                    ).hexdigest(),
                    "scope": "Synthetic loopback service. Playwright blocks service workers, lets the HTTP 200 complete and simulates a connection reset before the browser receives the body. A controlled clock advances one minute while both clients are locked. No native runtime, physical network fault or Node worker process failure is reproduced.",
                },
                indent=2,
            )
        )
