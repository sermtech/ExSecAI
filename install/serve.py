#!/usr/bin/env python3
"""
ExSecAI LAN Server
One-file server with beautiful landing page for downloading ExSecAI on LAN.
Serves exsecai-portable.tar.gz and provides install instructions.

Usage:
  python3 serve.py              # Serves on fixed port 52847
  python3 serve.py --port 9000  # Custom port
"""

import os
import sys
import argparse
import random
import socket
from http.server import HTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse
from pathlib import Path

SCRIPT_DIR = Path(__file__).parent.absolute()
TARBALL = SCRIPT_DIR / "exsecai-portable.tar.gz"

# Get tarball size
try:
    tarball_size = TARBALL.stat().st_size / (1024 * 1024)  # MB
    tarball_exists = True
except FileNotFoundError:
    tarball_size = 0
    tarball_exists = False

def get_html(port):
    """Generate HTML with port embedded."""
    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>ExSecAI - AI Executive Secretary</title>
    <style>
        * {{ margin: 0; padding: 0; box-sizing: border-box; }}

        html {{
            --bg-dark: #0f172a;
            --bg-light: #f8fafc;
            --text-dark: #1e293b;
            --text-light: #f1f5f9;
            --accent: #3b82f6;
            --accent-hover: #2563eb;
            --card-dark: #1e293b;
            --card-light: #ffffff;
            --border-dark: #334155;
            --border-light: #e2e8f0;
        }}

        html.light-mode {{
            --bg: var(--bg-light);
            --text: var(--text-dark);
            --card: var(--card-light);
            --border: var(--border-light);
        }}

        html.dark-mode {{
            --bg: var(--bg-dark);
            --text: var(--text-light);
            --card: var(--card-dark);
            --border: var(--border-dark);
        }}

        body {{
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
            background: var(--bg);
            color: var(--text);
            transition: background-color 0.3s, color 0.3s;
            min-height: 100vh;
            display: flex;
            flex-direction: column;
        }}

        header {{
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 2rem;
            border-bottom: 1px solid var(--border);
        }}

        .logo {{
            font-size: 1.5rem;
            font-weight: 700;
            letter-spacing: -0.02em;
            background: linear-gradient(135deg, #3b82f6, #8b5cf6);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-clip: text;
        }}

        .theme-toggle {{
            background: var(--card);
            border: 1px solid var(--border);
            border-radius: 8px;
            padding: 0.5rem;
            cursor: pointer;
            font-size: 1.2rem;
            display: flex;
            gap: 0.5rem;
        }}

        .theme-toggle button {{
            background: none;
            border: none;
            cursor: pointer;
            padding: 0.25rem 0.5rem;
            border-radius: 4px;
            color: var(--text);
            transition: background-color 0.2s;
        }}

        .theme-toggle button.active {{
            background: var(--accent);
            color: white;
        }}

        .container {{
            flex: 1;
            padding: 2rem;
            max-width: 800px;
            margin: 0 auto;
            width: 100%;
        }}

        .card {{
            background: var(--card);
            border: 1px solid var(--border);
            border-radius: 12px;
            padding: 2rem;
            margin-bottom: 2rem;
            box-shadow: 0 1px 3px rgba(0,0,0,0.1);
        }}

        h1 {{
            font-size: 2rem;
            margin-bottom: 0.5rem;
            font-weight: 700;
            letter-spacing: -0.02em;
        }}

        .subtitle {{
            color: var(--text);
            opacity: 0.7;
            margin-bottom: 1.5rem;
            font-size: 1.1rem;
        }}

        .download-section {{
            text-align: center;
            margin: 2rem 0;
        }}

        .download-button {{
            display: inline-block;
            background: linear-gradient(135deg, var(--accent), #8b5cf6);
            color: white;
            padding: 1rem 2rem;
            border-radius: 8px;
            text-decoration: none;
            font-weight: 600;
            font-size: 1.1rem;
            transition: transform 0.2s, box-shadow 0.2s;
            border: none;
            cursor: pointer;
            box-shadow: 0 4px 12px rgba(59, 130, 246, 0.4);
        }}

        .download-button:hover {{
            transform: translateY(-2px);
            box-shadow: 0 6px 16px rgba(59, 130, 246, 0.6);
        }}

        .download-button:active {{
            transform: translateY(0);
        }}

        .file-info {{
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 1rem;
            margin: 1.5rem 0;
            padding: 1rem;
            background: rgba(59, 130, 246, 0.05);
            border-radius: 8px;
            border: 1px solid var(--border);
        }}

        .info-item {{
            text-align: center;
        }}

        .info-label {{
            opacity: 0.7;
            font-size: 0.9rem;
            margin-bottom: 0.25rem;
        }}

        .info-value {{
            font-weight: 600;
            font-size: 1.2rem;
        }}

        .instructions {{
            background: rgba(59, 130, 246, 0.05);
            border-left: 3px solid var(--accent);
            padding: 1.5rem;
            border-radius: 8px;
            margin: 2rem 0;
        }}

        .instructions h3 {{
            margin-bottom: 1rem;
            color: var(--accent);
        }}

        .instructions ol {{
            margin-left: 1.5rem;
            line-height: 1.8;
        }}

        .instructions li {{
            margin-bottom: 0.75rem;
        }}

        .code-block {{
            background: var(--bg);
            border: 1px solid var(--border);
            border-radius: 6px;
            padding: 1rem;
            margin: 0.5rem 0;
            font-family: 'Monaco', 'Courier New', monospace;
            font-size: 0.9rem;
            overflow-x: auto;
            color: var(--accent);
        }}

        .status {{
            display: flex;
            align-items: center;
            gap: 0.75rem;
            padding: 1rem;
            border-radius: 8px;
            margin-bottom: 1rem;
            font-weight: 500;
        }}

        .status.ready {{
            background: rgba(34, 197, 94, 0.1);
            border: 1px solid rgba(34, 197, 94, 0.3);
            color: #22c55e;
        }}

        .status.error {{
            background: rgba(239, 68, 68, 0.1);
            border: 1px solid rgba(239, 68, 68, 0.3);
            color: #ef4444;
        }}

        .status-dot {{
            width: 8px;
            height: 8px;
            border-radius: 50%;
            animation: pulse 2s infinite;
        }}

        .status.ready .status-dot {{
            background: #22c55e;
        }}

        .status.error .status-dot {{
            background: #ef4444;
        }}

        @keyframes pulse {{
            0%, 100% {{ opacity: 1; }}
            50% {{ opacity: 0.5; }}
        }}

        footer {{
            text-align: center;
            padding: 1.5rem;
            border-top: 1px solid var(--border);
            opacity: 0.7;
            font-size: 0.9rem;
        }}

        .feature-grid {{
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 1rem;
            margin: 1.5rem 0;
        }}

        .feature {{
            padding: 1rem;
            background: rgba(59, 130, 246, 0.05);
            border-radius: 8px;
            border: 1px solid var(--border);
        }}

        .feature strong {{
            color: var(--accent);
        }}

        @media (max-width: 600px) {{
            .container {{ padding: 1rem; }}
            .card {{ padding: 1.5rem; }}
            h1 {{ font-size: 1.5rem; }}
            .file-info {{ grid-template-columns: 1fr; }}
            .feature-grid {{ grid-template-columns: 1fr; }}
        }}
    </style>
</head>
<body class="dark-mode">
    <header>
        <div class="logo">ExSecAI</div>
        <div class="theme-toggle">
            <button class="active" onclick="setTheme('dark')">🌙</button>
            <button onclick="setTheme('light')">☀️</button>
        </div>
    </header>

    <div class="container">
        <div class="card">
            <h1>AI Executive Secretary</h1>
            <p class="subtitle">Agent orchestration platform for autonomous task execution</p>

            {"<div class='status ready'><div class='status-dot'></div>Ready for download</div>" if tarball_exists else "<div class='status error'><div class='status-dot'></div>Tarball not found</div>"}

            <div class="download-section">
                {"<a href='/exsecai-portable.tar.gz' class='download-button'>Download ExSecAI</a>" if tarball_exists else "<button class='download-button' disabled style='opacity:0.5;cursor:not-allowed'>Tarball not available</button>"}

                <div class="file-info">
                    <div class="info-item">
                        <div class="info-label">File Size</div>
                        <div class="info-value">{tarball_size:.1f} MB</div>
                    </div>
                    <div class="info-item">
                        <div class="info-label">Format</div>
                        <div class="info-value">tar.gz</div>
                    </div>
                </div>
            </div>

            <div class="feature-grid">
                <div class="feature">
                    <strong>Agent SDK</strong>
                    <p>Pi Coding Agent orchestration</p>
                </div>
                <div class="feature">
                    <strong>Web Dashboard</strong>
                    <p>React + TailwindCSS UI</p>
                </div>
                <div class="feature">
                    <strong>Multi-Agent</strong>
                    <p>Hierarchical task execution</p>
                </div>
                <div class="feature">
                    <strong>Persistent Memory</strong>
                    <p>LanceDB vector store</p>
                </div>
            </div>
        </div>

        <div class="card instructions">
            <h3>Installation (macOS/Linux)</h3>
            <ol>
                <li>Download the tarball using the button above</li>
                <li>Extract it:
                    <div class="code-block">tar -xzf exsecai-portable.tar.gz && cd exsecai-portable</div>
                </li>
                <li>Set your API key:
                    <div class="code-block">export ANTHROPIC_API_KEY="sk-..."</div>
                </li>
                <li>Run setup:
                    <div class="code-block">chmod +x setup.sh && ./setup.sh</div>
                </li>
                <li>Start the dashboard:
                    <div class="code-block">node scripts/dashboard/server/index.js</div>
                </li>
            </ol>
        </div>

        <div class="card instructions" style="border-left-color: #8b5cf6; background: rgba(139, 92, 246, 0.05);">
            <h3 style="color: #8b5cf6;">Installation (Windows)</h3>
            <ol>
                <li>Download the tarball using the button above</li>
                <li>Extract using 7-Zip or tar:
                    <div class="code-block">tar -xzf exsecai-portable.tar.gz</div>
                </li>
                <li>Open PowerShell and set your API key:
                    <div class="code-block">$env:ANTHROPIC_API_KEY = "sk-..."</div>
                </li>
                <li>Run setup batch file:
                    <div class="code-block">setup.bat</div>
                </li>
                <li>Start dashboard:
                    <div class="code-block">node scripts/dashboard/server/index.js</div>
                </li>
            </ol>
        </div>
    </div>

    <footer>
        <p>ExSecAI - Agent Orchestration Platform</p>
        <p style="margin-top: 0.5rem; font-size: 0.8rem;">Served from LAN at <strong id="lan-ip">detecting...</strong></p>
    </footer>

    <script>
        function setTheme(theme) {{
            document.documentElement.className = theme + '-mode';
            localStorage.setItem('theme', theme);

            // Update buttons
            document.querySelectorAll('.theme-toggle button').forEach(btn => {{
                btn.classList.remove('active');
            }});
            event.target.classList.add('active');
        }}

        // Load saved theme
        const savedTheme = localStorage.getItem('theme') || 'dark';
        setTheme(savedTheme);

        // Show LAN IP
        fetch('http://localhost:{port}/ip')
            .then(r => r.text())
            .then(ip => {{
                document.getElementById('lan-ip').textContent = ip + ':{port}';
            }})
            .catch(() => {{
                document.getElementById('lan-ip').textContent = '<your-lan-ip>:{port}';
            }});
    </script>
</body>
</html>
"""
    return html


class ReuseAddrHTTPServer(HTTPServer):
    """HTTPServer with SO_REUSEADDR to allow immediate port reuse."""
    allow_reuse_address = True

    def server_bind(self):
        """Allow reusing the port immediately after shutdown."""
        self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        super().server_bind()


class ExSecAIHandler(SimpleHTTPRequestHandler):
    """HTTP handler that serves the landing page and tarball."""

    # Class variable to store the port (set by main())
    server_port = 8000

    def do_GET(self):
        """Handle GET requests."""
        path = urlparse(self.path).path

        # Serve landing page
        if path == "/" or path == "/index.html":
            self.send_response(200)
            self.send_header("Content-type", "text/html; charset=utf-8")
            self.end_headers()
            html = get_html(self.server_port)
            self.wfile.write(html.encode("utf-8"))
            return

        # Serve LAN IP
        if path == "/ip":
            import socket
            hostname = socket.gethostname()
            ip = socket.gethostbyname(hostname)
            self.send_response(200)
            self.send_header("Content-type", "text/plain")
            self.end_headers()
            self.wfile.write(ip.encode("utf-8"))
            return

        # Serve tarball
        if path == "/exsecai-portable.tar.gz":
            if not TARBALL.exists():
                self.send_response(404)
                self.end_headers()
                self.wfile.write(b"Tarball not found")
                return

            self.send_response(200)
            self.send_header("Content-type", "application/gzip")
            self.send_header("Content-Disposition", "attachment; filename=exsecai-portable.tar.gz")
            self.send_header("Content-Length", str(TARBALL.stat().st_size))
            self.end_headers()

            with open(TARBALL, "rb") as f:
                self.wfile.write(f.read())
            return

        # Default: 404
        self.send_response(404)
        self.end_headers()
        self.wfile.write(b"Not found")

    def log_message(self, format, *args):
        """Suppress default logging."""
        pass


def main():
    parser = argparse.ArgumentParser(description="ExSecAI LAN Server")
    # Fixed port for consistency
    default_port = 52847
    parser.add_argument("--port", type=int, default=default_port, help=f"Port to serve on (default: {default_port})")
    parser.add_argument("--quiet", action="store_true", help="Suppress banner")
    args = parser.parse_args()

    try:
        import socket
        hostname = socket.gethostname()
        lan_ip = socket.gethostbyname(hostname)
    except Exception:
        lan_ip = "localhost"

    # Set the port on the handler class
    ExSecAIHandler.server_port = args.port

    # Try to bind to the port
    try:
        server = ReuseAddrHTTPServer(("0.0.0.0", args.port), ExSecAIHandler)
    except (OSError, PermissionError) as e:
        if not args.quiet:
            print(f"  [ERROR] Could not bind to port {args.port}", flush=True)
            print(f"  Check if another process is using this port or firewall is blocking.", flush=True)
            if args.port == 52847:
                print(f"\n  To kill the process on port {args.port}:", flush=True)
                print(f"  Windows: kill.bat {args.port}", flush=True)
                print(f"  macOS/Linux: ./kill.sh {args.port}", flush=True)
        raise

    if not args.quiet:
        port_source = "default" if args.port == default_port else "custom"
        print(f"  SUCCESS!")
        print(f"\n  Open:  http://{lan_ip}:{args.port}")
        print(f"  Or:    http://localhost:{args.port}")
        print(f"  Port:  {args.port} ({port_source})")
        print(f"\n  Tarball: {TARBALL.name}")
        if TARBALL.exists():
            size_mb = TARBALL.stat().st_size / (1024 * 1024)
            print(f"  Size:    {size_mb:.1f} MB")
            print("  Status:  READY")
        else:
            print("  Status:  NOT FOUND (place exsecai-portable.tar.gz in install/)")
        print("\n  Press Ctrl+C to stop")
        print("=" * 60 + "\n")

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
        sys.exit(0)


if __name__ == "__main__":
    main()
