"""
Manual real-model smoke test for the Parakeet v3 engine dispatch added to
scripts/dashboard/server/lib/stt-worker.py (P1 of the Parakeet v3 STT adoption,
docs/plans/2026-07-17-parakeet-v3-stt.md).

Drives the worker's OWN stdin/stdout JSON protocol end-to-end (init -> ready ->
transcribe -> reply), exactly as stt-service.js does -- NOT a bare onnx_asr
call -- so it proves the worker integration, not just the library.

NOT part of the automated node:test suite: it needs onnx-asr + a real model
download/load (~20s incl. warmup) and a real audio fixture. Run it explicitly:

    uv run --with "onnx-asr[cpu,hub]" --with soundfile --with numpy python \
        test/manual/parakeet-worker-real-smoke.py [path-to-wav]

Defaults to the JFK sample at %TEMP%\\jfk.wav (Windows) if no path is given.
Requires: fail-fast, no unicode output (Windows console safe).
"""
import base64
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
WORKER_SCRIPT = os.path.abspath(
    os.path.join(HERE, "..", "..", "scripts", "dashboard", "server", "lib", "stt-worker.py")
)


def default_wav_path():
    temp = os.environ.get("TEMP") or os.environ.get("TMP") or r"C:\Users\user\AppData\Local\Temp"
    return os.path.join(temp, "jfk.wav")


def read_wav_pcm16_mono16k(path):
    import soundfile as sf

    data, sr = sf.read(path, dtype="int16")
    if sr != 16000:
        raise RuntimeError(f"Expected 16kHz WAV, got {sr}Hz -- fixture assumption violated")
    if data.ndim != 1:
        raise RuntimeError(f"Expected mono WAV, got shape {data.shape} -- fixture assumption violated")
    return data


def read_line_json(proc, timeout_s):
    """Block-read one line from proc.stdout with a wall-clock timeout, parse JSON."""
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        line = proc.stdout.readline()
        if not line:
            # Worker may have exited; surface stderr for diagnosis.
            err = proc.stderr.read()
            raise RuntimeError(f"Worker stdout closed unexpectedly. stderr:\n{err}")
        line = line.strip()
        if not line:
            continue
        return json.loads(line)
    raise TimeoutError(f"No worker response within {timeout_s}s")


def main():
    wav_path = sys.argv[1] if len(sys.argv) > 1 else default_wav_path()
    if not os.path.isfile(wav_path):
        raise RuntimeError(f"WAV fixture not found: {wav_path}")

    print(f"[smoke] worker script: {WORKER_SCRIPT}")
    print(f"[smoke] wav fixture:   {wav_path}")

    pcm16 = read_wav_pcm16_mono16k(wav_path)
    num_samples = len(pcm16)
    audio_b64 = base64.b64encode(pcm16.tobytes()).decode("ascii")
    print(f"[smoke] samples={num_samples} ({num_samples / 16000:.1f}s)")

    proc = subprocess.Popen(
        [sys.executable, "-X", "utf8", WORKER_SCRIPT],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        env={**os.environ, "PYTHONIOENCODING": "utf-8"},
    )

    def send(obj):
        proc.stdin.write(json.dumps(obj) + "\n")
        proc.stdin.flush()

    try:
        # 1) "started" handshake (worker sends this unconditionally on boot).
        started = read_line_json(proc, timeout_s=10)
        assert started.get("status") == "started", f"Unexpected boot message: {started}"
        print("[smoke] worker started OK")

        # 2) init with the Parakeet model id -- mirrors stt-service.js start().
        t0 = time.monotonic()
        send({"cmd": "init", "model": "parakeet-v3"})
        ready = read_line_json(proc, timeout_s=300)  # MODEL_LOAD_TIMEOUT_MS parity
        load_s = time.monotonic() - t0
        if ready.get("error"):
            raise RuntimeError(f"init failed: {ready['error']}")
        assert ready.get("status") == "ready", f"Unexpected init reply: {ready}"
        assert ready.get("model") == "parakeet-v3"
        print(f"[smoke] init+warmup ready in {load_s:.1f}s -- reply={ready}")

        # 3) transcribe -- mirrors stt-service.js transcribe().
        t1 = time.monotonic()
        send({"cmd": "transcribe", "id": "req-1", "audio": audio_b64, "samples": num_samples, "language": "en"})
        result = read_line_json(proc, timeout_s=30)  # REQUEST_TIMEOUT_MS parity
        wall_s = time.monotonic() - t1
        if result.get("error"):
            raise RuntimeError(f"transcribe failed: {result['error']}")
        assert result.get("id") == "req-1", f"Unexpected transcribe reply: {result}"

        text = result.get("text", "")
        duration_ms = result.get("duration_ms")
        print(f"[smoke] transcribe wall={wall_s:.2f}s worker-reported duration_ms={duration_ms}")
        print(f"[smoke] TRANSCRIPT: {text}")

        expected = "ask not what your country"
        if expected not in text.lower():
            raise AssertionError(f"Expected substring {expected!r} not found in transcript: {text!r}")

        print("[smoke] PASS: transcript contains expected phrase")

        # 4) clean shutdown -- mirrors stt-service.js _shutdown().
        send({"cmd": "shutdown"})
        bye = read_line_json(proc, timeout_s=5)
        assert bye.get("status") == "shutdown", f"Unexpected shutdown reply: {bye}"
        print("[smoke] worker shut down cleanly")

    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=5)


if __name__ == "__main__":
    main()
