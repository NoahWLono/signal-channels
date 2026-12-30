"""Exercise two isolated Signal Desktop instances and a replacement account.

Use a disposable trusted test checkout with a local Linux release build,
upstream test modules, CHANNEL_ELECTRON, Node, Xvfb and Bubblewrap. The test
does not accept credentials. The local Signal test infrastructure creates its
own fixtures. Never pass a personal installation or live profile.
"""

import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inner():
    assert Path(__file__).resolve() == Path("/review.py") and Path.cwd() == Path("/host")
    assert [name for _, name in socket.if_nameindex()] == ["lo"]
    assert os.getuid() != 0 and not Path("/run/dbus/system_bus_socket").exists()
    assert os.environ["HOME"] == "/tmp/profile" and os.environ["DISPLAY"] == ":72"
    for path in ["/tmp/profile", "/tmp/run"]:
        Path(path).mkdir(mode=0o700)
    display = subprocess.Popen(
        ["/tools/Xvfb", ":72", "-noreset", "-nolisten", "tcp", "-screen", "0", "1440x960x24"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(120):
            if Path("/tmp/.X11-unix/X72").exists():
                break
            assert display.poll() is None
            time.sleep(0.25)
        else:
            raise RuntimeError("Private display unavailable")
        # Upstream test output can include synthetic credentials. Release only
        # the aggregate fixture result. Keep all child output inside the namespace.
        exercise = subprocess.run(
            ["/tools/node", "--import", "tsx", "/check/exercise.cjs"],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=780,
        )
        lines = exercise.stdout.splitlines()
        steps = [s for s in lines if re.fullmatch(rb"STAGE [A-Za-z ]{1,45}", s)]
        if exercise.returncode:
            where = steps[-1].decode() if steps else "startup"
            raise SystemExit("Desktop account check stopped at " + where)
        reports = [line[7:] for line in lines if line.startswith(b"RESULT ")]
        assert len(reports) == 1 and len(reports[0]) < 3500
        result = json.loads(reports[0])
        assert result["issues"] == 0 and result["mockLinkedProfiles"] == 2
        assert [name for _, name in socket.if_nameindex()] == ["lo"]
        report = {
            "platform": "linux",
            "architecture": "x64",
            "transportInterfaces": ["lo"],
            "display": "private Xvfb",
            "hostVersion": json.loads(Path("package.json").read_text())["version"],
            "mainBundleSha256": sha256(Path("bundles/main.js")),
            "preloadBundleSha256": sha256(Path("bundles/preload/main.js")),
            "serviceSha256": sha256(Path("/channels/service/server.mjs")),
            **result,
            "scope": "Signal Desktop ci.js, upstream local mock servers, synthetic profiles and a local Channels service. The main and preload bundles match the Linux archive. Only loopback was available. No live Signal accounts, external infrastructure or signed release.",
        }
        print(json.dumps(report, indent=2))
    finally:
        display.terminate()
        display.wait(timeout=15)


def outer(directory):
    from desktop_host import isolated

    root = Path(__file__).resolve().parents[1]
    host = Path(directory).resolve(strict=True)
    expected = json.loads((root / "platforms/signal/revisions.json").read_text())["Signal-Desktop"]
    assert (
        subprocess.check_output(["git", "-C", host, "rev-parse", "HEAD"], text=True).strip()
        == expected
    )
    subprocess.run(
        [
            "git",
            "-C",
            host,
            "apply",
            "--reverse",
            "--check",
            root / "review/Patches/Signal-Desktop.patch",
        ],
        check=True,
    )
    node = Path(shutil.which("node") or "").resolve(strict=True)
    electron = Path(os.environ["CHANNEL_ELECTRON"]).resolve(strict=True)
    assert node.is_file() and electron.name == "electron" and (host / "ci.js").is_file()
    assert (host / "ts/test-mock/bootstrap.node.ts").is_file()
    # Refuse to substitute an unpatched test bundle for the production build.
    package = json.loads(subprocess.check_output([node, root / "scripts/host_desktop.mjs", host]))
    assert package["matchingMainBundle"] and package["matchingPreloadBundle"]
    assert package["matchingAssets"] == 7
    service = root / "build/service"
    assert (service / "server.mjs").is_file()
    isolated(
        Path(__file__),
        [
            (host, "/host"),
            (electron.parent, "/runtime"),
            (node, "/tools/node"),
            (service, "/channels/service"),
            (root / "test/desktop-account.cjs", "/check/exercise.cjs"),
        ],
        extra_env={
            "PATH": "/tools:/usr/bin:/bin",
            "DISPLAY": ":72",
            "XDG_RUNTIME_DIR": "/tmp/run",
            "ELECTRON_OVERRIDE_DIST_PATH": "/runtime",
            "LIBSIGNAL_TESTING": "1",
            "MOCK_TEST": "true",
        },
        cwd="/host",
        timeout=860,
    )


if __name__ == "__main__":
    os.umask(0o077)
    if not __debug__ or len(sys.argv) != 2:
        raise SystemExit("Use python3 test/desktop_account.py /path/to/patched/Signal-Desktop")
    if sys.argv[1] == "--inside":
        inner()
    else:
        outer(sys.argv[1])
