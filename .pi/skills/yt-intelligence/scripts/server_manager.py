"""Local HTTP server lifecycle for yt-intelligence watch/read modes.

Spawns detached `python -m http.server` instances on Windows, tracks them in a
JSON registry under %TEMP% so multiple concurrent watches don't trample each
other, and offers list/stop helpers.

Default port range: 8767-8799 (8765-8766 are reserved for other local services
on this machine).
"""
import json
import os
import socket
import subprocess
import sys
import time
import webbrowser
from pathlib import Path
from typing import List, Optional


PORT_START = 8767
PORT_END = 8800  # exclusive
_REGISTRY_NAME = "yt-intelligence-servers.json"


def _registry_path() -> Path:
    base = os.environ.get("TEMP") or os.environ.get("TMP") or os.path.expanduser("~")
    return Path(base) / _REGISTRY_NAME


def _read_registry() -> List[dict]:
    p = _registry_path()
    if not p.exists():
        return []
    try:
        with open(p, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, list) else []
    except (OSError, json.JSONDecodeError):
        return []


def _write_registry(entries: List[dict]) -> None:
    p = _registry_path()
    tmp = p.with_suffix(".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(entries, f, indent=2)
    os.replace(tmp, p)


def _pid_alive(pid: int) -> bool:
    """Windows: ask tasklist whether a PID is still running."""
    if sys.platform != "win32":
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False
    try:
        out = subprocess.run(
            ["tasklist", "/FI", f"PID eq {pid}", "/NH"],
            capture_output=True, text=True, timeout=5,
        )
        return str(pid) in (out.stdout or "")
    except (OSError, subprocess.TimeoutExpired):
        return False


def _port_in_use(port: int, host: str = "127.0.0.1") -> bool:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(0.4)
    try:
        s.connect((host, port))
        s.close()
        return True
    except (OSError, socket.timeout):
        try:
            s.close()
        except OSError:
            pass
        return False


def find_free_port(preferred: Optional[int] = None) -> Optional[int]:
    """Return the first free port. Caller-supplied preferred port is tried first."""
    if preferred is not None and not _port_in_use(preferred):
        return preferred
    for port in range(PORT_START, PORT_END):
        if not _port_in_use(port):
            return port
    return None


def _gc_dead_entries(entries: List[dict]) -> List[dict]:
    """Drop registry rows whose PID is gone."""
    return [e for e in entries if _pid_alive(int(e.get("pid", 0)))]


def list_servers() -> List[dict]:
    """List active servers (cleaning dead entries as a side effect)."""
    entries = _gc_dead_entries(_read_registry())
    _write_registry(entries)
    return entries


def register(pid: int, port: int, root: str, html_path: str,
             media_files: Optional[List[str]] = None) -> None:
    """Record a running server. media_files (absolute paths) are deleted on stop_all()."""
    entries = _gc_dead_entries(_read_registry())
    entries.append({
        "pid": int(pid),
        "port": int(port),
        "root": str(root),
        "html_path": str(html_path),
        "media_files": list(media_files or []),
        "started_at": int(time.time()),
    })
    _write_registry(entries)


def _pid_listening_on(port: int) -> Optional[int]:
    """Ask netstat which PID is LISTENING on a TCP port (Windows-friendly)."""
    if sys.platform != "win32":
        return None
    try:
        out = subprocess.run(
            ["netstat", "-ano", "-p", "TCP"],
            capture_output=True, text=True, timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    needle = f":{port} "
    for line in (out.stdout or "").splitlines():
        if needle in line and "LISTENING" in line:
            parts = line.split()
            try:
                return int(parts[-1])
            except (ValueError, IndexError):
                continue
    return None


def _windows_hidden_popen_kwargs() -> dict:
    """Belt-and-suspenders Windows console suppression.

    CREATE_NEW_PROCESS_GROUP alone does NOT hide the console -- it only changes
    Ctrl+C handling. python.exe is a console-subsystem binary, so without
    CREATE_NO_WINDOW (or a hidden STARTUPINFO) Windows allocates a conhost
    window that DWM may flash as a "ghost silhouette" before the process
    settles. Python docs recommend setting BOTH creationflags and
    startupinfo. See nodejs/node#21825, python bpo-41619.
    """
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = subprocess.SW_HIDE
    return {
        "creationflags": (
            subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
        ),
        "startupinfo": si,
    }


def spawn_detached_server(root: Path, port: int) -> int:
    """Spawn a detached `python -m http.server` and wait for the port to bind.

    On Windows, uses the belt-and-suspenders CREATE_NO_WINDOW + hidden
    STARTUPINFO recipe (see _windows_hidden_popen_kwargs). On POSIX uses
    start_new_session=True.

    Returns the child PID. Raises RuntimeError if the port doesn't bind.
    """
    root = Path(root).resolve()
    if not root.is_dir():
        raise ValueError(f"Server root is not a directory: {root}")

    cmd = [
        sys.executable, "-X", "utf8", "-m", "http.server",
        str(port), "--bind", "127.0.0.1", "--directory", str(root),
    ]

    if sys.platform == "win32":
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            close_fds=True,
            **_windows_hidden_popen_kwargs(),
        )
    else:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
            close_fds=True,
        )

    deadline = time.time() + 5.0
    while time.time() < deadline:
        if _port_in_use(port):
            return proc.pid
        # The child can crash early (port in use, missing module, etc.) -- detect it.
        rc = proc.poll()
        if rc is not None:
            raise RuntimeError(f"http.server exited with code {rc} before binding port {port}")
        time.sleep(0.15)
    try:
        proc.terminate()
    except OSError:
        pass
    raise RuntimeError(f"http.server on port {port} did not come up within 5s")


def spawn_detached_api_server(root: Path, port: int) -> int:
    """Spawn the yt-intelligence API server (api_server.py) detached.

    Same detachment story as `spawn_detached_server` (plain http.server) but
    runs `python api_server.py --root <root> --port <port>` so the static
    fallback is wrapped with `/api/transcript` and `/api/info` JSON routes.
    """
    root = Path(root).resolve()
    if not root.is_dir():
        raise ValueError(f"Server root is not a directory: {root}")

    api_script = Path(__file__).resolve().parent / "api_server.py"
    if not api_script.is_file():
        raise RuntimeError(f"api_server.py not found at {api_script}")

    cmd = [
        sys.executable, "-X", "utf8", str(api_script),
        "--root", str(root), "--port", str(port), "--host", "127.0.0.1",
    ]

    if sys.platform == "win32":
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            close_fds=True,
            **_windows_hidden_popen_kwargs(),
        )
    else:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
            close_fds=True,
        )

    # Slightly larger window: api_server imports yt-dlp / transcript_providers
    # at startup, so it takes longer than plain http.server.
    deadline = time.time() + 8.0
    while time.time() < deadline:
        if _port_in_use(port):
            return proc.pid
        rc = proc.poll()
        if rc is not None:
            raise RuntimeError(f"api_server exited with code {rc} before binding port {port}")
        time.sleep(0.2)
    try:
        proc.terminate()
    except OSError:
        pass
    raise RuntimeError(f"api_server on port {port} did not come up within 8s")


def stop_all() -> int:
    """Kill all servers in the registry, delete any registered media files.
    Returns count of servers actually killed."""
    entries = _read_registry()
    killed = 0
    media_to_delete = []
    for e in entries:
        media_to_delete.extend(e.get("media_files") or [])
        pid = int(e.get("pid", 0))
        if pid <= 0:
            continue
        if not _pid_alive(pid):
            continue
        try:
            if sys.platform == "win32":
                subprocess.run(
                    ["taskkill", "/F", "/PID", str(pid), "/T"],
                    capture_output=True, timeout=5,
                )
            else:
                os.kill(pid, 15)
            killed += 1
        except (OSError, subprocess.TimeoutExpired):
            continue
    _write_registry([])
    # Best-effort media cleanup after the servers are dead so file handles are released.
    for path in media_to_delete:
        try:
            if os.path.isfile(path):
                os.remove(path)
        except OSError:
            pass
    return killed


def open_in_browser(url: str) -> bool:
    """Open URL in the user's default browser. Returns True on best-effort success."""
    try:
        if webbrowser.open(url):
            return True
    except Exception:
        pass
    if sys.platform == "win32":
        try:
            os.startfile(url)
            return True
        except OSError:
            return False
    return False
