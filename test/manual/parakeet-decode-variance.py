"""
Manual timing harness for Parakeet v3 decode variance (P2 of the Parakeet STT
adoption). Loads nemo-parakeet-tdt-0.6b-v3 int8 ONCE (plus the same warmup the
worker does), then decodes the SAME buffer N times and prints per-decode ms +
a min/median/p95/max summary. Used to characterize the occasional 10-18s decode
spikes and to A/B onnxruntime thread caps.

Run with the dashboard's conda python (matches production):

    python -X utf8 test/manual/parakeet-decode-variance.py [--n 25] \
        [--threads N] [--idle-every K --idle-s S] [wav]

  --threads N      cap ORT intra_op_num_threads via sess_options (0 = ORT default)
  --idle-every K   sleep --idle-s seconds before every K-th decode (tests
                   first-after-idle hypothesis)
Defaults: n=25, threads=0 (ORT default), wav=%TEMP%\\jfk.wav
"""
import argparse
import os
import statistics
import sys
import time

import numpy as np


def read_wav_pcm16_mono16k(path):
    import wave
    with wave.open(path, "rb") as w:
        assert w.getframerate() == 16000, f"expected 16kHz, got {w.getframerate()}"
        assert w.getnchannels() == 1, f"expected mono, got {w.getnchannels()}"
        assert w.getsampwidth() == 2, "expected 16-bit PCM"
        raw = w.readframes(w.getnframes())
    pcm16 = np.frombuffer(raw, dtype=np.int16)
    return pcm16.astype(np.float32) / 32768.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("wav", nargs="?", default=os.path.join(
        os.environ.get("TEMP", r"C:\Users\user\AppData\Local\Temp"), "jfk.wav"))
    ap.add_argument("--n", type=int, default=25)
    ap.add_argument("--threads", type=int, default=0)
    ap.add_argument("--idle-every", type=int, default=0)
    ap.add_argument("--idle-s", type=float, default=5.0)
    ap.add_argument("--warmup-s", type=float, default=0.5)
    ap.add_argument("--warmup-n", type=int, default=1)
    args = ap.parse_args()

    import onnx_asr
    sess_options = None
    if args.threads > 0:
        import onnxruntime as ort
        sess_options = ort.SessionOptions()
        sess_options.intra_op_num_threads = args.threads
        sess_options.inter_op_num_threads = 1
    print(f"[var] cpu_count={os.cpu_count()} threads_cap={args.threads or 'ORT-default'}")

    t0 = time.monotonic()
    model = onnx_asr.load_model("nemo-parakeet-tdt-0.6b-v3", quantization="int8",
                                sess_options=sess_options)
    for _ in range(args.warmup_n):
        model.recognize(np.zeros(int(16000 * args.warmup_s), dtype=np.float32))
    print(f"[var] load+warmup {time.monotonic() - t0:.1f}s "
          f"(warmup {args.warmup_n}x{args.warmup_s}s)")

    audio = read_wav_pcm16_mono16k(args.wav)
    print(f"[var] audio {len(audio)/16000:.1f}s, n={args.n}")

    times = []
    for i in range(args.n):
        if args.idle_every and i > 0 and i % args.idle_every == 0:
            print(f"[var]   (idle {args.idle_s}s)")
            time.sleep(args.idle_s)
        t = time.monotonic()
        text = model.recognize(audio)
        ms = (time.monotonic() - t) * 1000
        times.append(ms)
        print(f"[var] decode {i+1:2d}: {ms:8.1f} ms")
        assert "ask not" in text.lower(), f"bad transcript: {text!r}"

    s = sorted(times)
    p95 = s[min(len(s) - 1, int(round(0.95 * len(s))) - 1)]
    print(f"[var] SUMMARY n={len(s)} min={s[0]:.0f} median={statistics.median(s):.0f} "
          f"p95={p95:.0f} max={s[-1]:.0f} (ms)")


if __name__ == "__main__":
    main()
