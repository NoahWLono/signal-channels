"""Serve an explicit set of in-memory application files on local TLS 1.3."""

import http.server
import ssl
import threading
from contextlib import contextmanager

MIME = {
    "html": "text/html; charset=utf-8",
    "css": "text/css",
    "js": "application/javascript",
    "webmanifest": "application/manifest+json",
    "png": "image/png",
    "svg": "image/svg+xml",
}


@contextmanager
def local_assets(root, files, prefix="/"):
    assert prefix in {"/", "/channels/"}
    assert "index.html" in files and all(
        name and "/" not in name and ".." not in name for name in files
    )
    assert all(
        name.rsplit(".", 1)[-1] in MIME and isinstance(body, bytes) for name, body in files.items()
    )

    class Assets(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if not self.path.startswith(prefix):
                self.send_error(404)
                return
            path = self.path[len(prefix) :] or "index.html"
            if path not in files:
                self.send_error(404)
                return
            content = files[path]
            self.send_response(200)
            self.send_header("Content-Type", MIME[path.rsplit(".", 1)[1]])
            self.send_header("Content-Length", str(len(content)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", "frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(content)

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Assets) as server:
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.minimum_version = ssl.TLSVersion.TLSv1_3
        tls.load_cert_chain(root / "website.pem", root / "website.key")
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"https://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()
