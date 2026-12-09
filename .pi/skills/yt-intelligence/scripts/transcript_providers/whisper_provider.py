"""Whisper transcript provider using yt-dlp + faster-whisper.

Downloading is delegated to media_source.download_media -- the single yt-dlp
entry point shared with the non-YouTube path -- so cookie support and the
yt-dlp version floor apply everywhere rather than on one path only.
"""
import logging
import os
import sys
import tempfile
import shutil
import threading
from concurrent.futures import ThreadPoolExecutor
import time
from typing import Optional, Tuple, List

from media_source import download_media, ytdlp_bin

from .base import (
    TranscriptProvider,
    TranscriptResult,
    TranscriptSegment,
    TranscriptError,
)

logger = logging.getLogger(__name__)

# Measured 2026-10-10 on the GTX 1080 Ti, whisper `small`, int8_float32, one
# 19:47 file: plain 37.4 s. Two files at once on one model: 71.3 s, only 5%
# more throughput, so a process runs ONE transcription on the GPU at a time
# (_GPU_THREAD) and gets its parallelism from overlapping downloads instead.
#
# BatchedInferencePipeline is NOT used although it ran in 14.2 s: it DROPPED
# a 42-word passage of real speech at every setting tried (bs 8/16, word
# timestamps), and with segment timestamps on it was no faster (37.6 s).

# One loaded model per (name, device, compute type) per process, shared by
# every provider and thread: a batch must not load a copy per video.
_MODELS = {}
_MODELS_LOCK = threading.Lock()

# ALL model work -- load, transcribe, release -- runs on this ONE thread. It
# serializes transcriptions, and it is required for release_models: measured
# 2026-10-10, unloading a CUDA model from a different thread than the one that
# transcribed (after the temperature fallback) aborted the process at exit
# (exit 127); unloading on the same thread exited 0.
_GPU_THREAD = ThreadPoolExecutor(1, thread_name_prefix="whisper-gpu")


def _load_pip_cublas() -> None:
    """Load cuBLAS from the nvidia-cublas-cu12 wheel, by full path, on Windows.

    The wheel puts cublas64_12.dll in site-packages/nvidia/cublas/bin, which
    ctranslate2 never searches: measured 2026-10-10, with the wheel installed
    the first encode still died with "Library cublas64_12.dll is not found".
    Once loaded by full path the DLLs are in the process, so ctranslate2's
    later load-by-name (and _cuda_available's probe) resolves to them.

    No wheel installed means nothing to do (CPU-only machine). A wheel that is
    installed but will not load raises: that is a broken install, not a
    reason to drop silently to CPU.
    """
    if sys.platform != "win32":
        return
    try:
        import nvidia.cublas
    except ImportError:
        return
    import ctypes
    bin_dir = os.path.join(os.path.dirname(nvidia.cublas.__file__), "bin")
    # Lt first: cublas64_12.dll depends on it.
    for name in ("cublasLt64_12.dll", "cublas64_12.dll"):
        ctypes.WinDLL(os.path.join(bin_dir, name))


def release_models() -> None:
    """Free every cached model's memory; call once a whole batch is done.

    A CUDA model is UNLOADED (its weights leave the GPU) but not destroyed --
    see _never_destroy. Measured 2026-10-10 on audio that triggered the
    fallback: unloading released 288 of the 470 MB the model took, exit 0;
    the rest is the CUDA context, which only goes away with the process.
    """
    _GPU_THREAD.submit(_release_models_here).result()


def _release_models_here() -> None:
    with _MODELS_LOCK:
        for (name, device, _compute), model in _MODELS.items():
            if device == "cuda":
                model.model.unload_model()
            logger.info("Released Whisper model '%s' (%s)", name, device)
        _MODELS.clear()


def _never_destroy(model) -> None:
    """Keep a CUDA model alive until the process ends; never run its destructor.

    Measured 2026-10-10 (ctranslate2 4.7.1, GTX 1080 Ti): once a transcription
    has used Whisper's temperature fallback (random sampling on the GPU),
    destroying the model aborts the process -- "Fatal Python error: Aborted",
    exit 127 -- AFTER every output is written, so a successful run reports
    failure. It depends on the audio (fallback fires on hard audio only).
    temperature=0 avoids it but drops Whisper's guard against garbled output;
    freeing the model earlier (atexit) aborts the same way. An extra reference
    means teardown never frees it; the OS releases the VRAM at exit (checked:
    back to baseline). Process-wide _MODELS caching keeps this to one per model.
    """
    import ctypes
    ctypes.pythonapi.Py_IncRef(ctypes.py_object(model))


def _to_segments(segments) -> List[TranscriptSegment]:
    return [
        TranscriptSegment(
            text=segment.text.strip(),
            start=segment.start,
            duration=segment.end - segment.start
        )
        for segment in segments
    ]


class WhisperProvider(TranscriptProvider):
    """Transcript provider using local Whisper transcription."""

    # Available models from fastest/smallest to slowest/largest
    MODELS = ["tiny", "base", "small", "medium", "large-v3", "large-v3-turbo"]

    def __init__(
        self,
        model: str = "base",
        device: str = "auto",
        keep_media: bool = False,
        audio_format: str = "mp3",
        audio_quality: int = 5,
        output_dir: Optional[str] = None,
        request_delay: float = 2.0,
        cookies_from_browser: Optional[str] = None,
    ):
        """
        Initialize Whisper provider.

        Args:
            model: Whisper model name (tiny, base, small, medium, large-v3, large-v3-turbo)
            device: Device to use ("auto", "cpu", "cuda")
            keep_media: Whether to keep downloaded media files after transcription
            audio_format: Audio format for download (mp3, m4a, wav)
            audio_quality: yt-dlp audio quality (0=best, 9=worst)
            output_dir: Directory to save kept media files (None = temp)
            request_delay: Seconds to wait before downloading (rate limiting)
            cookies_from_browser: Browser name for yt-dlp --cookies-from-browser
                (e.g. 'chrome'), for age- or member-gated videos. None = no cookies.
        """
        self.model_name = model if model in self.MODELS else "base"
        self.device = device
        self.keep_media = keep_media
        self.audio_format = audio_format
        self.audio_quality = audio_quality
        self.output_dir = output_dir
        self._request_delay = request_delay
        self.cookies_from_browser = cookies_from_browser
        self._model = None  # Lazy load

    def _get_model(self):
        """Lazy load the Whisper model, shared process-wide (see _MODELS)."""
        if self._model is None:
            _load_pip_cublas()
            try:
                from faster_whisper import WhisperModel

                device = self.device if self.device != "auto" else "cuda" if self._cuda_available() else "cpu"
                compute_type = self._pick_compute_type(device)

                with _MODELS_LOCK:
                    key = (self.model_name, device, compute_type)
                    if key not in _MODELS:
                        logger.info(
                            "Loading Whisper model '%s' on %s (%s)",
                            self.model_name, device, compute_type,
                        )
                        _MODELS[key] = WhisperModel(
                            self.model_name,
                            device=device,
                            compute_type=compute_type
                        )
                        if device == "cuda":
                            _never_destroy(_MODELS[key])
                self._model = _MODELS[key]
            except ImportError:
                raise TranscriptError("faster-whisper not installed. Run: uv pip install faster-whisper")
            except Exception as e:
                raise TranscriptError(f"Failed to load Whisper model: {e}")
        return self._model

    def _cuda_available(self) -> bool:
        """Whether ctranslate2 can actually TRANSCRIBE on a CUDA device.

        Two things have to be true, and checking only the first is a trap.
        Probing torch (as this used to) is wrong, because faster-whisper runs
        on ctranslate2 and torch is not a dependency here. But an enumerated
        device is not enough either: measured 2026-09-19, this machine reports
        get_cuda_device_count() == 1 and advertises CUDA compute types, yet the
        first encode dies with "Library cublas64_12.dll is not found or cannot
        be loaded" because the CUDA runtime is not installed.

        So we also confirm the cuBLAS runtime loads. This deliberately fails
        CLOSED: if the library name changes in a future CUDA major version we
        fall back to CPU, which is slow but correct, rather than crashing mid
        transcription. An explicit --whisper-device cuda bypasses this check
        entirely and is allowed to fail loudly.
        """
        try:
            import ctranslate2
            if ctranslate2.get_cuda_device_count() <= 0:
                return False
        except Exception:
            return False

        if sys.platform == "win32":
            import ctypes
            for lib in ("cublas64_12.dll", "cublas64_11.dll"):
                try:
                    ctypes.WinDLL(lib)
                    return True
                except OSError:
                    continue
            logger.info(
                "CUDA device present but the cuBLAS runtime will not load; "
                "using CPU. Restore it with: uv sync --inexact --extra whisper"
            )
            return False

        return True

    def _pick_compute_type(self, device: str) -> str:
        """Fastest compute type ctranslate2 actually supports on `device`.

        float16 cannot be hardcoded for CUDA: Pascal-era cards report no
        float16 support, so asking for it fails outright. CPU order is
        unchanged (int8 first).
        """
        preference = (
            ("float16", "int8_float16", "int8_float32", "int8", "float32")
            if device == "cuda"
            else ("int8", "int8_float32", "float32")
        )
        try:
            import ctranslate2
            supported = ctranslate2.get_supported_compute_types(device)
        except Exception:
            return "int8"
        for candidate in preference:
            if candidate in supported:
                return candidate
        return "int8"

    def _transcribe(self, audio_path: str, language: str) -> Tuple[List[TranscriptSegment], str]:
        """
        Transcribe audio file using Whisper.

        Args:
            audio_path: Path to audio file
            language: Language code or "auto" for detection

        Returns:
            Tuple of (segments list, detected language)
        """
        return _GPU_THREAD.submit(self._transcribe_here, audio_path, language).result()

    def _transcribe_here(self, audio_path: str, language: str) -> Tuple[List[TranscriptSegment], str]:
        model = self._get_model()

        kwargs = {"beam_size": 5}
        if language and language != "auto":
            kwargs["language"] = language

        logger.info("Transcribing audio with Whisper (%s)", self.model_name)
        # Segments are a lazy generator: the work happens while they are
        # consumed, so consume them here, on the GPU thread.
        segments, info = model.transcribe(audio_path, **kwargs)
        result_segments = _to_segments(segments)

        detected_language = info.language if hasattr(info, 'language') else language
        return result_segments, detected_language

    def get_transcript(
        self,
        video_id: str,
        language: str = "en"
    ) -> TranscriptResult:
        """Get transcript for a YouTube video_id: download via yt-dlp, transcribe with Whisper.

        Thin wrapper around the URL-based path used for non-YouTube sources.
        """
        url = f"https://www.youtube.com/watch?v={video_id}"
        return self._download_and_transcribe(url, video_id, language)

    def _download_and_transcribe(
        self,
        url: str,
        base_name: str,
        language: str,
    ) -> TranscriptResult:
        """Download audio for `url`, transcribe, cleanup based on keep_media."""
        if self.keep_media and self.output_dir:
            os.makedirs(self.output_dir, exist_ok=True)
            audio_path_base = os.path.join(self.output_dir, base_name)
            temp_dir = None
        else:
            temp_dir = tempfile.mkdtemp(prefix="whisper_")
            audio_path_base = os.path.join(temp_dir, base_name)

        try:
            if self._request_delay > 0:
                time.sleep(self._request_delay)

            try:
                audio_path = download_media(
                    url,
                    audio_path_base,
                    media_type="audio",
                    audio_format=self.audio_format,
                    audio_quality=self.audio_quality,
                    cookies_from_browser=self.cookies_from_browser,
                )
            except RuntimeError as e:
                # download_media speaks RuntimeError; this provider's contract
                # with transcriptai.py is TranscriptError.
                raise TranscriptError(str(e))

            segments, detected_lang = self._transcribe(audio_path, language)

            return TranscriptResult(
                segments=segments,
                source="whisper",
                language=detected_lang,
                model=self.model_name,
            )

        finally:
            if temp_dir and os.path.exists(temp_dir):
                shutil.rmtree(temp_dir, ignore_errors=True)

    def transcribe_file(
        self,
        media_path: str,
        language: str = "en",
    ) -> TranscriptResult:
        """Transcribe an audio or video file already on disk.

        Used by the generic-source path in transcriptai.py, which downloads the
        media via media_source.download_media so the same file can be reused
        for both transcription and the watch-mode HTML5 video element. Cleanup
        of `media_path` is the caller's responsibility (this provider has not
        downloaded anything).

        faster-whisper accepts mp4/mkv directly via internal ffmpeg, so no
        separate audio extraction is needed.
        """
        segments, detected_lang = self._transcribe(media_path, language)
        return TranscriptResult(
            segments=segments,
            source="whisper",
            language=detected_lang,
            model=self.model_name,
        )

    def transcribe_words(self, media_path: str, language: str = "auto") -> List[dict]:
        """Word-level timestamps for a media file on disk.

        Returns [{"t0": start_s, "t1": end_s, "w": word, "p": probability}] in
        time order. Separate from transcribe_file so its return type and the
        default segment path stay unchanged. Used by watch-videos (wv words).
        """
        return _GPU_THREAD.submit(self._words_here, media_path, language).result()

    def _words_here(self, media_path: str, language: str) -> List[dict]:
        model = self._get_model()
        kwargs = {"beam_size": 5, "word_timestamps": True}
        if language and language != "auto":
            kwargs["language"] = language
        segments, _info = model.transcribe(media_path, **kwargs)
        return [
            {"t0": float(w.start), "t1": float(w.end), "w": w.word.strip(),
             "p": float(w.probability)}
            for seg in segments for w in (seg.words or [])
        ]

    def is_available(self) -> bool:
        """Check if faster-whisper and a runnable yt-dlp are both present.

        Deliberately does not assert the yt-dlp version floor -- that is
        enforced at download time, so the error names the real problem
        instead of this returning a bare False.
        """
        try:
            import faster_whisper  # noqa: F401
        except ImportError:
            return False

        try:
            ytdlp_bin()
            return True
        except RuntimeError:
            return False
