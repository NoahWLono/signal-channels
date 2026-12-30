"""Load the iOS document as HTML in a Linux WebKit view across two processes.

Requires WebKitGTK 6.0, GTK 4, the PyGObject bindings, Node 24 and a display.
The default test never publishes. The optional TLS run from test/https.ts
publishes only to a disposable loopback fixture with its own certificate.
"""

import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import closing
from pathlib import Path
from secrets import token_urlsafe

BASE = "https://channels.local.invalid/"


def exercise(first):
    import gi

    gi.require_version("Gtk", "4.0")
    gi.require_version("WebKit", "6.0")
    from gi.repository import Gio, GLib, Gtk, WebKit

    Gtk.init()
    setup = json.load(sys.stdin)
    window = Gtk.Window()
    window.set_default_size(390, 844)
    view = WebKit.WebView()
    fixture = setup.get("https")
    if fixture:
        # Limit trust to this process, one loopback host and the exact
        # generated ingress leaf. Keep ordinary certificate checks enabled.
        verify_root(fixture)
        session = view.get_network_session()
        assert session.get_tls_errors_policy() == WebKit.TLSErrorsPolicy.FAIL
        cert = Gio.TlsCertificate.new_from_file(str(Path(fixture) / "relay-edge.pem"))
        session.allow_tls_certificate_for_host(cert, "127.0.0.1")
    window.set_child(view)
    window.present()
    context = GLib.MainContext.default()

    def until(ready, label, seconds=65):
        limit = time.monotonic() + seconds
        while time.monotonic() < limit:
            while context.pending():
                context.iteration(False)
            if ready():
                return
            time.sleep(0.03)
        raise RuntimeError("Timeout waiting for " + label)

    def evaluate(js):
        values = []

        def result(source, task, *_args):
            try:
                values.append(source.evaluate_javascript_finish(task).to_string())
            except GLib.Error:
                values.append(None)

        view.evaluate_javascript(js, -1, None, None, None, result, None)
        until(lambda: len(values), "WebKit response", 15)
        assert values[0] is not None
        return values[0]

    loaded = []
    requested = []
    failures = []

    def resource_started(_view, resource, request):
        if request.get_uri().startswith(("http:", "https:")):
            requested.append(request.get_uri())
            resource.connect("failed", lambda _, e: failures.append((e.domain, e.code)))

    view.connect("resource-load-started", resource_started)
    view.connect("load-changed", lambda _, event: loaded.append(event))
    view.load_html(Path("build/ios/PrivateChannelsClient.html").read_text(), BASE)
    until(lambda: WebKit.LoadEvent.FINISHED in loaded, "local HTML")
    assert (
        evaluate("window.isSecureContext && !!crypto.subtle && !!indexedDB && !!WebAssembly")
        == "true"
    )
    assert evaluate("self.origin") == BASE.rstrip("/")
    until(lambda: evaluate("!!document.querySelector('.entry')") == "true", "app initialization")
    assert evaluate("document.querySelector('h1').textContent") == (
        "Set up Channels" if first else "Welcome back"
    )
    if fixture:
        config = json.loads((Path(fixture) / "device.json").read_text())
        relay = config["connection"]["relay"]
        assert re.fullmatch(r"https://127\.0\.0\.1:[0-9]{1,5}/ohttp", relay)
        values = dict(config, phrase=setup["passphrase"], reopen=not first)
        body = Path("test/apple/relay-flow.js").read_text()
        assert (
            evaluate(
                "(() => {\n"
                + body
                + "\nexerciseRelay("
                + json.dumps(json.dumps(values))
                + ").then(v=>window.fixtureResult=v,()=>window.fixtureResult='failed'); return true; })()"
            )
            == "true"
        )
        until(
            lambda: evaluate("typeof window.fixtureResult==='string'") == "true", "relay flow", 180
        )
        status = evaluate("window.fixtureResult")
        assert status == "pass", (status, requested.count(relay), failures)
        assert not failures, failures
        assert all(r in [BASE, relay] for r in requested) and relay in requested
    else:
        offline_entry(setup, evaluate, until)
        assert all(r == BASE for r in requested)
    window.destroy()
    print(
        json.dumps(
            {
                "webkit": ".".join(
                    str(f())
                    for f in (
                        WebKit.get_major_version,
                        WebKit.get_minor_version,
                        WebKit.get_micro_version,
                    )
                ),
                "phase": "create" if first else "reopen",
                "secureOrigin": True,
                "vaultUnlocked": True,
                **({"relayResourceStarts": requested.count(relay)} if fixture else {}),
            }
        )
    )


def offline_entry(setup, evaluate, until):
    data = json.dumps(setup)
    assert (
        evaluate(
            """(() => {
      const {config,passphrase} = """
            + data
            + """;
      for (const e of document.querySelectorAll('form input,form textarea')) {
        e.value = e.tagName === 'TEXTAREA' ? JSON.stringify(config) : passphrase;
        e.dispatchEvent(new Event('input',{bubbles:true}));
      }
      return true;
    })()"""
        )
        == "true"
    )
    # Submit in a separate event after the framework commits the inputs.
    assert evaluate("document.querySelector('form').checkValidity()") == "true"
    evaluate("document.querySelector('form').requestSubmit(); true")

    def opened():
        result = evaluate(
            "document.querySelector('[role=alert]')?.textContent || !!document.querySelector('section.empty')"
        )
        if result not in ("true", "false"):
            raise RuntimeError("Vault entry failed. " + result[:95])
        return result == "true"

    until(opened, "vault entry")


def verify_root(folder):
    path = Path(folder).resolve()
    assert path.parent == Path("build").resolve() and path.name.startswith("https-")


def published(fixture):
    # No other author is active during either GTK phase. Inspect the last
    # channel on a read-only connection. Report no IDs, headers or payloads.
    file = (Path(fixture) / "ledger/db.sqlite").resolve()
    with closing(sqlite3.connect(file.as_uri() + "?mode=ro", uri=True)) as db:
        return db.execute("""
            SELECT p.n,p.envelope,a.untilTime
              FROM post p LEFT JOIN attachment a ON a.channel=p.channel AND a.n=p.n
             WHERE p.channel=(SELECT max(id) FROM channel)
             ORDER BY p.n
        """).fetchall()


def main(fixture=None):
    # Only the public pin, issuer and reserved relay URL leave this fixture process.
    script = """
      import {readFileSync} from 'node:fs';
      import init from './engine/pkg/sender.js';
      import {gateway, makeKeys} from './src/http.ts';
      await init({module_or_path:readFileSync('engine/pkg/sender_bg.wasm')});
      const {pin,issuer}=await gateway(await makeKeys(),async()=>{throw Error()});
      console.log(JSON.stringify({issuer,pin,relay:'https://relay.invalid/ohttp'}));
    """
    if fixture:
        verify_root(fixture)
        inputs = json.dumps({"https": fixture, "passphrase": token_urlsafe(28)})
    else:
        config = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script]))
        inputs = json.dumps({"config": config, "passphrase": token_urlsafe(28)})
    results = []
    with tempfile.TemporaryDirectory(dir="build") as folder:
        home = str(Path(folder).resolve())
        env = {
            **os.environ,
            "HOME": home,
            "XDG_DATA_HOME": home + "/data",
            "XDG_CACHE_HOME": home + "/cache",
            "XDG_CONFIG_HOME": home + "/config",
        }
        for phase in ["create", "reopen"]:
            if fixture and phase == "reopen":
                # The first process has already exited and can no longer sweep.
                before = published(fixture)
                assert [n for n, _, _ in before] == [0, 1]
                now = int(time.time() * 1000)
                assert 0 < before[1][2] - now <= 60_000
                assert 259_000_000 < before[0][2] - now <= 259_200_000
                stopped = time.monotonic()
                time.sleep(63)
                # The ledger normally checks for expired bodies every ten seconds.
                while time.monotonic() - stopped < 90 and published(fixture)[1][2] is not None:
                    time.sleep(0.5)
                gap = round(time.monotonic() - stopped, 2)
                after = published(fixture)
                assert after == [before[0], (1, before[1][1], None)]
            run = subprocess.run(
                [sys.executable, __file__, phase],
                env=env,
                input=inputs,
                stdout=subprocess.PIPE,
                text=True,
                timeout=240,
                check=True,
            )
            results.append(json.loads(run.stdout))
    if fixture:
        final = published(fixture)
        assert len(final) == 3 and final[:2] == after and final[2][0] == 2
        assert 259_000_000 < final[2][2] - int(time.time() * 1000) <= 259_200_000
        report = {
            "scope": "Linux WebKitGTK load_html and two processes using one temporary profile. Direct HTTPS to an ephemeral loopback ingress with trust limited to the test leaf. No Apple SDK, WKWebView or phone.",
            "runs": results,
            "sharedSimulatorScript": True,
            "relayFlowSha256": hashlib.sha256(
                Path("test/apple/relay-flow.js").read_bytes()
            ).hexdigest(),
            "syntheticReadOnlyFollow": True,
            "timersSeconds": [259200, 60],
            "secondsBetweenProcesses": gap,
            "encryptedBodyRows": [2, 1, 2],
            "originalHeadersUnchanged": True,
            "expiredTextObservedOnReopen": False,
            "publishedAfterExpiry": True,
            "relocked": True,
        }
        (Path(fixture) / "gtk-result.json").write_text(json.dumps(report))
        return
    print(
        json.dumps(
            {
                "scope": "Linux WebKitGTK load_html with a reserved HTTPS base and no relay. Two fresh renderer processes sharing one disposable browser profile. No Apple SDK or WKWebView device validation.",
                "runs": results,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Python assertions must be enabled")
    if len(sys.argv) == 1:
        main()
    elif len(sys.argv) == 3 and sys.argv[1] == "--https":
        main(sys.argv[2])
    else:
        assert sys.argv[1] in ["create", "reopen"]
        exercise(sys.argv[1] == "create")
