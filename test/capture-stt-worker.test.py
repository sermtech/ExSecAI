"""
RED-first test for capture-stt-worker.py -- the BACKGROUND transcription worker.

Drives the real worker over its stdin/stdout JSON protocol with a STUB
transcribe_cpp + huggingface_hub injected via PYTHONPATH, so there is no GPU, no
model download and no network. Same technique as
test/stt-worker-transcribe-cpp.test.py.

This worker is deliberately a SIBLING of stt-worker.py rather than a mode of it:
they load different models on different devices and must not share a Python GIL
(the Smart Turn precedent). What is pinned here:

  - init selects a device, and OMITS gpu_device for the CPU backend. That is a
    real measured constraint, not a style preference: transcribe.cpp raises
    InvalidArgument for backend='cpu' with a non-zero gpu_device, and the
    spike's own documented CPU invocation threw because of it.
  - transcribe_window asks for SEGMENT timestamps and returns them. The whole
    overlap-dedup design rests on t0_ms/t1_ms existing.
  - whisper models get condition_on_prev_tokens=False -- hallucinated carry-over
    across silence is whisper's classic long-form failure, and every window here
    is decoded alone.
  - an unknown model id fails LOUD. No fallback (house rule).
  - every stdout line is protocol JSON: ggml/Vulkan banners must go to stderr or
    they corrupt the stream.

Run:  python -X utf8 test/capture-stt-worker.test.py
Exit 0 = pass.
"""
import base64
import json
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

WORKER = (Path(__file__).resolve().parent.parent / "scripts" / "dashboard" /
          "server" / "lib" / "capture-stt-worker.py")

# A stub that RECORDS how it was constructed, so the test can assert on the
# arguments the worker chose rather than on its output alone.
STUB_TRANSCRIBE_CPP = '''
import json, os

CALLS_PATH = os.environ["STUB_CALLS_PATH"]

def _record(entry):
    with open(CALLS_PATH, "a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\\n")

class _Caps:
    native_sample_rate = 16000
    max_timestamp_kind = "segment"
    max_audio_ms = 0
    supports_streaming = False
    languages = ["en"]

class _Segment:
    def __init__(self, text, t0, t1):
        self.text = text; self.t0_ms = t0; self.t1_ms = t1

class _Result:
    def __init__(self):
        self.text = "hello there and then some"
        self.language = "en"
        self.timestamp_kind = "segment"
        self.segments = [_Segment("hello there", 0, 1200),
                         _Segment("and then some", 1200, 2600)]
        self.words = []
        self.tokens = []
        self.timings = None

class _Session:
    def run(self, pcm, **kw):
        fam = kw.pop("family", None)
        _record({"call": "run", "samples": len(pcm), "kw": {k: str(v) for k, v in kw.items()},
                 "family": type(fam).__name__ if fam is not None else None,
                 "family_repr": repr(getattr(fam, "condition_on_prev_tokens", None))})
        return _Result()

class Model:
    def __init__(self, path, **kw):
        _record({"call": "Model", "path": os.path.basename(str(path)), "kw": kw})
        self.backend = kw.get("backend", "auto")
        self.capabilities = _Caps()
    def session(self, **kw):
        return _Session()

class WhisperRunOptions:
    def __init__(self, **kw):
        self.__dict__.update(kw)
        for k, v in kw.items():
            setattr(self, k, v)

def set_log_callback(cb):
    _record({"call": "set_log_callback"})

def backends():
    return []
'''

STUB_HF = '''
def hf_hub_download(repo_id, filename, **kw):
    return "/fake/cache/" + repo_id.replace("/", "__") + "__" + filename
'''


def make_stub_dir(tmp):
    d = Path(tmp) / "stubs"
    d.mkdir(parents=True, exist_ok=True)
    (d / "transcribe_cpp.py").write_text(STUB_TRANSCRIBE_CPP, encoding="utf-8")
    hf = d / "huggingface_hub"
    hf.mkdir(exist_ok=True)
    (hf / "__init__.py").write_text(STUB_HF, encoding="utf-8")
    return d


def run_worker(commands, stub_dir, calls_path):
    import os
    env = dict(os.environ)
    env["PYTHONPATH"] = str(stub_dir) + os.pathsep + env.get("PYTHONPATH", "")
    env["STUB_CALLS_PATH"] = str(calls_path)
    env["PYTHONIOENCODING"] = "utf-8"
    proc = subprocess.run(
        [sys.executable, "-X", "utf8", str(WORKER)],
        input="\n".join(json.dumps(c) for c in commands) + "\n",
        capture_output=True, text=True, env=env, timeout=60,
    )
    return proc


def parse_lines(stdout):
    out = []
    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        out.append(json.loads(line))     # raises if a banner leaked to stdout
    return out


def read_calls(calls_path):
    if not Path(calls_path).exists():
        return []
    return [json.loads(l) for l in Path(calls_path).read_text(encoding="utf-8").splitlines() if l.strip()]


def pcm_b64(n_samples=16000):
    return base64.b64encode(struct.pack("<%dh" % n_samples, *([0] * n_samples))).decode()


FAILURES = []


def check(cond, msg):
    if cond:
        print("  ok   " + msg)
    else:
        print("  FAIL " + msg)
        FAILURES.append(msg)


def main():
    with tempfile.TemporaryDirectory() as tmp:
        stubs = make_stub_dir(tmp)
        calls = Path(tmp) / "calls.jsonl"

        # --- 1. init on the CPU backend must NOT pass gpu_device ------------
        print("init on cpu:")
        calls.write_text("", encoding="utf-8")
        p = run_worker([
            {"cmd": "init", "model": "whisper-large-v3-turbo-q8", "backend": "cpu",
             "gpu_device": 1, "language": "en"},
            {"cmd": "shutdown"},
        ], stubs, calls)
        lines = parse_lines(p.stdout)
        ready = [m for m in lines if m.get("status") == "ready"]
        check(bool(ready), "reports ready")
        model_calls = [c for c in read_calls(calls) if c["call"] == "Model"]
        check(len(model_calls) == 1, "constructed the model once")
        if model_calls:
            kw = model_calls[0]["kw"]
            check(kw.get("backend") == "cpu", "backend=cpu")
            check("gpu_device" not in kw,
                  "gpu_device OMITTED for cpu (transcribe.cpp rejects it otherwise)")
            check("whisper-large-v3-turbo-Q8_0.gguf" in model_calls[0]["path"],
                  "resolved the whisper-large-v3-turbo GGUF")

        # --- 2. init on a GPU backend DOES pass gpu_device ------------------
        print("init on vulkan:")
        calls.write_text("", encoding="utf-8")
        p = run_worker([
            {"cmd": "init", "model": "parakeet-tdt-0.6b-v3-q8", "backend": "vulkan",
             "gpu_device": 1},
            {"cmd": "shutdown"},
        ], stubs, calls)
        model_calls = [c for c in read_calls(calls) if c["call"] == "Model"]
        check(bool(model_calls) and model_calls[0]["kw"].get("gpu_device") == 1,
              "gpu_device=1 passed for a vulkan backend")

        # --- 3. transcribe_window returns SEGMENTS with timestamps ---------
        print("transcribe_window:")
        calls.write_text("", encoding="utf-8")
        p = run_worker([
            {"cmd": "init", "model": "whisper-large-v3-turbo-q8", "backend": "cpu"},
            {"cmd": "transcribe_window", "id": "w-1", "audio": pcm_b64(), "language": "en"},
            {"cmd": "shutdown"},
        ], stubs, calls)
        lines = parse_lines(p.stdout)
        res = [m for m in lines if m.get("id") == "w-1"]
        check(len(res) == 1, "one response for the window")
        if res:
            r = res[0]
            check(isinstance(r.get("segments"), list) and len(r["segments"]) == 2,
                  "returns the segment list")
            seg = r["segments"][0]
            check(seg.get("t0_ms") == 0 and seg.get("t1_ms") == 1200,
                  "segments carry t0_ms/t1_ms -- the whole dedup design needs them")
            check(seg.get("text") == "hello there", "segments carry text")
            check("duration_ms" in r, "reports how long the decode took")
        run_calls = [c for c in read_calls(calls) if c["call"] == "run"]
        check(bool(run_calls) and run_calls[0]["kw"].get("timestamps") == "segment",
              "asked for segment timestamps")
        check(bool(run_calls) and run_calls[0]["family"] == "WhisperRunOptions",
              "whisper models get WhisperRunOptions")
        check(bool(run_calls) and run_calls[0]["family_repr"] == "False",
              "condition_on_prev_tokens=False (no hallucinated carry-over)")

        # --- 4. a non-whisper model gets no WhisperRunOptions --------------
        print("non-whisper family:")
        calls.write_text("", encoding="utf-8")
        p = run_worker([
            {"cmd": "init", "model": "parakeet-tdt-0.6b-v3-q8", "backend": "cpu"},
            {"cmd": "transcribe_window", "id": "w-2", "audio": pcm_b64()},
            {"cmd": "shutdown"},
        ], stubs, calls)
        run_calls = [c for c in read_calls(calls) if c["call"] == "run"]
        check(bool(run_calls) and run_calls[0]["family"] is None,
              "parakeet gets no WhisperRunOptions")

        # --- 5. an unknown model fails LOUD --------------------------------
        print("unknown model:")
        calls.write_text("", encoding="utf-8")
        p = run_worker([
            {"cmd": "init", "model": "whisper-tiny-made-up"},
            {"cmd": "shutdown"},
        ], stubs, calls)
        lines = parse_lines(p.stdout)
        check(any("error" in m for m in lines), "reports an error")
        check(not any(m.get("status") == "ready" for m in lines),
              "never reports ready for an unknown model -- no silent fallback")

        # --- 6. transcribing before init is an error, not a crash ----------
        print("transcribe before init:")
        calls.write_text("", encoding="utf-8")
        p = run_worker([
            {"cmd": "transcribe_window", "id": "w-3", "audio": pcm_b64()},
            {"cmd": "shutdown"},
        ], stubs, calls)
        lines = parse_lines(p.stdout)
        check(any(m.get("id") == "w-3" and "error" in m for m in lines),
              "answers the request with an error rather than dying")

    print()
    if FAILURES:
        print("%d FAILED" % len(FAILURES))
        for f in FAILURES:
            print("  - " + f)
        return 1
    print("all checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
