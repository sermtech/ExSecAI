"""Transcript providers for yt-intelligence skill.

Provides factory function and re-exports for transcript provider classes.
"""
import logging
from typing import Optional

from .base import TranscriptProvider, TranscriptResult, TranscriptSegment, TranscriptError
from .youtube_api import YouTubeAPIProvider
from .whisper_provider import WhisperProvider

logger = logging.getLogger(__name__)

__all__ = [
    'TranscriptProvider',
    'TranscriptResult',
    'TranscriptSegment',
    'TranscriptError',
    'YouTubeAPIProvider',
    'WhisperProvider',
    'create_provider',
]


def create_provider(
    method: str = "youtube_api",
    whisper_model: str = "base",
    whisper_device: str = "auto",
    keep_media: bool = False,
    audio_format: str = "mp3",
    audio_quality: int = 5,
    output_dir: Optional[str] = None,
    request_delay: float = 1.0,
    cookies_from_browser: Optional[str] = None,
) -> TranscriptProvider:
    """
    Create a transcript provider based on method.

    Args:
        method: "youtube_api" or "whisper"
        whisper_model: Whisper model name (if method is whisper)
        whisper_device: Device for Whisper ("auto", "cpu", "cuda")
        keep_media: Keep downloaded media files
        audio_format: Audio format for download
        audio_quality: yt-dlp audio quality
        output_dir: Directory for kept media files
        request_delay: Seconds before a Whisper download. YouTube caption
            fetches ignore it and always keep youtube_api.YOUTUBE_FETCH_GAP_S.
        cookies_from_browser: Browser for yt-dlp --cookies-from-browser
            (whisper only; ignored by the YouTube API provider)

    Returns:
        TranscriptProvider instance

    Raises:
        TranscriptError: If requested provider is not available
    """
    if method == "whisper":
        provider = WhisperProvider(
            model=whisper_model,
            device=whisper_device,
            keep_media=keep_media,
            audio_format=audio_format,
            audio_quality=audio_quality,
            output_dir=output_dir,
            request_delay=request_delay,
            cookies_from_browser=cookies_from_browser,
        )
        if not provider.is_available():
            raise TranscriptError(
                "Whisper provider not available. "
                "Install dependencies: uv pip install faster-whisper yt-dlp"
            )
        return provider
    else:
        return YouTubeAPIProvider()
