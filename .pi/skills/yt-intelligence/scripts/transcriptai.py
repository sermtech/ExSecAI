#!/usr/bin/env python3
"""
yt-intelligence: YouTube Content Intelligence CLI

Fetch transcripts, capture screenshots, generate AI summaries,
and create professional PDFs from YouTube videos.

Usage:
    python transcriptai.py process <url> [options]
    python transcriptai.py playlist <url> [options]
    python transcriptai.py batch <url> [<url> ...] [--urls-file F] [options]
    python transcriptai.py info <url>
"""
import sys
import os

# Windows UTF-8 setup
if sys.platform == 'win32':
    import codecs
    sys.stdout = codecs.getwriter('utf-8')(sys.stdout.buffer)
    sys.stderr = codecs.getwriter('utf-8')(sys.stderr.buffer)

# Add scripts directory to path for sibling imports
SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import argparse
import json
import logging
import re
import secrets
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from youtube_utils import (
    get_video_id, get_playlist_id, is_playlist_url,
    get_playlist_info, format_timestamp,
)
from filename_utils import generate_author_title_filename
from media_source import detect_source, fetch_metadata, download_media, safe_slug, get_direct_url, describe_audio
from transcript_providers import create_provider, TranscriptError
from transcript_providers.whisper_provider import release_models


# Videos processed at once by `batch` and `playlist`, so downloads overlap
# transcription; the GPU itself takes one transcription at a time
# (whisper_provider._GPU_THREAD), because two at once measured only 5%
# faster. Caption fetches keep their own 120 s gap (youtube_api).
BATCH_WORKERS = 3


class VideoError(Exception):
    """One video failed. `process` exits 1 on it; a batch records it and goes on."""


def setup_logging(verbose=False):
    """Configure logging."""
    level = logging.DEBUG if verbose else logging.INFO
    logging.basicConfig(
        level=level,
        format='%(asctime)s - %(name)s - %(levelname)s - %(message)s',
        handlers=[logging.StreamHandler()]
    )


def process_single_video(args):
    """Process a single video URL (YouTube or any yt-dlp-supported source)."""
    url = args.url
    output_dir = os.path.abspath(args.output_dir)
    os.makedirs(output_dir, exist_ok=True)

    if detect_source(url) == "generic":
        return _process_generic_url(args, url, output_dir)
    return _process_youtube_url(args, url, output_dir)


def _process_youtube_url(args, url, output_dir):
    """YouTube path: video_id-driven metadata, transcript via youtube_api or whisper."""
    video_id = get_video_id(url)
    if not video_id:
        raise VideoError(f"Invalid YouTube URL: {url}")

    canonical_url = f"https://www.youtube.com/watch?v={video_id}"

    # One --dump-json call for title + channel + duration. Three separate
    # yt-dlp calls used to do this, costing three round trips and three
    # exposures to YouTube's bot checks per run.
    print(f"Fetching metadata for video {video_id}...")
    try:
        yt_meta = fetch_metadata(canonical_url)
    except RuntimeError as e:
        raise VideoError(str(e))
    title = yt_meta["title"]
    channel = yt_meta["uploader"]
    duration = yt_meta["duration_sec"]
    print(f"  Title: {title}")
    print(f"  Channel: {channel or 'Unknown'}")
    if duration:
        print(f"  Duration: {format_timestamp(duration)}")

    def _build(method_name):
        return create_provider(
            method=method_name,
            whisper_model=args.whisper_model,
            whisper_device=args.whisper_device,
            keep_media=args.keep_media,
            output_dir=output_dir if args.keep_media else None,
            request_delay=args.request_delay,
            cookies_from_browser=args.cookies_from_browser,
        )

    method = "youtube_api" if args.transcript_method == "auto" else args.transcript_method
    print(f"Fetching transcript (method: {method})...")

    try:
        result = _build(method).get_transcript(video_id, language=args.language)
    except TranscriptError as e:
        # `auto` is a documented two-step chain, not a silent fallback: captions
        # first because they are free and instant, then audio + Whisper. An
        # explicit --transcript-method still fails fast with no second attempt.
        if args.transcript_method != "auto" or method != "youtube_api":
            raise VideoError(str(e))
        print(f"  No captions: {e}")
        print("  auto: falling back to audio download + Whisper "
              f"({args.whisper_model})...")
        method = "whisper"
        try:
            result = _build(method).get_transcript(video_id, language=args.language)
        except TranscriptError as whisper_error:
            raise VideoError(f"captions unavailable AND the Whisper fallback failed.\n"
                             f"  captions: {e}\n"
                             f"  whisper:  {whisper_error}")

    print(f"  Got {len(result.segments)} segments (source: {result.source}, lang: {result.language})")

    transcript_data = _segments_to_transcript_data(result.segments)
    _attach_screenshots(args, video_id, duration, transcript_data, output_dir)
    summary_text = _maybe_generate_summary(args, result.segments)

    meta = {
        "source_type": "youtube",
        "source_id": video_id,
        "source_url": canonical_url,
        "title": title,
        "channel": channel,
        "duration_seconds": duration,
        "language": result.language,
        "transcript_source": result.source,
        "media_file": None,
    }

    return _emit_outputs(args, meta, transcript_data, summary_text, output_dir)


def _process_generic_url(args, url, output_dir):
    """Non-YouTube path: yt-dlp downloads media, Whisper transcribes the local file."""
    if args.transcript_method == "youtube_api":
        raise VideoError(
            "--transcript-method youtube_api only supports YouTube URLs.\n"
            "Use --transcript-method whisper (or omit the flag) for non-YouTube sources."
        )

    print(f"Fetching metadata via yt-dlp for {url}...")
    try:
        meta = fetch_metadata(url)
    except RuntimeError as e:
        raise VideoError(str(e))
    title = meta["title"]
    uploader = meta["uploader"]
    duration = meta["duration_sec"]
    source_id = meta["source_id"]
    print(f"  Title: {title}")
    print(f"  Uploader: {uploader}")
    print(f"  Extractor: {meta['extractor']}")
    if duration:
        print(f"  Duration: {format_timestamp(duration)}")

    media_type = "video" if args.media_type == "video" else "audio"
    # Watch-mode flows pass --media-type video. Force keep_media in that case so
    # build-html can find the mp4 next to the JSON. Classic flows default to
    # cleanup-after-done.
    keep_media = bool(args.keep_media) or media_type == "video"

    download_dir = output_dir if keep_media else tempfile.mkdtemp(prefix="ytint_")

    slug = safe_slug(title, uploader)
    media_base = os.path.join(download_dir, slug)

    print(f"Downloading {media_type} via yt-dlp...")
    try:
        media_path = download_media(
            url, media_base, media_type=media_type,
            cookies_from_browser=args.cookies_from_browser,
        )
    except RuntimeError as e:
        raise VideoError(str(e))
    print(f"  Media:  {media_path}")

    # transcribe_file() does not download, so keep_media/output_dir on the
    # provider are unused here. Caller owns media_path lifecycle.
    print(f"Transcribing with Whisper ({args.whisper_model})...")
    provider = create_provider(
        method="whisper",
        whisper_model=args.whisper_model,
        whisper_device=args.whisper_device,
        request_delay=args.request_delay,
    )
    try:
        result = provider.transcribe_file(media_path, language=args.language)
        print(f"  Got {len(result.segments)} segments (lang: {result.language})")

        transcript_data = _segments_to_transcript_data(result.segments)
        summary_text = _maybe_generate_summary(args, result.segments)

        media_file_rel = os.path.basename(media_path) if keep_media else None
        full_meta = {
            "source_type": "generic",
            "source_id": source_id,
            "source_url": url,
            "title": title,
            "channel": uploader,
            "duration_seconds": duration,
            "language": result.language,
            "transcript_source": result.source,
            "extractor": meta["extractor"],
            "media_file": media_file_rel,
        }

        return _emit_outputs(args, full_meta, transcript_data, summary_text, output_dir)

    finally:
        if not keep_media and os.path.isdir(download_dir) and download_dir != output_dir:
            shutil.rmtree(download_dir, ignore_errors=True)


def _segments_to_transcript_data(segments):
    """Convert provider segments to the transcript_data list shape used by outputs."""
    out = []
    for seg in segments:
        out.append({
            "timestamp_seconds": int(seg.start),
            "timestamp_formatted": format_timestamp(seg.start),
            "text": seg.text,
            "screenshot_path": None,
        })
    return out


def _attach_screenshots(args, video_id, duration, transcript_data, output_dir):
    """YouTube-only screenshot capture; assigns nearest screenshot to each segment."""
    if not (args.screenshots and duration):
        return
    print(f"Capturing screenshots every {args.screenshot_interval}s...")
    from screenshot import capture_screenshots_batch

    screenshots_dir = os.path.join(output_dir, "screenshots")
    timestamps = list(range(0, duration, args.screenshot_interval))
    screenshot_paths = capture_screenshots_batch(video_id, timestamps, screenshots_dir)
    captured = sum(1 for p in screenshot_paths if p is not None)
    print(f"  Captured {captured}/{len(timestamps)} screenshots")

    for seg_data in transcript_data:
        seg_seconds = seg_data["timestamp_seconds"]
        best_path = None
        best_dist = float("inf")
        for ts, path in zip(timestamps, screenshot_paths):
            if path is not None:
                dist = abs(seg_seconds - ts)
                if dist < best_dist and dist <= args.screenshot_interval:
                    best_dist = dist
                    best_path = path
        seg_data["screenshot_path"] = best_path


def _maybe_generate_summary(args, segments):
    """Call the AI summary helper if --ai-url is set and --no-summary is not."""
    if args.no_summary or not args.ai_url:
        return None
    print(f"Generating AI summary (model: {args.ai_model or 'auto-detect'})...")
    from ai_summary import generate_summary

    prompt = _load_prompt(args.ai_prompt)
    full_text = " ".join(seg.text for seg in segments)
    summary_text = generate_summary(
        text=full_text,
        api_url=args.ai_url,
        model=args.ai_model,
        prompt_template=prompt,
        batch_size=args.batch_size,
        max_tokens=args.max_tokens,
        api_key=args.ai_key,
    )
    print(f"  Summary generated ({len(summary_text)} chars)")
    return summary_text


def _emit_outputs(args, meta, transcript_data, summary_text, output_dir):
    """Write all requested output formats. Returns list of generated paths."""
    output_formats = [f.strip() for f in args.format.split(",")]
    if "all" in output_formats:
        output_formats = ["pdf", "md", "txt", "json"]

    generated = []
    for fmt in output_formats:
        path = _generate_output(fmt, meta, transcript_data, summary_text,
                                output_dir, args.screenshots, args.content)
        if path:
            generated.append(path)
            print(f"  Generated: {path}")

    print(f"\nDone! {len(generated)} file(s) generated in {output_dir}")
    return generated


def _run_batch(args, urls, process=None):
    """Process `urls` BATCH_WORKERS at a time; return one result per URL, in order.

    A failing video is recorded and does not stop the others. Output from the
    two workers interleaves, so every line that matters names its URL.
    """
    process = process or process_single_video

    def one(index, url):
        video_args = argparse.Namespace(**vars(args))
        video_args.url = url
        print(f"\n--- Video {index + 1}/{len(urls)}: {url} ---")
        try:
            return {"url": url, "files": process(video_args), "status": "success"}
        except Exception as e:
            print(f"  ERROR ({url}): {e}", file=sys.stderr)
            return {"url": url, "files": [], "status": f"error: {e}"}

    try:
        with ThreadPoolExecutor(BATCH_WORKERS) as pool:
            results = list(pool.map(one, range(len(urls)), urls))
    finally:
        # Once per batch, not per video: every video shares the one model.
        release_models()

    success = sum(1 for r in results if r["status"] == "success")
    print(f"\n=== Batch complete: {success}/{len(results)} videos processed ===")
    for r in results:
        if r["status"] != "success":
            print(f"  FAILED {r['url']}: {r['status']}", file=sys.stderr)
    return results


def process_batch(args):
    """Process every URL given on the command line and in --urls-file."""
    urls = list(args.urls)
    if args.urls_file:
        with open(args.urls_file, encoding="utf-8") as f:
            urls += [line.strip() for line in f
                     if line.strip() and not line.strip().startswith("#")]
    if not urls:
        print("ERROR: no URLs given", file=sys.stderr)
        sys.exit(1)
    results = _run_batch(args, urls)
    if any(r["status"] != "success" for r in results):
        sys.exit(1)
    return results


def process_playlist(args):
    """Process a YouTube playlist through the batch runner."""
    url = args.url
    playlist_id = get_playlist_id(url)
    if not playlist_id:
        print(f"ERROR: Invalid playlist URL: {url}", file=sys.stderr)
        sys.exit(1)

    print(f"Fetching playlist info for {playlist_id}...")
    info = get_playlist_info(playlist_id)
    print(f"  Title: {info['title']}")
    print(f"  Videos: {info['video_count']}")

    videos = info['videos']
    if args.video_limit and args.video_limit > 0:
        videos = videos[:args.video_limit]
        print(f"  Processing first {len(videos)} videos")

    results = _run_batch(args, [video['url'] for video in videos])
    if any(r["status"] != "success" for r in results):
        sys.exit(1)
    return results


def show_info(args):
    """Show video or playlist information for any yt-dlp-supported URL."""
    url = args.url

    if detect_source(url) == "youtube" and is_playlist_url(url):
        playlist_id = get_playlist_id(url)
        info = get_playlist_info(playlist_id)
        print(json.dumps(info, indent=2, ensure_ascii=False))
        return

    info = fetch_metadata(url)
    info["url"] = url
    if info.get("duration_sec"):
        info["duration_formatted"] = format_timestamp(info["duration_sec"])
    print(json.dumps(info, indent=2, ensure_ascii=False))


def _load_prompt(prompt_file=None):
    """Load AI prompt from file or use default."""
    if prompt_file and os.path.exists(prompt_file):
        with open(prompt_file, 'r', encoding='utf-8') as f:
            return f.read().strip()

    # Default prompt from templates
    default_path = os.path.join(SCRIPTS_DIR, '..', 'templates', 'default_prompt.txt')
    if os.path.exists(default_path):
        with open(default_path, 'r', encoding='utf-8') as f:
            return f.read().strip()

    return "Summarize the following video transcript comprehensively."


def _generate_output(fmt, meta, transcript_data, summary, output_dir, include_screenshots, content_type):
    """Generate one output file. `meta` is the source-aware metadata dict."""
    title = meta["title"]
    channel = meta.get("channel")
    filename_base = generate_author_title_filename(title, channel, extension=fmt)
    output_path = os.path.join(output_dir, filename_base)

    if fmt == "pdf":
        from pdf_generator import create_professional_pdf

        t_data = transcript_data if content_type in ("both", "transcript") else []
        s_text = summary if content_type in ("both", "summary") else None

        return create_professional_pdf(
            video_id=meta.get("source_id") or "",
            title=title,
            transcript=t_data,
            summary=s_text,
            output_path=output_path,
            include_screenshots=include_screenshots,
            include_clickable_links=(meta.get("source_type") == "youtube"),
            channel_name=channel,
        )

    if fmt == "md":
        return _generate_markdown(meta, transcript_data, summary, output_path, content_type)

    if fmt == "txt":
        return _generate_txt(meta, transcript_data, summary, output_path, content_type)

    if fmt == "json":
        return _generate_json(meta, transcript_data, summary, output_path)

    print(f"  WARNING: Unknown format '{fmt}', skipping", file=sys.stderr)
    return None


def _generate_markdown(meta, transcript_data, summary, output_path, content_type):
    """Generate Markdown output. YouTube sources get clickable timestamp links."""
    title = meta["title"]
    channel = meta.get("channel")
    source_url = meta["source_url"]
    is_youtube = meta.get("source_type") == "youtube"
    source_id = meta.get("source_id") or ""

    lines = [f"# {title}", ""]
    if channel:
        lines.append(f"**Channel:** {channel}")
    lines.append(f"**Video:** {source_url}")
    lines.append("")

    if summary and content_type in ("both", "summary"):
        lines += ["## Summary", "", summary, ""]

    if transcript_data and content_type in ("both", "transcript"):
        lines += ["## Transcript", ""]
        for entry in transcript_data:
            ts = entry["timestamp_formatted"]
            text = entry["text"]
            if is_youtube and source_id:
                seconds = entry["timestamp_seconds"]
                link = f"https://www.youtube.com/watch?v={source_id}&t={seconds}s"
                lines.append(f"[{ts}]({link}) {text}")
            else:
                lines.append(f"[{ts}] {text}")
            lines.append("")

    with open(output_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    return output_path


def _generate_txt(meta, transcript_data, summary, output_path, content_type):
    """Generate plain text output."""
    title = meta["title"]
    source_url = meta["source_url"]

    lines = [title, "=" * len(title), f"Video: {source_url}", ""]

    if summary and content_type in ("both", "summary"):
        lines += ["SUMMARY", "-" * 40, summary, ""]

    if transcript_data and content_type in ("both", "transcript"):
        lines += ["TRANSCRIPT", "-" * 40]
        for entry in transcript_data:
            lines.append(f"[{entry['timestamp_formatted']}] {entry['text']}")
        lines.append("")

    with open(output_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    return output_path


def _generate_json(meta, transcript_data, summary, output_path):
    """Generate JSON output. Carries source_type/url/id/media_file for build-html routing."""
    data = {
        "source_type": meta.get("source_type", "youtube"),
        "source_id": meta.get("source_id"),
        "source_url": meta["source_url"],
        "title": meta["title"],
        "channel": meta.get("channel"),
        "duration_seconds": meta.get("duration_seconds"),
        "language": meta.get("language"),
        "transcript_source": meta.get("transcript_source"),
        "media_file": meta.get("media_file"),
        "transcript": [
            {
                "timestamp_seconds": e["timestamp_seconds"],
                "timestamp_formatted": e["timestamp_formatted"],
                "text": e["text"],
            }
            for e in transcript_data
        ],
        "summary": summary,
    }
    # Back-compat: existing watch_template.html and build-html lookups expect video_id.
    if meta.get("source_type") == "youtube":
        data["video_id"] = meta.get("source_id")
        data["url"] = meta["source_url"]
    if meta.get("extractor"):
        data["extractor"] = meta["extractor"]

    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    return output_path


def build_html_cmd(args):
    """Build interactive HTML from an existing transcript JSON.

    Reads the JSON produced by `process --format json` (so the transcript fetch
    is paid only once for the whole watch flow), optionally reads a summary
    JSON from stdin or a file, renders templates/watch_template.html, and
    optionally auto-starts a detached http.server + opens the browser.
    """
    from html_generator import create_interactive_html

    json_path = os.path.abspath(args.json_path)
    if not os.path.isfile(json_path):
        print(f"ERROR: JSON file not found: {json_path}", file=sys.stderr)
        sys.exit(1)

    with open(json_path, 'r', encoding='utf-8') as f:
        try:
            doc = json.load(f)
        except json.JSONDecodeError as e:
            print(f"ERROR: Invalid JSON: {e}", file=sys.stderr)
            sys.exit(1)

    video_id = doc.get('video_id')
    title = doc.get('title') or 'Untitled'
    channel = doc.get('channel') or None
    transcript = doc.get('transcript') or []
    duration_sec = doc.get('duration_seconds')
    source_type = doc.get('source_type') or 'youtube'
    source_url = doc.get('source_url') or doc.get('url') or ''
    media_file_rel = doc.get('media_file')

    summary = None
    if args.summary_stdin:
        raw = sys.stdin.read().strip()
        if raw:
            try:
                summary = json.loads(raw)
            except json.JSONDecodeError as e:
                print(f"ERROR: --summary-stdin is not valid JSON: {e}", file=sys.stderr)
                sys.exit(1)
    elif args.summary_file:
        sf = os.path.abspath(args.summary_file)
        if not os.path.isfile(sf):
            print(f"ERROR: --summary-file not found: {sf}", file=sys.stderr)
            sys.exit(1)
        with open(sf, 'r', encoding='utf-8') as f:
            try:
                summary = json.load(f)
            except json.JSONDecodeError as e:
                print(f"ERROR: --summary-file is not valid JSON: {e}", file=sys.stderr)
                sys.exit(1)

    output_dir = os.path.abspath(args.output_dir) if args.output_dir else os.path.dirname(json_path)
    os.makedirs(output_dir, exist_ok=True)

    filename = generate_author_title_filename(title, channel, extension='html')
    output_path = os.path.join(output_dir, filename)

    language = args.language or doc.get('language') or 'en'

    media_files_to_register = []
    if source_type == "generic":
        if not media_file_rel:
            print(
                "ERROR: source_type='generic' JSON has no 'media_file'.\n"
                "Re-run `process` with --media-type video --keep-media before build-html.",
                file=sys.stderr,
            )
            sys.exit(1)
        # Resolve media_file relative to the JSON's own directory; copy or
        # require it to live next to the HTML so the relative <video src> works.
        json_dir = os.path.dirname(json_path)
        media_abs_src = os.path.join(json_dir, media_file_rel)
        if not os.path.isfile(media_abs_src):
            print(f"ERROR: media file not found at {media_abs_src}", file=sys.stderr)
            sys.exit(1)
        media_abs_dst = os.path.join(output_dir, os.path.basename(media_file_rel))
        if os.path.abspath(media_abs_src) != os.path.abspath(media_abs_dst):
            shutil.copyfile(media_abs_src, media_abs_dst)
        media_files_to_register.append(media_abs_dst)
        media_src_for_html = os.path.basename(media_file_rel)
    else:
        media_src_for_html = None

    print(f"Building HTML from {json_path}...")
    html_path = create_interactive_html(
        video_id=video_id,
        title=title,
        channel=channel,
        duration_sec=duration_sec,
        transcript=transcript,
        summary=summary,
        output_path=output_path,
        language=language,
        source_type=source_type,
        source_url=source_url,
        media_src=media_src_for_html,
    )
    print(f"  HTML:   {html_path}")

    if not args.serve:
        return

    _serve_html(html_path, args.port, media_files=media_files_to_register)


def _serve_html(html_path, preferred_port=None, media_files=None):
    """Spawn a detached http.server in the HTML's directory, open the browser,
    and register the server for later --stop. media_files (list of abs paths)
    is recorded so serve --stop can delete them when the user is done."""
    from server_manager import (
        find_free_port, spawn_detached_server, register, open_in_browser,
    )

    html_path = os.path.abspath(html_path)
    if not os.path.isfile(html_path):
        print(f"ERROR: HTML file not found: {html_path}", file=sys.stderr)
        sys.exit(1)

    root = os.path.dirname(html_path)
    port = find_free_port(preferred_port)
    if port is None:
        print(
            "  WARNING: no free port in 8767-8799; opening file:// directly "
            "(sync features will be disabled).",
            file=sys.stderr,
        )
        open_in_browser('file:///' + html_path.replace('\\', '/'))
        return

    try:
        pid = spawn_detached_server(Path(root), port)
    except RuntimeError as e:
        print(f"  WARNING: server failed to start: {e}", file=sys.stderr)
        open_in_browser('file:///' + html_path.replace('\\', '/'))
        return

    register(pid, port, root, html_path, media_files=media_files or [])
    url = f"http://localhost:{port}/{os.path.basename(html_path)}"
    print(f"  Serve:  {url}")
    print(f"  PID:    {pid}    (yti.cmd serve --stop  to kill)")
    if media_files:
        for mf in media_files:
            print(f"  Media:  {mf}   (deleted on serve --stop)")
    open_in_browser(url)


def paste_cmd(args):
    """Launch the self-service paste-a-link page.

    Copies templates/paste_template.html into the output directory as
    paste.html, then spawns the API server (api_server.py, NOT plain
    http.server, because the paste page calls /api/transcript at runtime to
    fetch transcripts that the browser cannot reach itself due to CORS).
    """
    output_dir = os.path.abspath(args.output_dir) if args.output_dir else os.getcwd()
    os.makedirs(output_dir, exist_ok=True)

    template_path = os.path.join(SCRIPTS_DIR, '..', 'templates', 'paste_template.html')
    if not os.path.isfile(template_path):
        print(f"ERROR: paste_template.html not found at {template_path}", file=sys.stderr)
        sys.exit(1)

    target_path = os.path.join(output_dir, 'paste.html')
    shutil.copyfile(template_path, target_path)
    print(f"  HTML:   {target_path}")

    if args.no_serve:
        print("  (--no-serve given; start the API server with `yti.cmd paste --output-dir <dir>`)")
        return

    _serve_paste(target_path, args.port)


def _serve_paste(html_path, preferred_port=None):
    """Start the API server (api_server.py) and open the paste page."""
    from server_manager import (
        find_free_port, spawn_detached_api_server, register, open_in_browser,
    )

    html_path = os.path.abspath(html_path)
    if not os.path.isfile(html_path):
        print(f"ERROR: HTML file not found: {html_path}", file=sys.stderr)
        sys.exit(1)

    root = os.path.dirname(html_path)
    port = find_free_port(preferred_port)
    if port is None:
        print(
            "  WARNING: no free port in 8767-8799; opening file:// (paste API will not work).",
            file=sys.stderr,
        )
        open_in_browser('file:///' + html_path.replace('\\', '/'))
        return

    try:
        pid = spawn_detached_api_server(Path(root), port)
    except RuntimeError as e:
        print(f"  ERROR: API server failed to start: {e}", file=sys.stderr)
        return

    register(pid, port, root, html_path)
    url = f"http://localhost:{port}/{os.path.basename(html_path)}"
    print(f"  Serve:  {url}")
    print(f"  PID:    {pid}    (yti.cmd serve --stop  to kill)")
    print(f"  API:    http://localhost:{port}/api/transcript?url=<youtube>&lang=en")
    open_in_browser(url)


def serve_cmd(args):
    """Standalone server lifecycle: serve, list, or stop."""
    from server_manager import list_servers, stop_all

    if args.stop:
        n = stop_all()
        print(f"Stopped {n} server(s).")
        return

    if args.list:
        entries = list_servers()
        if not entries:
            print("No active yt-intelligence servers.")
            return
        for e in entries:
            print(
                f"  PID {e.get('pid')}  port {e.get('port')}  "
                f"root {e.get('root')}  html {e.get('html_path')}"
            )
        return

    if not args.html_path:
        print("ERROR: provide an HTML path, or use --list / --stop", file=sys.stderr)
        sys.exit(1)

    _serve_html(args.html_path, args.port)


_RESOLUTION_HEIGHTS = {'360': 360, '480': 480, '720': 720, '1080': 1080, 'best': 4320}

_SAFESLUG_FORBIDDEN = re.compile(r'[^A-Za-z0-9._-]+')


def sanitize_slug(slug: str, max_length: int = 60) -> str:
    """Pure helper: reduce a slug to only [A-Za-z0-9._-].

    Replaces every other char (including spaces) with '_', collapses repeated
    '_', trims surrounding '_'/'.', and caps length. Guarantees a non-empty
    result so the served filename is always valid.
    """
    cleaned = _SAFESLUG_FORBIDDEN.sub('_', slug or '')
    cleaned = re.sub(r'_+', '_', cleaned)
    cleaned = cleaned.strip('_.')[:max_length].strip('_.')
    return cleaned or 'video'


def build_download_filename(title, uploader, ext='mp4'):
    """Pure helper: build a served media filename '<safeslug>-<token>.<ext>'.

    token = secrets.token_hex(4) (8 lowercase hex chars). ext is 'mp4' for muxed
    video or 'mp3' for audio-only. The result always matches the dashboard regex
    /^[A-Za-z0-9._-]+\\.(mp4|mkv|webm|mp3|m4a)$/.
    """
    safeslug = sanitize_slug(safe_slug(title, uploader))
    token = secrets.token_hex(4)
    return f"{safeslug}-{token}.{ext}"


def download_cmd(args):
    """Implement the `download` subcommand: a muxed video file at any resolution,
    an audio-only mp3 (--audio), or an opt-in temporary CDN link (--instant-link).
    Video and audio both land in the shared DOWNLOADS/ dir and are served over /dl."""
    audio = getattr(args, 'audio', False)
    instant_link = getattr(args, 'instant_link', False)
    native = getattr(args, 'native', False)

    if native and not audio:
        print('ERROR: --native only applies to --audio; add --audio.', file=sys.stderr)
        sys.exit(1)

    # The instant CDN link is a single muxed video stream; there is no audio-only
    # equivalent, so the combination is rejected before any network call.
    if instant_link and audio:
        print(
            'ERROR: --instant-link and --audio are mutually exclusive; the instant '
            'link is a muxed video stream. Drop one of the two flags.',
            file=sys.stderr,
        )
        sys.exit(1)

    meta = fetch_metadata(args.url)
    title = meta.get('title') or 'Untitled'
    uploader = meta.get('uploader') or 'Unknown'

    if instant_link:
        direct = get_direct_url(args.url, args.cookies_from_browser)
        print('--- instant direct link (360p, video + audio) ---')
        print(f'link:    {direct}')
        print('note:    plays video and audio in a phone browser; expires in ~6h')
        return

    base_url = args.public_base_url or os.environ.get('PUBLIC_BASE_URL')
    if not base_url:
        print(
            'ERROR: PUBLIC_BASE_URL not set; set it in E:/ExSecAI-Data/.env '
            'or pass --public-base-url',
            file=sys.stderr,
        )
        sys.exit(1)

    if not shutil.which('ffmpeg'):
        print(
            'ERROR: ffmpeg not found; audio extraction and 480p+ merges both need '
            'ffmpeg. Install ffmpeg and ensure it is on PATH.',
            file=sys.stderr,
        )
        sys.exit(1)

    output_dir = (
        args.output_dir
        or os.environ.get('EXSECAI_DOWNLOADS_DIR')
        or 'E:/ExSecAI-Data/DOWNLOADS'
    )
    os.makedirs(output_dir, exist_ok=True)

    audio_info = None
    if audio and native:
        filename = build_download_filename(title, uploader, ext='webm')
        output_path_base = os.path.join(output_dir, filename[:-len('.webm')])
        media_path = download_media(
            args.url,
            output_path_base,
            media_type='audio',
            native=True,
            cookies_from_browser=args.cookies_from_browser,
        )
        kind = 'native audio'
        audio_info = describe_audio(media_path)
    elif audio:
        filename = build_download_filename(title, uploader, ext='mp3')
        output_path_base = os.path.join(output_dir, filename[:-len('.mp3')])
        media_path = download_media(
            args.url,
            output_path_base,
            media_type='audio',
            audio_format='mp3',
            cookies_from_browser=args.cookies_from_browser,
        )
        kind = 'mp3 audio'
    else:
        max_height = _RESOLUTION_HEIGHTS[args.resolution]
        filename = build_download_filename(title, uploader)
        output_path_base = os.path.join(output_dir, filename[:-len('.mp4')])
        media_path = download_media(
            args.url,
            output_path_base,
            media_type='video',
            max_height=max_height,
            cookies_from_browser=args.cookies_from_browser,
        )
        kind = 'muxed mp4'

    # Build the link from the ACTUAL written file: mux usually yields .mp4 but
    # incompatible codecs can leave .mkv/.webm, and audio yields .mp3. The served
    # name must match the real file or the link 404s and the sweep misses it.
    # Basename stays within [A-Za-z0-9._-].
    served_name = os.path.basename(media_path)
    size_mb = os.path.getsize(media_path) / (1024 * 1024)
    link = f"{base_url.rstrip('/')}/dl/{served_name}"
    delete_link = link + '/del'

    # Sidecar metadata so the dashboard YouTube page can match this file back to
    # its source video (a "Downloaded" badge on the exact card), for downloads
    # from the page button OR this skill. Best-effort: the file is already linked,
    # so a sidecar failure warns but does not fail the download.
    try:
        sidecar = {
            'videoId': meta.get('source_id') or None,
            'url': args.url,
            'title': title,
            'uploader': uploader,
            'resolution': None if audio else args.resolution,
        }
        with open(os.path.join(output_dir, served_name + '.json'), 'w', encoding='utf-8') as f:
            json.dump(sidecar, f)
    except OSError as err:
        print(f'WARNING: could not write download sidecar: {err}', file=sys.stderr)

    print(f'--- download link ({kind}, resumable self-hosted) ---')
    print(f'link:    {link}')
    print(f'delete:  {delete_link}')
    print(f'size:    {size_mb:.1f} MB')
    if audio_info:
        print(f'stream:  {audio_info}')
    print('expires: 30d')


def main():
    parser = argparse.ArgumentParser(
        prog='transcriptai',
        description='yt-intelligence: YouTube Content Intelligence CLI',
    )
    parser.add_argument('--verbose', '-v', action='store_true', help='Enable verbose logging')

    subparsers = parser.add_subparsers(dest='command', help='Command to run')

    # -- process command --
    process_parser = subparsers.add_parser('process', help='Process a single YouTube video')
    process_parser.add_argument('url', help='YouTube video URL')
    _add_common_args(process_parser)

    # -- playlist command --
    playlist_parser = subparsers.add_parser('playlist', help='Process a YouTube playlist')
    playlist_parser.add_argument('url', help='YouTube playlist URL')
    playlist_parser.add_argument('--video-limit', type=int, default=0, help='Max videos to process (0=all)')
    _add_common_args(playlist_parser)
    playlist_parser.set_defaults(transcript_method='whisper')  # same reason as batch

    # -- batch command --
    batch_parser = subparsers.add_parser(
        'batch', help=f'Process many video URLs, {BATCH_WORKERS} at a time')
    batch_parser.add_argument('urls', nargs='*', help='Video URLs (any supported source)')
    batch_parser.add_argument('--urls-file', default=None,
                              help='Text file with one URL per line (# comments allowed)')
    _add_common_args(batch_parser)
    # Audio + Whisper by default: captions are spaced 120 s apart, while GPU
    # Whisper does a 20-min video in ~40 s. --transcript-method still wins.
    batch_parser.set_defaults(transcript_method='whisper')

    # -- info command --
    info_parser = subparsers.add_parser('info', help='Show video/playlist info')
    info_parser.add_argument('url', help='YouTube URL')

    # -- build-html command (watch / read modes) --
    build_parser = subparsers.add_parser(
        'build-html',
        help='Build interactive HTML viewer from existing transcript JSON',
    )
    build_parser.add_argument('json_path',
                              help='Path to transcript JSON (from `process --format json`)')
    build_parser.add_argument('--summary-file', default=None,
                              help='Path to summary JSON (DATA.summary schema). Omit for read mode.')
    build_parser.add_argument('--summary-stdin', action='store_true',
                              help='Read summary JSON from stdin (preferred for agent flow)')
    build_parser.add_argument('--output-dir', default=None,
                              help='Output directory (default: same dir as <json_path>)')
    build_parser.add_argument('--serve', dest='serve', action='store_true', default=True,
                              help='(default) Auto-start http.server and open browser')
    build_parser.add_argument('--no-serve', dest='serve', action='store_false',
                              help='Skip server / browser open; just write the HTML')
    build_parser.add_argument('--port', type=int, default=None,
                              help='Specific port (default: first free in 8767-8799)')
    build_parser.add_argument('--language', default=None,
                              help='Language code shown in dropdown (default: derive from JSON or "en")')

    # -- paste command (self-service paste-a-link page) --
    paste_parser = subparsers.add_parser(
        'paste',
        help='Launch the self-service paste-a-link page (open and let user paste any URL)',
    )
    paste_parser.add_argument('--output-dir', default=None,
                              help='Where to write paste.html (default: current directory)')
    paste_parser.add_argument('--port', type=int, default=None,
                              help='Specific port (default: first free in 8767-8799)')
    paste_parser.add_argument('--no-serve', action='store_true',
                              help='Just write paste.html, do not start API server')

    # -- serve command (standalone server lifecycle) --
    serve_parser = subparsers.add_parser(
        'serve',
        help='Serve / list / stop local http.server instances for generated HTML',
    )
    serve_parser.add_argument('html_path', nargs='?',
                              help='HTML file to serve (omit with --list / --stop)')
    serve_parser.add_argument('--stop', action='store_true',
                              help='Stop all servers registered by this skill')
    serve_parser.add_argument('--list', action='store_true',
                              help='List active servers')
    serve_parser.add_argument('--port', type=int, default=None,
                              help='Specific port (default: first free in 8767-8799)')

    # -- download command (download-link feature for offline mobile) --
    download_parser = subparsers.add_parser(
        'download',
        help='Get a download link for a video (self-hosted muxed file at any resolution)',
    )
    download_parser.add_argument('url', help='Video URL')
    download_parser.add_argument('--resolution', default='480',
                                 choices=['360', '480', '720', '1080', 'best'],
                                 help='Target resolution (default: 480)')
    download_parser.add_argument('--audio', action='store_true',
                                 help='Extract audio only as an mp3 (ignores --resolution)')
    download_parser.add_argument('--native', action='store_true',
                                 help='With --audio: keep the best audio stream as delivered '
                                      '(Opus .webm on YouTube), no mp3 re-encode. For music '
                                      'work such as stem separation. Fails if refused.')
    download_parser.add_argument('--instant-link', action='store_true',
                                 help='Print a temporary 360p CDN link instead of downloading '
                                      'anything (expires in ~6h, no PUBLIC_BASE_URL or ffmpeg '
                                      'needed, never appears on /dl). Not usable with --audio.')
    download_parser.add_argument('--output-dir', default=None,
                                 help='Directory for muxed downloads (default: $EXSECAI_DOWNLOADS_DIR '
                                      'or E:/ExSecAI-Data/DOWNLOADS)')
    download_parser.add_argument('--cookies-from-browser', default=None,
                                 help='Browser to pull cookies from (e.g. chrome), for gated videos')
    download_parser.add_argument('--public-base-url', default=None,
                                 help='Base URL for served links (overrides PUBLIC_BASE_URL env)')

    args = parser.parse_args()

    if not args.command:
        parser.print_help()
        sys.exit(1)

    setup_logging(args.verbose)

    if args.command == 'process':
        try:
            process_single_video(args)
        except VideoError as e:
            print(f"ERROR: {e}", file=sys.stderr)
            sys.exit(1)
    elif args.command == 'playlist':
        process_playlist(args)
    elif args.command == 'batch':
        process_batch(args)
    elif args.command == 'info':
        show_info(args)
    elif args.command == 'build-html':
        build_html_cmd(args)
    elif args.command == 'paste':
        paste_cmd(args)
    elif args.command == 'serve':
        serve_cmd(args)
    elif args.command == 'download':
        download_cmd(args)


def _add_common_args(parser):
    """Add common arguments to a subparser."""
    # Output options
    parser.add_argument('--output-dir', default='./output', help='Output directory (default: ./output)')
    parser.add_argument('--format', default='pdf', help='Output format: pdf,md,txt,json,all (default: pdf)')
    parser.add_argument('--content', default='both', choices=['both', 'transcript', 'summary'],
                       help='Content to include (default: both)')

    # Screenshot options
    parser.add_argument('--screenshots', action='store_true', help='Enable screenshot capture')
    parser.add_argument('--screenshot-interval', type=int, default=30,
                       help='Seconds between screenshots (default: 30)')

    # Transcript options
    parser.add_argument('--language', default='en', help='Transcript language code (default: en)')
    parser.add_argument('--transcript-method', default='auto',
                       choices=['auto', 'youtube_api', 'whisper'],
                       help='Transcript provider (default: auto -> youtube_api for YouTube, '
                            'whisper for non-YouTube)')
    parser.add_argument('--whisper-model', default='base', help='Whisper model (default: base)')
    parser.add_argument('--whisper-device', default='auto', help='Whisper device (default: auto)')
    parser.add_argument('--keep-media', action='store_true',
                        help='Keep downloaded audio/video files after outputs are written '
                             '(default: delete)')
    parser.add_argument('--media-type', default='auto', choices=['auto', 'audio', 'video'],
                        help='What yt-dlp downloads for non-YouTube sources: '
                             '"audio" (default, fastest), "video" (mp4 for watch mode), '
                             '"auto" (audio). No-op for YouTube + youtube_api.')
    parser.add_argument('--request-delay', type=float, default=1.0,
                       help='Seconds before a Whisper download (default: 1.0). '
                            'YouTube transcript fetches always keep a 120 s gap.')
    parser.add_argument('--cookies-from-browser', default=None,
                        help='Browser to pull cookies from (e.g. chrome) for age- or '
                             'member-gated videos. Applies to every yt-dlp download.')

    # AI summary options
    parser.add_argument('--ai-url', default=None, help='OpenAI-compatible API base URL')
    parser.add_argument('--ai-model', default=None, help='AI model name (default: auto-detect)')
    parser.add_argument('--ai-key', default=None, help='API key (optional)')
    parser.add_argument('--ai-prompt', default=None, help='Custom prompt file path')
    parser.add_argument('--batch-size', type=int, default=30000, help='Words per AI batch (default: 30000)')
    parser.add_argument('--max-tokens', type=int, default=4000, help='Max tokens per AI response (default: 4000)')
    parser.add_argument('--no-summary', action='store_true', help='Skip AI summary generation')


if __name__ == '__main__':
    main()
