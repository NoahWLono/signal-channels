"""Check Electron cold starts on an isolated Linux display and temporary profile.

No user data, live accounts or channels. A loopback rejection proxy never
forwards requests. Record connection counts only. Chromium's default network
log is read from the temporary profile, checked and discarded. A renderer-only
request observer can miss activity from Chromium's browser process.
"""

import json
import os
import selectors
import shutil
import socketserver
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

source = Path(__file__).resolve().parents[1]
executable = Path(os.environ["CHANNEL_ELECTRON"]).resolve(strict=True)
xvfb = os.getenv("XVFB") or shutil.which("Xvfb")
assert xvfb and shutil.which("xwininfo")
assert (source / "build/desktop/main.js").is_file()
observations = []


class Sink(socketserver.BaseRequestHandler):
    def handle(self):
        observations.append(1)
        try:
            self.request.sendall(
                b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
        except OSError:
            pass


def launch(profile, display, port, tag):
    network_log = profile / ("events-" + tag + ".json")
    env = {
        k: v
        for k, v in os.environ.items()
        if k
        in {
            "USER",
            "LOGNAME",
            "PATH",
            "LD_LIBRARY_PATH",
            "FONTCONFIG_PATH",
            "XDG_DATA_DIRS",
            "LANG",
        }
    }
    env.update(
        HOME=str(profile),
        XDG_CONFIG_HOME=str(profile / "config"),
        XDG_DATA_HOME=str(profile / "data"),
        XDG_CACHE_HOME=str(profile / "cache"),
        XDG_RUNTIME_DIR=str(profile / "xdg"),
        DISPLAY=display,
    )
    app = subprocess.Popen(
        [
            executable,
            "--user-data-dir=" + str(profile / "user-data"),
            "--log-net-log=" + str(network_log),
            "--proxy-server=http://127.0.0.1:" + str(port),
            source / "build/desktop",
        ],
        cwd=profile,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            assert app.poll() is None, "Electron closed during startup"
            windows = subprocess.check_output(
                ["xwininfo", "-root", "-tree"], env=env, text=True, timeout=12
            )
            if any("Channels" in row and "1120x780" in row for row in windows.splitlines()):
                break
            try:
                app.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                pass
        else:
            raise TimeoutError("Channels window did not appear")
        try:
            app.wait(timeout=15)
            raise RuntimeError("Electron closed during the observation window")
        except subprocess.TimeoutExpired:
            pass
    finally:
        if app.poll() is None:
            app.terminate()
        try:
            app.wait(timeout=60)
        except subprocess.TimeoutExpired:
            app.kill()
            app.wait()
    assert app.returncode == 0 and network_log.is_file()
    events = json.loads(network_log.read_bytes())["events"]
    assert events, "Chromium produced no network event log"
    attempted = 0
    for event in events:
        url = event.get("params", {}).get("url", "")
        if url and urlsplit(url).scheme in {"http", "https", "ws", "wss"}:
            attempted += 1
    assert attempted == 0 and not observations, "Unexpected startup networking"
    return {
        "profile": tag,
        "windowShown": True,
        "secondsAfterVisible": 15,
        "logChecked": True,
        "webUrlsInNetworkEvents": attempted,
        "proxyConnections": len(observations),
    }


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run tests with Python optimization disabled.")
    rfd, wfd = os.pipe()
    server = subprocess.Popen(
        # Keep the server alive between transient xwininfo and Electron
        # connections. A reset would write a second time to the closed pipe.
        [
            xvfb,
            "-screen",
            "0",
            "1280x900x24",
            "-noreset",
            "-nolisten",
            "tcp",
            "-displayfd",
            str(wfd),
        ],
        pass_fds=(wfd,),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    os.close(wfd)
    try:
        with selectors.DefaultSelector() as poller:
            poller.register(rfd, selectors.EVENT_READ)
            assert poller.select(timeout=45), "The local display did not start"
        number = os.read(rfd, 16).strip().decode("ascii")
        assert number.isdigit()
        with (
            tempfile.TemporaryDirectory() as tmp,
            socketserver.TCPServer(("127.0.0.1", 0), Sink) as proxy,
        ):
            folder = Path(tmp)
            (folder / "xdg").mkdir(mode=0o700)
            thread = threading.Thread(target=proxy.serve_forever, daemon=True)
            thread.start()
            try:
                results = [
                    launch(folder, ":" + number, proxy.server_address[1], tag)
                    for tag in ["new", "reopened"]
                ]
            finally:
                proxy.shutdown()
                thread.join()
        assert not observations
        print(
            json.dumps(
                {
                    "platform": "Linux x64",
                    "launches": results,
                    "scope": "Standalone desktop app before providing service settings or a passphrase. Private X display, loopback rejection proxy and default Chromium NetLog. Limited startup observation. No claim about other apps, every OS service or all future network behavior.",
                },
                indent=2,
            )
        )
    finally:
        os.close(rfd)
        if server.poll() is None:
            server.terminate()
        server.wait(timeout=25)
