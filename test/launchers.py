"""Exercise both Linux x64 launchers in a clean, disposable private directory.

Run npm run bundle in a trusted checkout first. This does not run arbitrary
scripts from a ZIP. Whitelisted application and launcher bytes must match that
checkout. Pinned Linux runtime bytes must match the checked-in release lock.
No personal profile, terminal, host Node installation or desktop is needed.
"""

import hashlib
import json
import os
import platform
import shutil
import signal
import socket
import subprocess as sp
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

source = Path(__file__).resolve().parents[1]
assert __debug__ and platform.system() == "Linux" and platform.machine() == "x86_64"
archive = Path(sys.argv[1]).resolve(strict=True)
xvfb = os.getenv("XVFB") or shutil.which("Xvfb")
assert xvfb and shutil.which("xwininfo")


def extract(folder):
    expected = {}
    for name, prefix in (("start-local.sh", ""), ("start-desktop.sh", "Desktop/")):
        expected[prefix + name] = hashlib.sha256(
            (source / "scripts/launch" / name).read_bytes()
        ).hexdigest()
    for component, target in (("service", "Service/"), ("desktop", "Desktop/App/")):
        files = source / "build" / component
        assert files.is_dir()
        for path in sorted(files.rglob("*")):
            assert not path.is_symlink()
            if path.is_file():
                expected[target + path.relative_to(files).as_posix()] = hashlib.sha256(
                    path.read_bytes()
                ).hexdigest()
    for item in json.loads((source / "scripts/runtime-lock.json").read_text()):
        if "linux-x64" in item["name"]:
            expected[item["folder"] + "/" + item["name"]] = item["sha256"]
    assert {
        "Desktop/App/main.js",
        "Desktop/App/package.json",
        "Service/server.mjs",
        "Service/admin.mjs",
    }.issubset(expected)
    bundle = folder / "Private-Channels-1.0"
    with zipfile.ZipFile(archive) as z:
        for name, digest in expected.items():
            assert name and not Path(name).is_absolute() and ".." not in Path(name).parts
            path = bundle / name
            path.parent.mkdir(exist_ok=True, parents=True)
            key = bundle.name + "/" + name
            assert z.namelist().count(key) == 1
            assert 0 < z.getinfo(key).file_size < 256 * 1024 * 1024
            with z.open(key) as stream, path.open("xb") as out:
                shutil.copyfileobj(stream, out)
            with path.open("rb") as f:
                assert hashlib.file_digest(f, "sha256").hexdigest() == digest, name
            if name.endswith(".sh"):
                assert z.getinfo(key).external_attr >> 16 & 0o100
                path.chmod(0o700)
    return bundle, len(expected)


def child(parent, suffix):
    for p in sp.run(
        ["pgrep", "-P", str(parent.pid)], text=True, capture_output=True
    ).stdout.split():
        try:
            exe = Path("/proc/" + p + "/exe").resolve(strict=True)
            if exe.name == suffix and bundle in exe.parents:
                return int(p), exe
        except (FileNotFoundError, ProcessLookupError):
            pass
    return None


def stop(proc, exe):
    if proc.poll() is not None:
        return
    item = child(proc, exe)
    if item:
        os.kill(item[0], signal.SIGTERM)
        try:
            return proc.wait(timeout=90)
        except sp.TimeoutExpired:
            pass
    if proc.poll() is None:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=15)
        except sp.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


def get(path):
    req = urllib.request.Request("http://127.0.0.1:4317" + path)
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=5) as r:
        return r.status, r.headers, r.read()


def run_local(profile, e, status):
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("127.0.0.1", 4317))
    isolated = profile / "bin"
    isolated.mkdir()
    for cmd in ["awk", "bash", "dirname", "mktemp", "rm", "sha256sum", "tar", "uname", "xz"]:
        (isolated / cmd).symlink_to(Path(shutil.which(cmd)).resolve(strict=True))
    e.update(PATH=str(isolated), REQUIRE_EXISTING_LEDGER="1")
    assert not shutil.which("node", path=e["PATH"])
    with (profile / "launcher-service.log").open("w") as log:
        proc = sp.Popen(
            [str(bundle / "start-local.sh")],
            cwd=profile,
            env=e,
            stdout=log,
            stderr=sp.STDOUT,
            start_new_session=True,
        )
        try:
            end = time.monotonic() + 400
            while time.monotonic() < end:
                assert proc.poll() is None
                try:
                    if get("/healthz")[0] == 204:
                        break
                except OSError:
                    pass
                try:
                    proc.wait(timeout=0.75)
                except sp.TimeoutExpired:
                    pass
            else:
                raise TimeoutError("service never became ready")
            owner = child(proc, "node")
            assert owner and str(owner[1]).endswith("node-v24.22.3-linux-x64/bin/node")
            code, h, html = get("/")
            assert code == 200 and b"<title>Channels</title>" in html
            assert h.get("Cache-Control") == "no-store"
            for item in ["app.css", "app.js", "sw.js", "index.html"]:
                assert get("/" + item)[2] == (bundle / "Service/dist" / item).read_bytes()
            settings = json.loads(get("/config.json")[2])
            assert sorted(settings) == ["issuer", "pin", "relay"]
            assert settings["relay"] == "http://127.0.0.1:4317/ohttp"
            assert (bundle / "Local-data/gateway.json").stat().st_mode & 0o077 == 0
        finally:
            stop(proc, "node")
        assert proc.returncode == 0, proc.returncode
        assert not list(bundle.glob(".runtime-*"))
    status["service"] = {
        "runtime": "Node 24.22.3 bundled",
        "listener": "IPv4 loopback",
        "health": 204,
        "assetsChecked": 4,
        "connectionFields": 3,
        "privateFileMode": True,
        "gracefulShutdown": True,
        "temporaryRuntimeRemoved": True,
    }
    print("Service launcher passed", flush=True, file=sys.stderr)


def display(profile, e, status):
    rfd, wfd = os.pipe()
    with (profile / "launcher-x.log").open("w") as log:
        x = sp.Popen(
            [
                xvfb,
                "-screen",
                "0",
                "1280x900x24",
                "-nolisten",
                "tcp",
                "-noreset",
                "-displayfd",
                str(wfd),
            ],
            env=e,
            pass_fds=(wfd,),
            stdout=log,
            stderr=sp.STDOUT,
        )
    os.close(wfd)
    try:
        number = os.read(rfd, 20).strip().decode("ascii")
        assert number.isdigit()
        e.update(DISPLAY=":" + number)
        with (profile / "launcher-desktop.log").open("w") as log:
            proc = sp.Popen(
                [str(bundle / "Desktop/start-desktop.sh")],
                cwd=profile,
                env=e,
                stdout=log,
                stderr=sp.STDOUT,
                start_new_session=True,
            )
            try:
                end = time.monotonic() + 500
                while time.monotonic() < end:
                    assert proc.poll() is None
                    if child(proc, "electron"):
                        tree = sp.check_output(
                            ["xwininfo", "-root", "-tree"], env=e, text=True, timeout=12
                        )
                        if any("Channels" in l and "1120x780" in l for l in tree.splitlines()):
                            break
                    try:
                        proc.wait(timeout=1)
                    except sp.TimeoutExpired:
                        pass
                else:
                    raise TimeoutError("app not visible")
                try:
                    proc.wait(timeout=12)
                except sp.TimeoutExpired:
                    pass
                assert child(proc, "electron")
                assert x.poll() is None
            finally:
                stop(proc, "electron")
            assert not list((bundle / "Desktop").glob(".review-*"))
            print("Desktop return", proc.returncode, flush=True, file=sys.stderr)
            assert proc.returncode == 0
        status["desktop"] = {
            "runtime": "Electron 45.8.0 bundled",
            "visibleWindow": "1120x780",
            "privateProfile": True,
            "gracefulShutdown": True,
            "temporaryRuntimeRemoved": True,
        }
        print("Desktop launcher passed", flush=True, file=sys.stderr)
    finally:
        if x.poll() is None:
            x.terminate()
        x.wait(timeout=20)
        os.close(rfd)


if __name__ == "__main__":
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="channels-archive-", dir=source / "build") as tmp:
        folder = Path(tmp)
        bundle, checked = extract(folder)
        profile = folder / "private"
        profile.mkdir()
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
            XDG_RUNTIME_DIR=str(profile / "run"),
        )
        (profile / "run").mkdir(mode=0o700)
        result = {
            "platform": "Linux x64",
            "comparedArchiveFiles": checked,
            "scope": "Both launchers extracted from the full review ZIP with matching runtime digests and byte comparisons against a clean build. Private display and home on Linux. No physical device, Windows or macOS launch.",
        }
        run_local(profile, env.copy(), result)
        display(profile, env.copy(), result)
        print(json.dumps(result, indent=2))
