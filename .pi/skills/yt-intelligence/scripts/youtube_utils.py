"""YouTube URL parsing and metadata utilities for yt-intelligence skill.

Uses yt-dlp for all metadata extraction -- no Selenium dependency.
"""
import re
import subprocess
import json
import logging

from media_source import ytdlp_bin

logger = logging.getLogger(__name__)


def get_video_id(url):
    """Extract video ID from YouTube URL.

    Supports:
        - https://www.youtube.com/watch?v=VIDEO_ID
        - https://youtu.be/VIDEO_ID
        - https://www.youtube.com/embed/VIDEO_ID
    """
    regex = r"(?:v=|\/)([0-9A-Za-z_-]{11}).*"
    match = re.search(regex, url)
    return match.group(1) if match else None


def get_playlist_id(url):
    """Extract playlist ID from YouTube URL."""
    patterns = [
        r'[?&]list=([a-zA-Z0-9_-]+)',
        r'/playlist\?list=([a-zA-Z0-9_-]+)',
    ]
    for pattern in patterns:
        match = re.search(pattern, url)
        if match:
            return match.group(1)
    return None


def is_playlist_url(url):
    """Check if URL is a playlist URL."""
    return 'list=' in url and get_playlist_id(url) is not None


def is_video_url(url):
    """Check if URL is a single video URL."""
    return get_video_id(url) is not None


def get_video_title(video_id):
    """Get video title using yt-dlp.

    Args:
        video_id: YouTube video ID

    Returns:
        Video title string

    Raises:
        RuntimeError: If yt-dlp fails
    """
    url = f"https://www.youtube.com/watch?v={video_id}"
    try:
        result = subprocess.run(
            [ytdlp_bin(), '--get-title', '--no-playlist', url],
            capture_output=True,
            text=True,
            timeout=30,
            encoding='utf-8'
        )
        if result.returncode != 0:
            raise RuntimeError(f"yt-dlp --get-title failed: {result.stderr.strip()}")
        return result.stdout.strip()
    except FileNotFoundError:
        raise RuntimeError("yt-dlp not found. Install with: uv pip install yt-dlp")
    except subprocess.TimeoutExpired:
        raise RuntimeError("Timeout getting video title")


def get_channel_name(video_id):
    """Get channel/uploader name using yt-dlp.

    Args:
        video_id: YouTube video ID

    Returns:
        Channel name string, or None on failure
    """
    url = f"https://www.youtube.com/watch?v={video_id}"
    try:
        result = subprocess.run(
            [ytdlp_bin(), '--print', 'channel', '--no-playlist', url],
            capture_output=True,
            text=True,
            timeout=30,
            encoding='utf-8'
        )
        if result.returncode == 0 and result.stdout.strip():
            return result.stdout.strip()
        return None
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return None


def get_video_duration(video_id):
    """Get video duration in seconds using yt-dlp.

    Args:
        video_id: YouTube video ID

    Returns:
        Duration in seconds (int), or None on failure
    """
    url = f"https://www.youtube.com/watch?v={video_id}"
    try:
        result = subprocess.run(
            [ytdlp_bin(), '--print', 'duration', '--no-playlist', url],
            capture_output=True,
            text=True,
            timeout=30,
            encoding='utf-8'
        )
        if result.returncode == 0 and result.stdout.strip():
            return int(float(result.stdout.strip()))
        return None
    except (FileNotFoundError, subprocess.TimeoutExpired, ValueError):
        return None


def get_playlist_info(playlist_id):
    """Get playlist information and video list using yt-dlp.

    Uses yt-dlp's flat-playlist mode for fast metadata extraction
    without downloading any video content.

    Args:
        playlist_id: YouTube playlist ID

    Returns:
        Dict with playlist_id, title, description, video_count, videos list

    Raises:
        ValueError: If playlist cannot be fetched
    """
    playlist_url = f"https://www.youtube.com/playlist?list={playlist_id}"

    try:
        result = subprocess.run(
            [ytdlp_bin(), '--flat-playlist', '-J', playlist_url],
            capture_output=True,
            text=True,
            timeout=60,
            encoding='utf-8'
        )

        if result.returncode != 0:
            error_msg = result.stderr.strip()
            logger.error("yt-dlp failed: %s", error_msg)
            error_lower = error_msg.lower()
            if 'does not exist' in error_lower:
                raise ValueError("The playlist does not exist or is private")
            if 'private' in error_lower or 'unavailable' in error_lower:
                raise ValueError("The playlist is private or unavailable")
            if '404' in error_msg or 'not found' in error_lower:
                raise ValueError("Playlist not found - check the URL")
            for line in reversed(error_msg.split('\n')):
                if 'ERROR' in line:
                    raise ValueError(line.strip())
            raise ValueError("Failed to fetch playlist")

        data = json.loads(result.stdout)

        if not data or data.get('_type') != 'playlist':
            raise ValueError("Invalid playlist response - may not be a valid playlist")

        videos = []
        entries = data.get('entries', [])
        for i, entry in enumerate(entries):
            if entry is None:
                continue

            video_id = entry.get('id')
            if not video_id:
                continue

            duration_secs = entry.get('duration')
            duration = None
            if duration_secs:
                hours = int(duration_secs // 3600)
                minutes = int((duration_secs % 3600) // 60)
                seconds = int(duration_secs % 60)
                if hours > 0:
                    duration = f"{hours}:{minutes:02d}:{seconds:02d}"
                else:
                    duration = f"{minutes}:{seconds:02d}"

            videos.append({
                'video_id': video_id,
                'title': entry.get('title', f'Video {video_id}'),
                'url': f"https://www.youtube.com/watch?v={video_id}",
                'duration': duration,
                'duration_seconds': duration_secs,
                'position': i + 1,
                'channel': entry.get('uploader') or entry.get('channel')
            })

        return {
            'playlist_id': playlist_id,
            'title': data.get('title', f'Playlist {playlist_id}'),
            'description': data.get('description', ''),
            'video_count': len(videos),
            'videos': videos
        }

    except subprocess.TimeoutExpired:
        raise ValueError("Timeout while fetching playlist - try again")
    except json.JSONDecodeError as e:
        raise ValueError(f"Failed to parse playlist data: {e}")
    except ValueError:
        raise
    except Exception as e:
        raise ValueError(f"Error fetching playlist: {e}")


def format_timestamp(seconds):
    """Format seconds into HH:MM:SS or MM:SS timestamp.

    Args:
        seconds: Time in seconds (int or float)

    Returns:
        Formatted timestamp string
    """
    seconds = int(seconds)
    hours = seconds // 3600
    minutes = (seconds % 3600) // 60
    secs = seconds % 60
    if hours > 0:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes}:{secs:02d}"
