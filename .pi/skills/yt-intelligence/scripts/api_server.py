"""Small HTTP server that backs the paste-a-link page.

Serves static files from a root directory AND exposes two JSON endpoints that
let the paste page fetch transcripts client-side (which it can't do directly
against YouTube due to CORS).

Endpoints:
    GET /api/info?url=<youtube_url>
        -> {video_id, title, channel, duration_seconds}
    GET /api/transcript?url=<youtube_url>&lang=<en>
        -> {video_id, title, channel, duration_seconds, language, segments:[{t,x},...]}

Anything else -> static file from --root.

Designed to be spawned in detached mode by server_manager.spawn_detached_api_server,
exactly like `python -m http.server`. Stdlib only -- no Flask / FastAPI.
"""
import argparse
import json
import logging
import os
import sys
import threading
from http.server import HTTPServer, SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse


if sys.platform == "win32":
    import codecs
    sys.stdout = codecs.getwriter("utf-8")(sys.stdout.buffer)
    sys.stderr = codecs.getwriter("utf-8")(sys.stderr.buffer)


SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

from youtube_utils import (
    get_video_id, get_video_title, get_channel_name, get_video_duration,
)
from transcript_providers import create_provider, TranscriptError


logger = logging.getLogger("yt-intelligence-api")

# Set by run() before the server starts.
_ROOT = "."
_PROVIDER_LOCK = threading.Lock()


class _ApiHandler(SimpleHTTPRequestHandler):
    """Routes /api/* to JSON handlers; everything else falls back to static."""

    # SimpleHTTPRequestHandler picks up `directory` from the constructor in
    # 3.7+. We pass it via __init__ because run() sets _ROOT first.
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=_ROOT, **kwargs)

    def do_GET(self):  # noqa: N802 - stdlib name
        try:
            parsed = urlparse(self.path)
            if parsed.path == "/api/transcript":
                return self._handle_transcript(parsed)
            if parsed.path == "/api/info":
                return self._handle_info(parsed)
            return super().do_GET()
        except Exception as e:  # last-resort guard so the server stays up
            logger.exception("unhandled error")
            try:
                self._send_json(500, {"error": f"server error: {e}"})
            except Exception:
                pass

    # Same connection-keep-alive defaults as the static stdlib server.
    def log_message(self, format, *args):  # noqa: A002 - stdlib name
        # Quiet by default; uncomment for debugging.
        # super().log_message(format, *args)
        return

    # ---- helpers ----

    def _send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _video_id_from_query(self, parsed):
        params = parse_qs(parsed.query)
        url_list = params.get("url") or []
        if not url_list:
            return None, ("missing 'url' query parameter", 400)
        url = url_list[0]
        vid = get_video_id(url)
        if not vid:
            return None, (f"could not extract YouTube video id from: {url}", 400)
        return vid, None

    def _lang_from_query(self, parsed, default="en"):
        params = parse_qs(parsed.query)
        return (params.get("lang") or [default])[0]

    # ---- handlers ----

    def _handle_info(self, parsed):
        vid, err = self._video_id_from_query(parsed)
        if err:
            return self._send_json(err[1], {"error": err[0]})
        try:
            title = get_video_title(vid)
            channel = get_channel_name(vid)
            duration = get_video_duration(vid)
        except Exception as e:
            return self._send_json(502, {"error": f"yt-dlp failed: {e}"})
        return self._send_json(200, {
            "video_id": vid,
            "title": title or "Untitled",
            "channel": channel or "",
            "duration_seconds": duration or 0,
        })

    def _handle_transcript(self, parsed):
        vid, err = self._video_id_from_query(parsed)
        if err:
            return self._send_json(err[1], {"error": err[0]})
        lang = self._lang_from_query(parsed, "en")

        try:
            title = get_video_title(vid)
        except Exception as e:
            return self._send_json(502, {"error": f"yt-dlp failed fetching title: {e}"})
        channel = get_channel_name(vid)
        duration = get_video_duration(vid)

        # Provider creation is cheap; serializing prevents two threads from
        # hammering yt-dlp simultaneously for the same video.
        with _PROVIDER_LOCK:
            provider = create_provider(method="youtube_api")
        try:
            result = provider.get_transcript(vid, language=lang)
        except TranscriptError as e:
            msg = str(e) or "no transcript available"
            return self._send_json(404, {"error": f"transcript unavailable: {msg}"})
        except Exception as e:
            return self._send_json(502, {"error": f"transcript fetch failed: {e}"})

        segments = []
        for seg in result.segments:
            text = (getattr(seg, "text", None) or "").strip()
            if not text:
                continue
            segments.append({"t": int(getattr(seg, "start", 0) or 0), "x": text})

        if not segments:
            return self._send_json(404, {"error": "transcript was empty"})

        derived_duration = duration or (segments[-1]["t"] + 10)

        return self._send_json(200, {
            "video_id": vid,
            "title": title or "Untitled",
            "channel": channel or "",
            "duration_seconds": int(derived_duration),
            "language": getattr(result, "language", lang) or lang,
            "segments": segments,
        })


def run(root, port, host="127.0.0.1"):
    global _ROOT
    _ROOT = os.path.abspath(root)
    if not os.path.isdir(_ROOT):
        raise SystemExit(f"root is not a directory: {_ROOT}")

    server = ThreadingHTTPServer((host, port), _ApiHandler)
    server.daemon_threads = True
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        try:
            server.server_close()
        except Exception:
            pass


def _main():
    p = argparse.ArgumentParser(description="yt-intelligence API server")
    p.add_argument("--root", required=True, help="Static-file root directory")
    p.add_argument("--port", type=int, required=True, help="TCP port")
    p.add_argument("--host", default="127.0.0.1", help="Bind host (default 127.0.0.1)")
    args = p.parse_args()
    run(args.root, args.port, args.host)


if __name__ == "__main__":
    _main()
