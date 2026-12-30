"""Exercise a local Chromium build with inert, fixed byte patterns.

No application code, OHTTP library, channel data or real endpoint. Uses a
temporary certificate authority and two loopback sites in different origins.
Certificate checking stays enabled. Only aggregate browser results are saved.
"""

import http.client
import json
import os
import ssl
import subprocess
import tempfile
import time
from pathlib import Path

from fixture_assets import local_assets
from playwright.sync_api import sync_playwright

test_js = Path(__file__).with_name("fetch-body.js").read_text().strip().removesuffix(";")


def exercise(browser, origin, endpoint, mode, samples):
    context = browser.new_context(
        viewport={"width": 390, "height": 844},
        is_mobile=True,
        has_touch=True,
        service_workers="block",
    )
    page = context.new_page()
    page.goto(origin)
    assert page.evaluate("isSecureContext")
    observer = context.new_cdp_session(page)
    rows = {}

    def start(ev):
        req = ev["request"]
        if req["method"] == "POST":
            assert req["url"] == endpoint and ev["requestId"] not in rows
            rows[ev["requestId"]] = {"len": 0, "status": 0, "end": None}

    def headers(ev):
        if ev["requestId"] in rows:
            rows[ev["requestId"]].update(
                status=ev["response"]["status"], protocol=ev["response"]["protocol"]
            )

    def chunk(ev):
        if ev["requestId"] in rows:
            rows[ev["requestId"]]["len"] += ev["dataLength"]

    def end(ev):
        if ev["requestId"] in rows:
            row = rows[ev["requestId"]]
            assert row["end"] is None
            if "errorText" in ev:
                assert ev["errorText"] == "net::ERR_ABORTED" and ev["canceled"]
                row["end"] = "canceled"
            else:
                row["end"] = "finished"

    for event, method in [
        ("requestWillBeSent", start),
        ("responseReceived", headers),
        ("dataReceived", chunk),
        ("loadingFinished", end),
        ("loadingFailed", end),
    ]:
        observer.on("Network." + event, method)
    observer.send("Network.enable")
    done = page.evaluate(test_js, [endpoint, mode, samples])
    limit = time.monotonic() + 10
    while (
        len(rows) < samples or any(r["end"] is None for r in rows.values())
    ) and time.monotonic() < limit:
        page.wait_for_timeout(100)
    assert done == len(rows) == samples
    assert all(r["status"] == 200 and r["len"] == 1110 and r["end"] for r in rows.values())
    canceled = sum(r["end"] == "canceled" for r in rows.values())
    protocols = sorted({r["protocol"] for r in rows.values()})
    context.close()
    return dict(
        mode=mode,
        http=protocols,
        verifiedAtEnd=done,
        canceledAfterFullBody=canceled,
        finishedEvents=done - canceled,
    )


def run():
    if not __debug__:
        raise RuntimeError("Use Python with assertions enabled")
    assert Path("test/local-pki.ts").is_file()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="browser-control-") as folder:
        root = Path(folder).resolve()
        port = subprocess.check_output(
            [
                "node",
                "--input-type=module",
                "-e",
                'import {pki,port} from "./test/local-pki.ts";pki(process.argv[1]).leaf("website",true);console.log(await port())',
                str(root),
            ],
            text=True,
        ).strip()
        assert port.isnumeric()
        endpoint = "https://127.0.0.1:" + port
        site = root / "Caddyfile"
        site.write_text(
            """{
    auto_https off
    admin off
}
__ORIGIN__ {
    bind 127.0.0.1
    tls website.pem website.key {
        protocols tls1.3
    }
    header {
        Access-Control-Allow-Origin *
        Access-Control-Allow-Headers Content-Type
        Access-Control-Allow-Methods "POST, OPTIONS"
        Access-Control-Max-Age 600
        Cache-Control no-store
        Content-Type application/octet-stream
    }
    @preflight method OPTIONS
    handle @preflight {
        respond 204
    }
    respond __BODY__ 200
}
""".replace("__ORIGIN__", endpoint).replace("__BODY__", "A" * 1110)
        )
        home = root / "profile"
        certs = home / ".pki/nssdb"
        certs.mkdir(parents=True)
        data = home / ".local/share"
        data.mkdir(parents=True)
        (data / "pki").symlink_to(home / ".pki", target_is_directory=True)
        db = "sql:" + str(certs)
        subprocess.run(["certutil", "-N", "-d", db, "--empty-password"], check=True)
        subprocess.run(
            [
                "certutil",
                "-A",
                "-d",
                db,
                "-n",
                "Disposable test CA",
                "-t",
                "C,,",
                "-i",
                root / "ca.pem",
            ],
            check=True,
        )
        service = subprocess.Popen(
            [os.environ.get("CADDY", "caddy"), "run", "--config", str(site)],
            cwd=root,
            env={"PATH": os.environ["PATH"], "HOME": str(root), "GOMAXPROCS": "2"},
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            # Check TLS and the fixed response using the ephemeral CA before
            # opening Chromium. This request is outside the browser counts.
            tls = ssl.create_default_context(cafile=str(root / "ca.pem"))
            tls.minimum_version = ssl.TLSVersion.TLSv1_3
            for _ in range(200):
                assert service.poll() is None
                probe = http.client.HTTPSConnection("127.0.0.1", int(port), context=tls, timeout=5)
                try:
                    probe.request("GET", "/sample")
                    response = probe.getresponse()
                    assert response.status == 200 and response.read() == b"A" * 1110
                    break
                except ConnectionRefusedError:
                    time.sleep(0.05)
                finally:
                    probe.close()
            else:
                raise TimeoutError("Local TLS fixture failed to start")
            with (
                sync_playwright() as engine,
                local_assets(
                    root, {"index.html": b"<!doctype html><title>Local fetch check</title>"}
                ) as origin,
            ):
                browser = engine.chromium.launch(
                    executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"),
                    env={
                        **os.environ,
                        "HOME": str(home),
                        "XDG_CONFIG_HOME": str(home / ".config"),
                        "XDG_DATA_HOME": str(data),
                    },
                )
                try:
                    assert service.poll() is None
                    result = dict(
                        browser=browser.version,
                        scope="Local HTTPS, separate origins, disposable certificate authority and fixed synthetic bytes. Every response must match its full expected contents with an active signal and end of stream. No Channels assets, protocol, service or account.",
                        requestBytes=1188,
                        replyBytes=1110,
                        tests=[
                            exercise(browser, origin, endpoint + "/sample", mode, 80)
                            for mode in ["bytes", "reader", "release"]
                        ],
                    )
                    print(json.dumps(result, indent=2))
                finally:
                    browser.close()
        finally:
            service.terminate()
            try:
                service.wait(timeout=15)
            except subprocess.TimeoutExpired:
                service.kill()
                service.wait()


if __name__ == "__main__":
    run()
