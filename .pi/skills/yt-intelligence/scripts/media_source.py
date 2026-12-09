"""Cross-source URL routing, metadata fetch, and media download via yt-dlp.

Splits the world into two source types:
  - 'youtube': anything yt-dlp's Youtube extractor handles (youtube.com, youtu.be,
               youtube-nocookie.com, music.youtube.com, m.youtube.com).
  - 'generic': anything else yt-dlp supports (X/Twitter, Vimeo, TikTok, Reddit, etc).

YouTube paths in transcriptai.py keep their existing behaviour (transcript API,
hardcoded video_id flow). Generic paths download with yt-dlp + transcribe with
Whisper directly from the downloaded file.
"""
import json
import logging
import os
import re
import shutil
import subprocess
from typing import Optional
from urllib.parse import urlparse

logger = logging.getLogger(__name__)

_SKILL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# yt-dlp is a scraper pointed at a hostile, moving target. YouTube's anti-bot
# checks change often, and an out-of-date copy fails media downloads with a
# bare "HTTP Error 403: Forbidden" that reads like a network or auth problem
# rather than staleness -- which is exactly how this skill silently broke.
# Measured 2026-09-19 on one URL within the same minute: 2026.03.03 returned
# 403 on every download, 2026.07.04 succeeded. So downloads assert a floor and
# fail with an actionable message instead of a mystifying 403.
#
# Metadata calls deliberately do NOT assert this floor: 2026.03.03 fetched
# titles, durations and captions fine, so a stale binary should still be able
# to do the cheap read-only work.
MIN_YTDLP_VERSION = (2026, 7, 4)

_ytdlp_resolved = None  # (path, version_tuple, raw_version) cached per process

_YOUTUBE_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
    "youtu.be",
}


def _parse_ytdlp_version(raw: str):
    """Parse a yt-dlp --version string ('2026.07.04', nightly adds a 4th part).

    Returns a tuple of ints, or None if the string is not a version we can
    compare (a fork or a patched build may print anything).
    """
    parts = []
    for chunk in (raw or "").strip().split("."):
        if not chunk.isdigit():
            return None
        parts.append(int(chunk))
    return tuple(parts) if parts else None


def _resolve_ytdlp():
    """Locate yt-dlp and read its version once per process.

    Resolution order: the YTI_YTDLP environment variable (explicit override),
    then whatever `yt-dlp` resolves to on PATH. Under `uv run` the skill's own
    venv is first on PATH, so that is normally the bundled copy.

    Returns:
        (path, version_tuple_or_None, raw_version_string)

    Raises:
        RuntimeError: yt-dlp is missing or not runnable.
    """
    global _ytdlp_resolved
    if _ytdlp_resolved is not None:
        return _ytdlp_resolved

    binary = os.environ.get("YTI_YTDLP") or shutil.which("yt-dlp")
    if not binary:
        raise RuntimeError(
            "yt-dlp not found. It ships as a dependency of this skill, so run "
            "commands through yti.cmd / yti, or set YTI_YTDLP to an explicit path."
        )

    try:
        result = subprocess.run(
            [binary, "--version"],
            capture_output=True,
            text=True,
            timeout=30,
            encoding="utf-8",
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        raise RuntimeError(f"yt-dlp at {binary} is not runnable: {e}")

    if result.returncode != 0:
        stderr = (result.stderr or "").strip() or "unknown error"
        raise RuntimeError(f"yt-dlp at {binary} failed --version: {stderr}")

    raw = (result.stdout or "").strip()
    _ytdlp_resolved = (binary, _parse_ytdlp_version(raw), raw)
    return _ytdlp_resolved


def ytdlp_bin() -> str:
    """Path to the yt-dlp executable, with no version requirement.

    Use for cheap metadata reads that an older binary still handles.
    """
    return _resolve_ytdlp()[0]


def require_current_ytdlp() -> str:
    """Path to yt-dlp, asserting it is new enough to download media.

    Raises:
        RuntimeError: the resolved binary is older than MIN_YTDLP_VERSION.
    """
    binary, version, raw = _resolve_ytdlp()
    if version is not None and version < MIN_YTDLP_VERSION:
        floor = ".".join(str(n) for n in MIN_YTDLP_VERSION)
        raise RuntimeError(
            f"yt-dlp {raw} at {binary} is too old for YouTube's current anti-bot "
            f"checks (minimum {floor}). An old copy fails downloads with a bare "
            f"'HTTP Error 403: Forbidden'. Upgrade it:\n"
            f'  uv --directory "{_SKILL_DIR}" pip install --upgrade yt-dlp\n'
            f"or point YTI_YTDLP at a newer binary."
        )
    return binary


def detect_source(url: str) -> str:
    """Return 'youtube' for YouTube URLs, 'generic' for anything else."""
    if not url:
        raise ValueError("URL is required")
    host = (urlparse(url).hostname or "").lower()
    return "youtube" if host in _YOUTUBE_HOSTS else "generic"


def fetch_metadata(url: str) -> dict:
    """One `yt-dlp --dump-json --no-playlist` call. Returns a normalized dict.

    Returns:
        {
          "source_type": "youtube" | "generic",
          "source_id": str,           # yt-dlp's id field
          "source_url": str,          # the input URL
          "title": str,
          "uploader": str,            # uploader / channel / "Unknown"
          "duration_sec": int | None,
          "extractor": str,           # yt-dlp extractor key, e.g. 'twitter', 'youtube'
        }

    Raises:
        RuntimeError: yt-dlp failed (unsupported URL, network, video unavailable).
    """
    cmd = [
        ytdlp_bin(),
        "--dump-json",
        "--no-playlist",
        "--no-warnings",
        url,
    ]
    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=60,
            encoding="utf-8",
        )
    except FileNotFoundError:
        raise RuntimeError("yt-dlp not found. Install with: uv pip install yt-dlp")
    except subprocess.TimeoutExpired:
        raise RuntimeError("yt-dlp metadata fetch timed out after 60s")

    if result.returncode != 0:
        stderr = (result.stderr or "").strip() or "unknown error"
        raise RuntimeError(f"yt-dlp metadata fetch failed: {stderr}")

    try:
        data = json.loads(result.stdout)
    except json.JSONDecodeError as e:
        raise RuntimeError(f"yt-dlp returned non-JSON metadata: {e}")

    duration_raw = data.get("duration")
    if duration_raw is not None:
        try:
            duration_sec = int(float(duration_raw))
        except (TypeError, ValueError):
            duration_sec = None
    else:
        duration_sec = None

    uploader = (
        data.get("uploader")
        or data.get("channel")
        or data.get("creator")
        or "Unknown"
    )

    return {
        "source_type": detect_source(url),
        "source_id": str(data.get("id") or ""),
        "source_url": url,
        "title": data.get("title") or "Untitled",
        "uploader": uploader,
        "duration_sec": duration_sec,
        "extractor": (data.get("extractor") or data.get("extractor_key") or "").lower(),
    }


def _video_format(max_height: int) -> str:
    """Pure helper: build the yt-dlp -f selector for a muxed video up to max_height.

    Prefers separate best-video + best-audio (merged later via --merge-output-format),
    falling back to a single muxed stream at or below the cap.
    """
    return f"bv*[height<={max_height}]+ba/b[height<={max_height}]/b"


def download_media(
    url: str,
    output_path_base: str,
    media_type: str = "audio",
    audio_format: str = "mp3",
    audio_quality: int = 5,
    timeout: int = 600,
    max_height: int = 720,
    cookies_from_browser: str = None,
    native: bool = False,
) -> str:
    """Download media for `url` to `output_path_base.<ext>` using yt-dlp.

    Args:
        url: Source URL (any yt-dlp-supported site).
        output_path_base: Path without extension. yt-dlp appends the real ext.
        media_type: 'audio' for audio-only extraction, 'video' for full mp4.
        audio_format: Audio container/codec when media_type='audio' (mp3, m4a, wav).
        audio_quality: 0=best, 9=worst (yt-dlp audio quality, only audio mode).
        timeout: Hard wall in seconds for the yt-dlp subprocess.
        max_height: Max video height for the muxed mp4 (video mode only).
        cookies_from_browser: Browser name for --cookies-from-browser (e.g. 'chrome').
            None (default) means no cookies.
        native: Audio mode only. Keep the best audio-only stream exactly as the
            site delivers it (Opus .webm on YouTube): no transcode, so audio_format
            and audio_quality are ignored. A refused stream raises; there is no
            fallback to another format.

    Returns:
        Absolute path to the downloaded file (extension included).

    Raises:
        RuntimeError: yt-dlp failed or the output file is missing.
    """
    if media_type not in ("audio", "video"):
        raise ValueError(f"media_type must be 'audio' or 'video', got {media_type!r}")

    cmd = [
        require_current_ytdlp(),
        "-o", output_path_base + ".%(ext)s",
        "--no-playlist",
        "--quiet",
        "--no-warnings",
        "--sleep-interval", "2",
        "--max-sleep-interval", "4",
    ]
    if cookies_from_browser:
        cmd += ["--cookies-from-browser", cookies_from_browser]
    if media_type == "audio" and native:
        # Best audio-only stream by quality, Opus first (YouTube itag 251, ~135 kbps
        # 48 kHz, verified 2026-11-08); the original-language track first on
        # auto-dubbed videos. No -x: yt-dlp keeps the container it downloaded.
        cmd += ["-f", "ba[acodec=opus][format_note*=original]/ba[acodec=opus]/ba"]
        expected_exts = ["webm", "opus", "m4a", "mp4", "mp3"]
    elif media_type == "audio":
        if detect_source(url) == "youtube":
            # m3u8 audio-only streams. On 2026-10-09 YouTube refused the direct https
            # audio (itag 140) with 403 while 233/234 still downloaded. No silent
            # fallback to the direct format: if these are missing, fail loudly.
            # Exception: some videos offer NO audio-only stream at all, only the
            # muxed 360p format 18 (2 of 18 on 2026-10-10: "Requested format is
            # not available" even when retried alone). 18 is picked only when
            # 233/234 do not exist; a refused download still fails, and 140 is
            # never requested.
            # Auto-dubbed videos split 233/234 into per-language ids (233-0..233-N),
            # which a bare "233" never matches; pick the original-language track
            # first (2 of 2 on 2026-10-10).
            cmd += ["-f", "ba[format_id^=233][format_note*=original]/ba[format_id^=234][format_note*=original]/233/234/18"]
        cmd += [
            "-x",
            "--audio-format", audio_format,
            "--audio-quality", str(audio_quality),
        ]
        expected_exts = [audio_format, "mp3", "m4a", "webm", "opus"]
    else:
        cmd += [
            "-f",
            _video_format(max_height),
            "--merge-output-format", "mp4",
        ]
        expected_exts = ["mp4", "mkv", "webm"]

    cmd.append(url)

    logger.info("Downloading %s from %s", media_type, url)

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
            encoding="utf-8",
        )
    except FileNotFoundError:
        raise RuntimeError("yt-dlp not found. Install with: uv pip install yt-dlp")
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"yt-dlp download timed out after {timeout}s")

    if result.returncode != 0:
        stderr = (result.stderr or "").strip() or "unknown error"
        raise RuntimeError(f"yt-dlp download failed: {stderr}")

    for ext in expected_exts:
        candidate = f"{output_path_base}.{ext}"
        if os.path.exists(candidate):
            return candidate

    raise RuntimeError(
        f"yt-dlp reported success but no output file at {output_path_base}.<ext>"
    )


def describe_audio(path: str) -> str:
    """Return 'codec, N kbps, N Hz' for the first audio stream of `path` (ffprobe).

    Raises:
        RuntimeError: ffprobe is missing, fails, or finds no audio stream.
    """
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "a:0",
             "-show_entries", "stream=codec_name,sample_rate,bit_rate:format=bit_rate",
             "-of", "json", path],
            capture_output=True, text=True, timeout=60, encoding="utf-8",
        )
    except FileNotFoundError:
        raise RuntimeError("ffprobe not found; it ships with ffmpeg")
    if result.returncode != 0:
        raise RuntimeError(f"ffprobe failed on {path}: {(result.stderr or '').strip()}")
    info = json.loads(result.stdout or "{}")
    streams = info.get("streams") or []
    if not streams:
        raise RuntimeError(f"ffprobe found no audio stream in {path}")
    stream = streams[0]
    # WebM/Matroska streams carry no bit_rate of their own; the container has it.
    bit_rate = stream.get("bit_rate") or (info.get("format") or {}).get("bit_rate")
    kbps = f"{round(int(bit_rate) / 1000)} kbps" if bit_rate else "unknown bitrate"
    return f"{stream.get('codec_name')}, {kbps}, {stream.get('sample_rate')} Hz"


def get_direct_url(url: str, cookies_from_browser: str = None) -> str:
    """Return a single muxed (video+audio) direct CDN URL for `url`.

    Uses itag 18 (360p muxed mp4) or an equivalent single muxed stream so the
    returned link plays both video and audio in a phone browser. The link is a
    short-lived googlevideo CDN URL (expires in roughly 6 hours).

    Args:
        url: Source URL.
        cookies_from_browser: Browser name for --cookies-from-browser, or None.

    Returns:
        The single stripped direct URL.

    Raises:
        RuntimeError: yt-dlp not found, failed, or returned more than one URL
            (meaning the selected format was not a single muxed stream).
    """
    cmd = [
        require_current_ytdlp(),
        "--get-url",
        "-f", "18/best[height<=360][vcodec!=none][acodec!=none]",
        "--no-playlist",
        "--no-warnings",
    ]
    if cookies_from_browser:
        cmd += ["--cookies-from-browser", cookies_from_browser]
    cmd.append(url)

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=60,
            encoding="utf-8",
        )
    except FileNotFoundError:
        raise RuntimeError("yt-dlp not found. Install with: uv pip install yt-dlp")
    except subprocess.TimeoutExpired:
        raise RuntimeError("yt-dlp --get-url timed out after 60s")

    if result.returncode != 0:
        stderr = (result.stderr or "").strip() or "unknown error"
        raise RuntimeError(f"yt-dlp --get-url failed: {stderr}")

    lines = [ln.strip() for ln in (result.stdout or "").splitlines() if ln.strip()]
    if not lines:
        raise RuntimeError("yt-dlp --get-url returned no URL")
    if len(lines) > 1:
        raise RuntimeError(
            "yt-dlp --get-url returned multiple URLs (not a single muxed stream); "
            "the 360p direct-link path requires one muxed video+audio stream"
        )
    return lines[0]


_SLUG_FORBIDDEN = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def safe_slug(title: str, uploader: Optional[str] = None, max_length: int = 100) -> str:
    """Generate a filename-safe slug from title + uploader.

    Mirrors filename_utils.generate_author_title_filename but without an extension.
    Used as the base path for media downloads so the filename matches the JSON/TXT
    outputs from filename_utils.
    """
    author = (uploader or "Unknown Author").strip() or "Unknown Author"
    title = (title or "Untitled").strip() or "Untitled"
    author = _SLUG_FORBIDDEN.sub("", author) or "Unknown"
    title = _SLUG_FORBIDDEN.sub("", title) or "Untitled"

    separator = " - "
    available = max_length - len(separator)
    author_max = max(15, int(available * 0.3))
    title_max = available - min(len(author), author_max)
    return f"{author[:author_max].strip()}{separator}{title[:title_max].strip()}"
