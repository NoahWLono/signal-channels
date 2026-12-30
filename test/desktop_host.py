"""Launch a trusted Linux host build on a disposable display without network access.

Requires Linux x64, bubblewrap with user namespaces, Xvfb, xwininfo, libXtst and
Python 3.11+. The whole application, including its state, display and
unregistered profile, stays in an isolated filesystem. Do not supply keys,
account data or paths to a user installation.
"""

import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def quit_from_menu(view):
    # Dedicated display inside this network and mount namespace only.
    import ctypes as c

    assert os.environ.get("DISPLAY") == ":71" and Path(__file__).resolve() == Path("/review.py")
    match = re.search(r'^\s*(0x[\da-f]+) "Signal": \("signal" "signal"\)', view, re.M)
    assert match, "Signal setup window absent"
    lib = c.CDLL("libX11.so.6")
    test = c.CDLL("libXtst.so.6")
    ptr = c.c_void_p
    lib.XOpenDisplay.argtypes = [c.c_char_p]
    lib.XOpenDisplay.restype = ptr
    lib.XSetInputFocus.argtypes = [ptr, c.c_ulong, c.c_int, c.c_ulong]
    lib.XKeysymToKeycode.argtypes = [ptr, c.c_ulong]
    lib.XKeysymToKeycode.restype = c.c_ubyte
    lib.XCloseDisplay.argtypes = [ptr]
    lib.XSync.argtypes = [ptr, c.c_int]
    test.XTestFakeKeyEvent.argtypes = [ptr, c.c_uint, c.c_int, c.c_ulong]
    context = lib.XOpenDisplay(b":71")
    assert context
    try:
        assert lib.XSetInputFocus(context, int(match[1], 16), 2, 0)
        lib.XSync(context, 0)
        time.sleep(0.5)
        ctrl = lib.XKeysymToKeycode(context, 0xFFE3)
        key = lib.XKeysymToKeycode(context, ord("q"))
        assert ctrl and key
        for keycode, down in [(ctrl, 1), (key, 1), (key, 0), (ctrl, 0)]:
            assert test.XTestFakeKeyEvent(context, keycode, down, 50)
        lib.XSync(context, 0)
    finally:
        lib.XCloseDisplay(context)


def inner():
    assert Path(__file__).resolve() == Path("/review.py")
    assert os.environ["HOME"] == "/tmp/profile"
    assert [name for _, name in socket.if_nameindex()] == ["lo"]
    assert os.getuid() != 0 and not Path("/run/dbus/system_bus_socket").exists()
    os.umask(0o077)
    home = Path.home()
    home.mkdir()
    (home / "run").mkdir()
    os.environ.update(DISPLAY=":71", XDG_RUNTIME_DIR="/tmp/profile/run")
    os.chdir(home)
    log = tempfile.TemporaryFile()
    display = subprocess.Popen(
        ["/tools/Xvfb", ":71", "-noreset", "-nolisten", "tcp", "-screen", "0", "1280x900x24"],
        stdout=log,
        stderr=log,
    )
    app = None
    try:
        for _ in range(120):
            if Path("/tmp/.X11-unix/X71").exists():
                break
            assert display.poll() is None
            time.sleep(0.25)
        else:
            raise RuntimeError("X display failed to open")
        with Path("/app/resources/app.asar").open("rb") as archive:
            checksum = hashlib.file_digest(archive, "sha256").hexdigest()
        current = None
        for profile in ("fresh", "reopened"):
            if profile == "fresh":
                assert not any(home.rglob("db.sqlite"))
            else:
                assert current and current.is_file() and current.stat().st_size > 0
            app = subprocess.Popen(
                ["/app/signal-desktop", "--ozone-platform=x11"],
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=log,
            )
            t = time.monotonic()
            shown = 0
            view = ""
            while time.monotonic() - t < 220:
                if app.poll() is not None:
                    break
                view = subprocess.check_output(
                    ["xwininfo", "-root", "-tree"], text=True, stderr=subprocess.DEVNULL
                )
                if any(
                    "Signal" in line
                    and re.search(r"\b(?:[6-9]\d{2}|1\d{3})x(?:[5-9]\d{2}|1\d{3})[+-]", line)
                    for line in view.splitlines()
                ):
                    if not shown:
                        shown = time.monotonic()
                    if time.monotonic() - shown >= 20:
                        break
                else:
                    shown = 0
                time.sleep(1)
            assert shown and time.monotonic() - shown >= 20, "Host did not show a sustained window"
            assert app.poll() is None, "Host exited during startup"
            assert [name for _, name in socket.if_nameindex()] == ["lo"]
            found = [f for f in home.rglob("db.sqlite") if f.is_file() and f.stat().st_size]
            assert len(found) == 1 and (current is None or current == found[0]), (
                "Profile missing or changed"
            )
            current = found[0]
            quit_from_menu(view)
            code = app.wait(timeout=90)
            assert code == 0, code
        log.seek(0)
        raw = log.read()
        for msg in [
            b"Cannot find module",
            b"ERR_DLOPEN_FAILED",
            b"Uncaught Exception",
            b"uncaughtException:",
        ]:
            assert msg not in raw, "Runtime module or launch error"
        print(
            json.dumps(
                {
                    "platform": "linux",
                    "architecture": "x64",
                    "profiles": ["fresh", "reopened"],
                    "asarSha256": checksum,
                    "transportInterfaces": ["lo"],
                    "display": "private Xvfb",
                    "secondsWithWindow": 20,
                    "localDatabaseCreated": True,
                    "noMissingModuleErrorInOutput": True,
                    "gracefulShutdown": True,
                    "quit": "Ctrl+Q",
                    "scope": "Two unregistered launches of an unpacked Linux x64 host with network and filesystem isolation. No outside network, account, linking, Channels menu activation or message delivery. All working data discarded.",
                },
                indent=2,
            )
        )
    finally:
        if app and app.poll() is None:
            app.terminate()
            try:
                app.wait(timeout=20)
            except subprocess.TimeoutExpired:
                app.kill()
                app.wait()
        display.terminate()
        display.wait(timeout=20)
        log.close()


def outer(directory):
    exe = (Path(directory) / "release/linux-unpacked").resolve(strict=True)
    assert (exe / "resources/app.asar").is_file() and (exe / "signal-desktop").is_file()
    assert shutil.which("xwininfo")
    isolated(Path(__file__), [(exe, "/app")])


def isolated(script, mounts, *, extra_env=None, cwd="/tmp", timeout=760):
    """Run a second copy inside an ephemeral Linux filesystem and network."""
    xvfb = os.environ.get("XVFB") or shutil.which("Xvfb")
    assert xvfb and Path(xvfb).is_absolute() and shutil.which("bwrap")
    assert sys.platform == "linux" and os.uname().machine == "x86_64"
    args = [
        "bwrap",
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--clearenv",
        "--ro-bind",
        "/usr",
        "/usr",
        "--symlink",
        "usr/bin",
        "/bin",
        "--symlink",
        "usr/lib",
        "/lib",
        "--symlink",
        "usr/lib64",
        "/lib64",
        "--symlink",
        "usr/sbin",
        "/sbin",
        "--tmpfs",
        "/run",
        "--tmpfs",
        "/etc",
        "--tmpfs",
        "/tmp",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--ro-bind",
        str(script.resolve(strict=True)),
        "/review.py",
        "--ro-bind",
        xvfb,
        "/tools/Xvfb",
    ]
    for original, destination in mounts:
        args.extend(["--ro-bind", str(original.resolve(strict=True)), destination])
    for path in [
        "/etc/alternatives",
        "/etc/fonts",
        "/etc/ld.so.cache",
        "/etc/localtime",
        "/etc/os-release",
    ]:
        if Path(path).exists():
            args.extend(["--ro-bind", path, path])
    env = {
        "USER": "test",
        "LOGNAME": "test",
        "HOME": "/tmp/profile",
        "LANG": "C.UTF-8",
        "PATH": "/usr/bin:/bin",
        "XDG_DATA_DIRS": "/usr/share",
    }
    for k, v in (env | (extra_env or {})).items():
        args.extend(["--setenv", k, v])
    with tempfile.TemporaryDirectory() as path:
        d = Path(path)
        (d / "passwd").write_text(
            "test:x:" + str(os.getuid()) + ":" + str(os.getgid()) + ":Test:/tmp/profile:/bin/sh\n"
        )
        (d / "group").write_text("test:x:" + str(os.getgid()) + ":test\n")
        (d / "hosts").write_text("127.0.0.1 localhost\n::1 localhost\n")
        (d / "nsswitch.conf").write_text("passwd: files\ngroup: files\nhosts: files\n")
        for f in d.iterdir():
            args.extend(["--ro-bind", str(f), "/etc/" + f.name])
        subprocess.run(
            [*args, "--chdir", cwd, "--", "/usr/bin/python3", "-I", "/review.py", "--inside"],
            check=True,
            timeout=timeout,
        )


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Enable assertions")
    if len(sys.argv) != 2:
        raise SystemExit("Expected a prepared Signal Desktop worktree")
    if sys.argv[1] == "--inside":
        inner()
    else:
        outer(sys.argv[1])
