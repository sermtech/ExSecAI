"""
Parakeet v3 STT smoke spike -- validates the bet BEFORE we touch the worker.

Purpose (run this on the real Windows machine): confirm that onnx-asr can load
NVIDIA parakeet-tdt-0.6b-v3 (int8) on this CPU, measure the cold-cache
download+load time (vs the worker's 300s MODEL_LOAD_TIMEOUT_MS ceiling), the
resident RAM, and the per-utterance decode time, and reveal the exact onnx-asr
API + output shape so the stt-worker.py integration (P1 step 2) is written
against facts, not guesses. This is a SPIKE -- it does not touch production code.

Run (uv, ephemeral deps -- does not pollute your env):
  uv run --with "onnx-asr[cpu,hub]" --with psutil python -X utf8 scripts/spikes/parakeet_smoke.py --wav path/to/speech.wav

  # optional: a different model id, or force a re-download timing by clearing the
  # HF cache first (see NOTE at bottom). English-only lighter fallback:
  #   --model nemo-parakeet-tdt_ctc-110m

Provide any 16 kHz-ish mono speech WAV via --wav (5-10 s is ideal). If you do not
have one handy, export a short clip from anything, or record one. The script
resamples/monos as needed via soundfile if the file is not already 16 kHz mono.

What to look at in the output:
  - LOAD seconds  -> must be well under 300 (the worker's load-timeout ceiling)
  - RSS MB after load -> expect ~1200 MB class (same as faster-whisper small)
  - DECODE ms + the printed transcript -> is it fast and correct?
  - API NOTES -> the transcribe signature/return + whether language= is accepted
"""

import argparse
import os
import sys
import time


def _rss_mb():
    """Resident set size in MB, best-effort (psutil if present, else Windows tasklist)."""
    try:
        import psutil  # noqa: F401
        return psutil.Process(os.getpid()).memory_info().rss / (1024 * 1024)
    except Exception:
        pass
    try:
        import ctypes
        import ctypes.wintypes as wt

        class PMC(ctypes.Structure):
            _fields_ = [
                ("cb", wt.DWORD),
                ("PageFaultCount", wt.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        counters = PMC()
        counters.cb = ctypes.sizeof(PMC)
        handle = ctypes.windll.kernel32.GetCurrentProcess()
        if ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
            return counters.WorkingSetSize / (1024 * 1024)
    except Exception:
        pass
    return -1.0


def _load_wav_16k_mono(path):
    """Return float32 mono 16 kHz samples for the given WAV. Fails fast on a bad file."""
    import numpy as np
    import soundfile as sf

    data, sr = sf.read(path, dtype="float32", always_2d=False)
    if data.ndim > 1:
        data = data.mean(axis=1)  # downmix to mono
    if sr != 16000:
        # Linear resample -- adequate for a smoke test (the real worker feeds 16k already).
        target_len = int(round(len(data) * 16000 / sr))
        if target_len <= 0:
            raise ValueError("audio too short after resample")
        xp = np.linspace(0.0, 1.0, num=len(data), endpoint=False)
        x = np.linspace(0.0, 1.0, num=target_len, endpoint=False)
        data = np.interp(x, xp, data).astype("float32")
        sr = 16000
    return data, sr


def main():
    parser = argparse.ArgumentParser(description="Parakeet v3 onnx-asr smoke spike")
    parser.add_argument("--wav", required=True, help="path to a mono-ish speech WAV (5-10s ideal)")
    parser.add_argument("--model", default="nemo-parakeet-tdt-0.6b-v3", help="onnx-asr model id")
    parser.add_argument("--lang", default=None, help="optional language hint (e.g. en) to probe API support")
    args = parser.parse_args()

    if not os.path.isfile(args.wav):
        print(f"FAIL: --wav not found: {args.wav}")
        return 2

    print("=" * 68)
    print(f"Parakeet smoke: model={args.model!r}  wav={args.wav!r}")
    print(f"RSS before import: {_rss_mb():.0f} MB")

    try:
        import onnx_asr
    except Exception as exc:  # fail fast, tell the user how to install
        print(f"FAIL: could not import onnx_asr ({exc}).")
        print('  Run with: uv run --with "onnx-asr[cpu,hub]" python -X utf8 ' + " ".join(sys.argv))
        return 3

    # --- LOAD (cold cache = includes the HF download) ---
    t0 = time.perf_counter()
    try:
        model = onnx_asr.load_model(args.model)
    except Exception as exc:
        print(f"FAIL: load_model({args.model!r}) raised: {exc!r}")
        print("  If this is an unknown-model-id error, check the exact id at")
        print("  https://github.com/istupakov/onnx-asr and re-run with --model <id>.")
        return 4
    load_s = time.perf_counter() - t0
    print(f"LOAD seconds: {load_s:.1f}   (worker ceiling MODEL_LOAD_TIMEOUT_MS = 300s)")
    print(f"RSS after load: {_rss_mb():.0f} MB   (faster-whisper small is ~1477 MB for reference)")

    # --- DECODE ---
    try:
        audio, sr = _load_wav_16k_mono(args.wav)
    except Exception as exc:
        print(f"FAIL: could not read/prepare WAV: {exc!r}")
        return 5
    print(f"audio: {len(audio) / sr:.1f}s @ {sr} Hz mono")

    # Resolve the API once (recognize vs transcribe; language= support).
    recognize = getattr(model, "recognize", None) or getattr(model, "transcribe", None)
    if recognize is None:
        print(f"FAIL: no recognize()/transcribe() on model. attrs: {[a for a in dir(model) if not a.startswith('_')]}")
        return 6
    api_note = f"model.{recognize.__name__}(samples)"
    call = lambda samples: recognize(samples)
    if args.lang is not None:
        try:
            recognize(audio, language=args.lang)
            call = lambda samples: recognize(samples, language=args.lang)
            api_note = f"model.{recognize.__name__}(samples, language=...) accepted"
        except TypeError:
            api_note = f"language= NOT accepted; used model.{recognize.__name__}(samples)"
        except Exception:
            pass

    # COLD decode (first call = onnxruntime graph warmup, ignore), then WARM decodes.
    try:
        t1 = time.perf_counter()
        transcript = call(audio)
        cold_ms = (time.perf_counter() - t1) * 1000.0
        warm = []
        for _ in range(3):
            t2 = time.perf_counter()
            transcript = call(audio)
            warm.append((time.perf_counter() - t2) * 1000.0)
    except Exception as exc:
        print(f"FAIL: decode raised: {exc!r}")
        return 7
    warm_ms = min(warm)
    audio_s = len(audio) / sr

    print("-" * 68)
    print(f"DECODE cold ms: {cold_ms:.0f}   (first call = warmup, expected slow, ignore)")
    print(f"DECODE warm ms: {warm_ms:.0f}   for {audio_s:.1f}s audio  ->  RTF {warm_ms / 1000.0 / audio_s:.3f}")
    print(f"API NOTES: {api_note}")
    print(f"RETURN type: {type(transcript).__name__}")
    print(f"TRANSCRIPT: {transcript!r}")
    print("=" * 68)
    print("PASS if: load < 300s, RSS ~1200MB class, decode fast, transcript correct.")
    print("Report back LOAD/RSS/DECODE + the API NOTES line so P1 step 2 uses the real API.")
    print("NOTE: to time a COLD download, first clear the HF cache")
    print("      (%USERPROFILE%\\.cache\\huggingface or set HF_HOME) and re-run.")
    return 0


if __name__ == "__main__":
    if sys.platform == "win32":
        import codecs
        sys.stdout = codecs.getwriter("utf-8")(sys.stdout.buffer)
        sys.stderr = codecs.getwriter("utf-8")(sys.stderr.buffer)
    raise SystemExit(main())
