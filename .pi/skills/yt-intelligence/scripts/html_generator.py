"""Interactive HTML generator for yt-intelligence watch/read modes.

Mirrors pdf_generator.py's signature shape: a single top-level function that
takes the transcript data (and optionally a structured summary) and writes a
self-contained HTML file derived from templates/watch_template.html.

The transcript JSON is embedded as a data island in the HTML, so XSS-encoding
of </script> is the only escape concern. Title/channel placeholders go through
HTML escaping. The summary section is wrapped in HTML comment markers; passing
summary=None strips it wholesale (read mode).
"""
import html as _html
import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional


_TEMPLATES_DIR = Path(__file__).resolve().parent.parent / "templates"
_TEMPLATE_YOUTUBE = _TEMPLATES_DIR / "watch_template.html"
_TEMPLATE_LOCAL = _TEMPLATES_DIR / "watch_template_local.html"

_SUMMARY_BLOCK_RE = re.compile(
    r"<!--SUMMARY_SECTION_START-->.*?<!--SUMMARY_SECTION_END-->",
    re.DOTALL,
)

_ALLOWED_SUMMARY_KEYS = ("tldr", "sections", "takeaways", "actions", "timestamps")


class HTMLGenerationError(Exception):
    pass


def _normalize_summary(summary: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Validate / coerce the agent-supplied summary blob into the schema the
    template's JS expects. Unknown top-level keys are dropped (warned via
    print). Missing keys default to empty list / empty string. Returns None
    if every section is empty (treat as 'no summary at all')."""
    if summary is None:
        return None
    if not isinstance(summary, dict):
        raise HTMLGenerationError(
            f"summary must be dict matching the schema, got {type(summary).__name__}"
        )
    out: Dict[str, Any] = {
        "tldr": "",
        "sections": [],
        "takeaways": [],
        "actions": [],
        "timestamps": [],
    }
    for key, val in summary.items():
        if key not in _ALLOWED_SUMMARY_KEYS:
            print(f"  WARNING: dropping unknown summary key '{key}'")
            continue
        out[key] = val

    out["tldr"] = str(out.get("tldr") or "")
    out["sections"] = list(out.get("sections") or [])
    out["takeaways"] = list(out.get("takeaways") or [])
    out["actions"] = list(out.get("actions") or [])
    out["timestamps"] = list(out.get("timestamps") or [])

    has_anything = bool(
        out["tldr"]
        or out["sections"]
        or out["takeaways"]
        or out["actions"]
        or out["timestamps"]
    )
    return out if has_anything else None


def _serialize_data(data: Dict[str, Any]) -> str:
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return raw.replace("</script>", "<\\/script>")


def _replace_marker(template: str, marker: str, value: str) -> str:
    """Replace an HTML-comment marker with HTML-escaped value."""
    return template.replace(marker, _html.escape(value, quote=True))


def create_interactive_html(
    video_id: Optional[str],
    title: str,
    channel: Optional[str],
    duration_sec: Optional[int],
    transcript: List[Dict[str, Any]],
    summary: Optional[Dict[str, Any]] = None,
    output_path: str = "watch.html",
    language: str = "en",
    source_type: str = "youtube",
    source_url: Optional[str] = None,
    media_src: Optional[str] = None,
) -> str:
    """Build the interactive HTML file. Returns absolute output_path.

    Args:
        video_id: 11-char YouTube ID (required for source_type='youtube';
            ignored for 'generic').
        title: Full video title.
        channel: Channel/uploader name (may be None).
        duration_sec: Video duration in seconds. If falsy, derived from the
            last transcript segment.
        transcript: List of dicts with keys 'timestamp_seconds' and 'text'.
        summary: Optional structured summary matching the schema; None or an
            empty-on-every-key dict yields read mode (summary section stripped).
        output_path: Where to write the HTML file.
        language: Caption language code (drives the dropdown's 'auto' marker).
        source_type: 'youtube' (default, uses YouTube IFrame template) or
            'generic' (uses HTML5 <video> template with local media file).
        source_url: Original URL of the source (used by generic template for
            the "Open original" link and language-modal command).
        media_src: Relative path to the local media file (only for
            source_type='generic'). The HTML lives next to this file when
            served, so the relative path works in the <video src> attribute.
    """
    if source_type == "youtube":
        template_path = _TEMPLATE_YOUTUBE
        if not video_id or len(video_id) != 11:
            raise HTMLGenerationError(f"Invalid YouTube video_id: {video_id!r}")
    elif source_type == "generic":
        template_path = _TEMPLATE_LOCAL
        if not media_src:
            raise HTMLGenerationError(
                "source_type='generic' requires media_src (relative path to local mp4)"
            )
    else:
        raise HTMLGenerationError(f"Unknown source_type: {source_type!r}")

    if not template_path.is_file():
        raise HTMLGenerationError(f"Template not found: {template_path}")
    if not transcript:
        raise HTMLGenerationError("Transcript is empty")

    segments = []
    last_t = 0
    for seg in transcript:
        t = int(seg.get("timestamp_seconds") or 0)
        text = (seg.get("text") or "").strip()
        if not text:
            continue
        segments.append({"t": t, "x": text})
        last_t = max(last_t, t)
    if not segments:
        raise HTMLGenerationError("Transcript has no non-empty segments")

    if not duration_sec:
        duration_sec = last_t + 10

    norm_summary = _normalize_summary(summary)

    data = {
        "video_id": video_id,
        "source_type": source_type,
        "source_url": source_url or "",
        "title": title or "",
        "channel": channel or "",
        "duration_seconds": int(duration_sec),
        "language": language or "en",
        "segments": segments,
        "summary": norm_summary,
    }

    template = template_path.read_text(encoding="utf-8")

    template = _replace_marker(template, "<!--TITLE_PLACEHOLDER-->", data["title"])
    template = _replace_marker(template, "<!--CHANNEL_PLACEHOLDER-->", data["channel"])
    duration_fmt = _format_timestamp(int(duration_sec))
    template = _replace_marker(template, "<!--DURATION_FMT_PLACEHOLDER-->", duration_fmt)
    template = _replace_marker(template, "<!--SEGMENT_COUNT_PLACEHOLDER-->", str(len(segments)))

    if source_type == "generic":
        # _replace_marker HTML-escapes; for an attribute value (relative file
        # name) that's the right behavior.
        template = _replace_marker(template, "__MEDIA_SRC__", media_src)

    template = template.replace("<!--YT_DATA_PLACEHOLDER-->", _serialize_data(data))

    if norm_summary is None:
        template = _SUMMARY_BLOCK_RE.sub("", template)

    output_path = os.path.abspath(output_path)
    os.makedirs(os.path.dirname(output_path) or ".", exist_ok=True)
    Path(output_path).write_text(template, encoding="utf-8")
    return output_path


def _format_timestamp(seconds: int) -> str:
    seconds = max(0, int(seconds))
    h = seconds // 3600
    m = (seconds % 3600) // 60
    s = seconds % 60
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"
