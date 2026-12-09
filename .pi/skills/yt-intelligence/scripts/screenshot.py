"""Screenshot capture using yt-dlp + ffmpeg for yt-intelligence skill.

Captures video frames at specific timestamps without Selenium.
Uses yt-dlp to get seekable stream URLs and ffmpeg for frame extraction.
"""
import os
import subprocess
import time
import logging

from media_source import require_current_ytdlp

logger = logging.getLogger(__name__)

# URL cache: {video_id: (url, cached_at_timestamp)}
_video_url_cache = {}
_VIDEO_URL_CACHE_TTL = 3600  # 1 hour


def get_video_stream_url(video_id):
    """
    Get video stream URL with caching.

    YouTube stream URLs are valid for several hours, so we cache them
    to avoid repeated yt-dlp calls when capturing multiple screenshots.

    Args:
        video_id: YouTube video ID

    Returns:
        Video stream URL string, or None on failure
    """
    now = time.time()

    # Check cache
    if video_id in _video_url_cache:
        url, cached_at = _video_url_cache[video_id]
        if now - cached_at < _VIDEO_URL_CACHE_TTL:
            logger.debug("Using cached URL for %s", video_id)
            return url

    logger.debug("Fetching new URL for %s", video_id)

    # Use format that returns direct videoplayback URL, not HLS manifest
    try:
        ytdlp = require_current_ytdlp()
    except RuntimeError as e:
        logger.error("%s", e)
        return None

    ytdlp_cmd = [
        ytdlp,
        '-f', 'bestvideo[height<=720][ext=mp4]/best[height<=720][ext=mp4]/best[ext=mp4]/best',
        '--get-url',
        '--no-playlist',
        f'https://www.youtube.com/watch?v={video_id}'
    ]

    try:
        result = subprocess.run(
            ytdlp_cmd,
            capture_output=True,
            text=True,
            timeout=30,
            encoding='utf-8'
        )

        if result.returncode != 0:
            logger.error("yt-dlp --get-url failed: %s", result.stderr)
            return None

        url = result.stdout.strip()
        if url:
            _video_url_cache[video_id] = (url, now)

        return url

    except FileNotFoundError:
        logger.error("yt-dlp not found. Install with: uv pip install yt-dlp")
        return None
    except subprocess.TimeoutExpired:
        logger.error("Timeout getting video stream URL")
        return None


def capture_screenshot(video_id, timestamp, output_dir):
    """
    Capture screenshot at exact timestamp using yt-dlp + ffmpeg.

    Uses --get-url to get seekable stream URL, then ffmpeg with
    -ss BEFORE -i for fast input seeking.

    Args:
        video_id: YouTube video ID
        timestamp: Timestamp in seconds
        output_dir: Directory to save screenshot

    Returns:
        Path to screenshot PNG file, or None on error
    """
    os.makedirs(output_dir, exist_ok=True)
    output_path = os.path.join(output_dir, f'{video_id}_{int(timestamp)}.png')

    logger.info("Capturing screenshot: video=%s, timestamp=%ss", video_id, timestamp)

    try:
        video_url = get_video_stream_url(video_id)
        if not video_url:
            return None

        # CRITICAL: -ss BEFORE -i enables fast input seeking
        ffmpeg_cmd = [
            'ffmpeg',
            '-ss', str(timestamp),
            '-i', video_url,
            '-frames:v', '1',
            '-q:v', '2',
            '-y',
            output_path
        ]

        result = subprocess.run(
            ffmpeg_cmd,
            capture_output=True,
            text=True,
            timeout=60,
            encoding='utf-8'
        )

        if result.returncode != 0:
            logger.error("ffmpeg failed: %s", result.stderr)
            return None

        if os.path.exists(output_path) and os.path.getsize(output_path) > 0:
            file_size = os.path.getsize(output_path)
            logger.info("Screenshot captured: %s (%s bytes)", output_path, f"{file_size:,}")
            return output_path

        logger.error("Screenshot file not created: %s", output_path)
        return None

    except subprocess.TimeoutExpired:
        logger.error("Timeout capturing screenshot at %ss", timestamp)
        return None
    except FileNotFoundError:
        logger.error("ffmpeg not found. Install ffmpeg and ensure it is on PATH.")
        return None
    except Exception as e:
        logger.error("Error capturing screenshot: %s", e)
        return None


def capture_screenshots_batch(video_id, timestamps, output_dir):
    """
    Capture multiple screenshots efficiently by caching the video URL.

    Args:
        video_id: YouTube video ID
        timestamps: List of timestamps in seconds
        output_dir: Directory to save screenshots

    Returns:
        List of screenshot paths (None for failures)
    """
    os.makedirs(output_dir, exist_ok=True)

    # Get URL once for all screenshots
    video_url = get_video_stream_url(video_id)
    if not video_url:
        return [None] * len(timestamps)

    results = []
    for timestamp in timestamps:
        output_path = os.path.join(output_dir, f'{video_id}_{int(timestamp)}.png')

        try:
            ffmpeg_cmd = [
                'ffmpeg',
                '-ss', str(timestamp),
                '-i', video_url,
                '-frames:v', '1',
                '-q:v', '2',
                '-y',
                output_path
            ]

            result = subprocess.run(
                ffmpeg_cmd,
                capture_output=True,
                text=True,
                timeout=60,
                encoding='utf-8'
            )

            if result.returncode == 0 and os.path.exists(output_path):
                file_size = os.path.getsize(output_path)
                logger.info("Screenshot captured: %s (%s bytes)", output_path, f"{file_size:,}")
                results.append(output_path)
            else:
                logger.error("ffmpeg failed for %ss: %s", timestamp, result.stderr)
                results.append(None)

        except Exception as e:
            logger.error("Error capturing screenshot at %ss: %s", timestamp, e)
            results.append(None)

    return results
