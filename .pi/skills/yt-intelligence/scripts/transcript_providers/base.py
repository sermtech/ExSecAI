"""Base transcript provider interface."""
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import List, Optional


@dataclass
class TranscriptSegment:
    """Single transcript segment with timing."""
    text: str
    start: float  # seconds
    duration: float


@dataclass
class TranscriptResult:
    """Result from transcript provider."""
    segments: List[TranscriptSegment]
    source: str  # "youtube_api" or "whisper"
    language: str
    model: Optional[str] = None  # Whisper model used, if applicable


class TranscriptError(Exception):
    """Error during transcript retrieval."""
    pass


class TranscriptProvider(ABC):
    """Abstract base class for transcript providers."""

    @abstractmethod
    def get_transcript(
        self,
        video_id: str,
        language: str = "en"
    ) -> TranscriptResult:
        """
        Get transcript for a YouTube video.

        Args:
            video_id: YouTube video ID
            language: Preferred language code

        Returns:
            TranscriptResult with segments and metadata

        Raises:
            TranscriptError: If transcript cannot be obtained
        """
        pass

    @abstractmethod
    def is_available(self) -> bool:
        """Check if this provider is available (dependencies installed)."""
        pass
