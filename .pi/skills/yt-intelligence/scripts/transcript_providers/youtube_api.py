"""YouTube API transcript provider using youtube-transcript-api."""
import json
import logging
import os
import sys
import tempfile
import time

from youtube_transcript_api import YouTubeTranscriptApi
from youtube_transcript_api._errors import (
    NoTranscriptFound,
    TranscriptsDisabled,
    VideoUnavailable,
    IpBlocked,
    RequestBlocked,
)

from .base import (
    TranscriptProvider,
    TranscriptResult,
    TranscriptSegment,
    TranscriptError,
)

logger = logging.getLogger(__name__)

# YouTube blocks an IP that fetches captions back to back (seen 2026-10-10:
# captions failed and every run fell through to audio + Whisper). Every
# caption fetch therefore starts at least this long after the previous one.
YOUTUBE_FETCH_GAP_S = 120

# Once YouTube answers "blocked", stop asking for this long. Every caption
# fetch inside the window fails at once, so `auto` goes straight to audio +
# Whisper instead of waiting out a gap only to be refused again.
BLOCK_COOLDOWN_S = 3600

# A fetch waiting for its slot re-checks for a block this often, so a block
# hit by another worker cancels the wait instead of letting it ask again.
BLOCK_POLL_S = 5

# Shared state lives in a file, so the gap and the block hold ACROSS processes
# (parallel agents, a script looping over yti.cmd), not only within a playlist.
STATE_PATH = os.path.join(tempfile.gettempdir(), "yt-intelligence-youtube-state.json")


def _update_state(change):
    """Run change(state) under an exclusive file lock and save the result."""
    with open(STATE_PATH, "a+", encoding="ascii") as f:
        _lock(f)
        try:
            f.seek(0)
            raw = f.read().strip()
            state = json.loads(raw) if raw else {}
            result = change(state)
            f.seek(0)
            f.truncate()
            f.write(json.dumps(state))
            f.flush()
        finally:
            _unlock(f)
    return result


def _reserve_fetch_slot(now: float) -> float:
    """Claim the next fetch slot and return how many seconds to wait for it.

    The slot is written before the caller sleeps, so callers arriving together
    queue up a gap apart instead of all reading the same old slot. Raises
    TranscriptError without claiming a slot while a block is in force.
    """
    def change(state):
        _raise_if_blocked(state, now)
        last = state.get("next_slot")
        slot = now if last is None else max(now, last + YOUTUBE_FETCH_GAP_S)
        state["next_slot"] = slot
        return slot - now
    return _update_state(change)


def _raise_if_blocked(state: dict, now: float) -> None:
    blocked_until = state.get("blocked_until", 0)
    if blocked_until > now:
        raise TranscriptError(
            "YouTube captions blocked until "
            + time.strftime("%H:%M", time.localtime(blocked_until))
            + " (blocked earlier; not asking again until then)"
        )


def _mark_blocked(now: float) -> None:
    def change(state):
        state["blocked_until"] = now + BLOCK_COOLDOWN_S
    _update_state(change)


def _lock(f) -> None:
    if sys.platform == "win32":
        import msvcrt
        f.seek(0)
        msvcrt.locking(f.fileno(), msvcrt.LK_LOCK, 1)
    else:
        import fcntl
        fcntl.flock(f, fcntl.LOCK_EX)


def _unlock(f) -> None:
    if sys.platform == "win32":
        import msvcrt
        f.seek(0)
        msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
    else:
        import fcntl
        fcntl.flock(f, fcntl.LOCK_UN)


def _wait_for_fetch_slot() -> None:
    now = time.time()
    wait = _reserve_fetch_slot(now)
    if wait <= 0:
        return
    logger.info(
        "Waiting %.0fs before the next YouTube transcript fetch "
        "(%ds gap, or YouTube blocks the IP)", wait, YOUTUBE_FETCH_GAP_S,
    )
    deadline = now + wait
    while (remaining := deadline - time.time()) > 0:
        time.sleep(min(remaining, BLOCK_POLL_S))
        _update_state(lambda state: _raise_if_blocked(state, time.time()))


class YouTubeAPIProvider(TranscriptProvider):
    """Transcript provider using YouTube's transcript API."""

    def __init__(self):
        self._api = YouTubeTranscriptApi()

    def get_transcript(
        self,
        video_id: str,
        language: str = "en"
    ) -> TranscriptResult:
        """Get transcript from YouTube API.

        Args:
            video_id: YouTube video ID
            language: Preferred language code

        Returns:
            TranscriptResult with segments and metadata

        Raises:
            TranscriptError: If transcript cannot be obtained
        """
        _wait_for_fetch_slot()
        try:
            # Try to fetch with preferred language
            fetched = self._api.fetch(video_id, languages=[language])
            segments = [
                TranscriptSegment(
                    text=snippet.text,
                    start=snippet.start,
                    duration=snippet.duration
                )
                for snippet in fetched.snippets
            ]

            return TranscriptResult(
                segments=segments,
                source="youtube_api",
                language=fetched.language_code
            )

        except (NoTranscriptFound, TranscriptsDisabled) as e:
            logger.debug(
                "No transcript for language '%s', trying fallback: %s",
                language, e
            )
            return self._fallback_transcript(video_id)

        except (IpBlocked, RequestBlocked) as e:
            raise self._blocked(e)

        except VideoUnavailable:
            raise TranscriptError(f"Video {video_id} is unavailable")

        except Exception as e:
            raise TranscriptError(f"Failed to get transcript: {e}")

    def _blocked(self, e: Exception) -> TranscriptError:
        _mark_blocked(time.time())
        return TranscriptError(
            f"YouTube is blocking requests; captions skipped for "
            f"{BLOCK_COOLDOWN_S // 60} min: {e}"
        )

    def _fallback_transcript(self, video_id: str) -> TranscriptResult:
        """Try to get any available transcript when preferred language fails."""
        try:
            transcript_list = self._api.list(video_id)

            # Manual transcripts first (higher quality)
            for t in transcript_list:
                if not t.is_generated:
                    fetched = t.fetch()
                    segments = [
                        TranscriptSegment(
                            text=snippet.text,
                            start=snippet.start,
                            duration=snippet.duration
                        )
                        for snippet in fetched.snippets
                    ]
                    return TranscriptResult(
                        segments=segments,
                        source="youtube_api",
                        language=fetched.language_code
                    )

            # Fall back to auto-generated
            for t in transcript_list:
                if t.is_generated:
                    fetched = t.fetch()
                    segments = [
                        TranscriptSegment(
                            text=snippet.text,
                            start=snippet.start,
                            duration=snippet.duration
                        )
                        for snippet in fetched.snippets
                    ]
                    return TranscriptResult(
                        segments=segments,
                        source="youtube_api",
                        language=fetched.language_code
                    )

            raise TranscriptError(f"No transcript found for video {video_id}")

        except TranscriptError:
            raise
        except (IpBlocked, RequestBlocked) as e:
            raise self._blocked(e)
        except Exception as e:
            raise TranscriptError(
                f"No transcript available for video {video_id}: {e}"
            )

    def is_available(self) -> bool:
        """YouTube API provider is always available if youtube-transcript-api is installed."""
        try:
            from youtube_transcript_api import YouTubeTranscriptApi  # noqa: F811
            return True
        except ImportError:
            return False
