#!/usr/bin/env python3
"""Debug version of serve.py - minimal to find the issue."""

import sys
import argparse
import random
import socket
from http.server import HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path

class ReuseAddrHTTPServer(HTTPServer):
    """HTTPServer with SO_REUSEADDR to allow immediate port reuse."""
    allow_reuse_address = True

    def server_bind(self):
        """Allow reusing the port immediately after shutdown."""
        self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        super().server_bind()

SCRIPT_DIR = Path(__file__).parent.absolute()
TARBALL = SCRIPT_DIR / "exsecai-portable.tar.gz"

class SimpleHandler(SimpleHTTPRequestHandler):
    """Minimal handler."""
    server_port = 8000

    def do_GET(self):
        path = self.path
        print(f"[DEBUG] GET {path}", flush=True)

        if path == "/" or path == "/index.html":
            html = f"""<html>
<head><title>ExSecAI</title></head>
<body>
<h1>ExSecAI Server</h1>
<p>Server is running on port {self.server_port}</p>
<p><a href="/exsecai-portable.tar.gz">Download Tarball</a></p>
</body>
</html>"""
            self.send_response(200)
            self.send_header("Content-type", "text/html")
            self.end_headers()
            self.wfile.write(html.encode("utf-8"))
            return

        if path == "/exsecai-portable.tar.gz":
            if not TARBALL.exists():
                self.send_response(404)
                self.end_headers()
                self.wfile.write(b"Not found")
                return

            self.send_response(200)
            self.send_header("Content-type", "application/gzip")
            self.send_header("Content-Disposition", "attachment; filename=exsecai-portable.tar.gz")
            self.end_headers()
            with open(TARBALL, "rb") as f:
                self.wfile.write(f.read())
            return

        self.send_response(404)
        self.end_headers()
        self.wfile.write(b"Not found")

    def log_message(self, format, *args):
        """Suppress logging."""
        pass

def main():
    parser = argparse.ArgumentParser()
    default_port = 52847
    parser.add_argument("--port", type=int, default=default_port)
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()

    try:
        lan_ip = socket.gethostbyname(socket.gethostname())
    except Exception:
        lan_ip = "localhost"

    SimpleHandler.server_port = args.port

    # Try to bind to the port
    try:
        server = ReuseAddrHTTPServer(("0.0.0.0", args.port), SimpleHandler)
    except (OSError, PermissionError) as e:
        print(f"[ERROR] Could not bind to port {args.port}", flush=True)
        print(f"[ERROR] Check if another process is using this port", flush=True)
        sys.exit(1)

    print(f"\n[START] Server running on port {args.port}...", flush=True)
    print(f"[INFO] Open: http://{lan_ip}:{args.port}", flush=True)
    print(f"[INFO] Tarball exists: {TARBALL.exists()}", flush=True)
    print(f"[INFO] Ready. Press Ctrl+C to stop.\n", flush=True)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[STOP] Server stopped.", flush=True)

if __name__ == "__main__":
    main()
