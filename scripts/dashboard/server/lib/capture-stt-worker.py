"""
Background transcription worker for Captures.

A SIBLING of stt-worker.py, not a mode of it. The two load different models on
different devices and must not share a Python GIL: the live streaming worker is
answering a microphone in real time, and a 60-second batch decode queued ahead
of it would show up as Phoenix taking seconds to respond. Smart Turn already got
its own process for exactly this reason (see lib/turn-service.js).

Protocol, line-delimited JSON on stdin/stdout:

  -> {"cmd":"init","model":"whisper-large-v3-turbo-q8","backend":"cpu","gpu_device":1,"language":"en"}
  <- {"status":"ready","model":...,"device":...,"max_audio_ms":...}

  -> {"cmd":"transcribe_window","id":"w-1","audio":"<base64 PCM16 16kHz mono>","language":"en"}
  <- {"id":"w-1","text":"...","segments":[{"text":..,"t0_ms":..,"t1_ms":..}],"duration_ms":N}

  -> {"cmd":"ping"}      <- {"status":"pong","model":...}
  -> {"cmd":"shutdown"}  <- {"status":"shutdown"}

Everything the native layer prints goes to STDERR. A ggml or Vulkan banner on
stdout corrupts the protocol, and the failure looks like a hung worker rather
than a parse error.

An unknown model id fails LOUD (send_error). There is no fallback: a wrong id is
a configuration error and silently transcribing with a different model would
produce a transcript nobody can account for.
"""
import sys
import json
import base64
import time

import numpy as np

# Force UTF-8 on Windows.
if sys.platform == 'win32':
    import codecs
    sys.stdout = codecs.getwriter('utf-8')(sys.stdout.buffer)
    sys.stderr = codecs.getwriter('utf-8')(sys.stderr.buffer)


def send(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=True) + '\n')
    sys.stdout.flush()


def send_error(msg, req_id=None):
    obj = {"error": msg}
    if req_id:
        obj["id"] = req_id
    send(obj)


# Selectable engines. Every entry maps to a GGUF that really exists under
# handy-computer/ on the HF hub (verified 2026-07-30) and mirrors CAPTURE_MODELS
# in scripts/core/voice-config.js -- if these two lists drift, a settings value
# the UI accepts fails here at load time.
#
# `whisper` marks the families that take WhisperRunOptions.
CAPTURE_MODELS = {
    "whisper-large-v3-turbo-q8": {
        "repo": "handy-computer/whisper-large-v3-turbo-gguf",
        "filename": "whisper-large-v3-turbo-Q8_0.gguf",
        "whisper": True,
    },
    "whisper-large-v3-q8": {
        "repo": "handy-computer/whisper-large-v3-gguf",
        "filename": "whisper-large-v3-Q8_0.gguf",
        "whisper": True,
    },
    "canary-1b-v2-q8": {
        "repo": "handy-computer/canary-1b-v2-gguf",
        "filename": "canary-1b-v2-Q8_0.gguf",
        "whisper": False,
    },
    "qwen3-asr-1.7b-q8": {
        "repo": "handy-computer/Qwen3-ASR-1.7B-gguf",
        "filename": "Qwen3-ASR-1.7B-Q8_0.gguf",
        "whisper": False,
    },
    "parakeet-tdt-0.6b-v3-q8": {
        "repo": "handy-computer/parakeet-tdt-0.6b-v3-gguf",
        "filename": "parakeet-tdt-0.6b-v3-Q8_0.gguf",
        "whisper": False,
    },
}

session = None
model_name = None
model_spec = None
language = None
_log_installed = False


def _resolve_gguf(spec):
    from huggingface_hub import hf_hub_download
    return hf_hub_download(repo_id=spec["repo"], filename=spec["filename"])


def init_model(model_id, backend, gpu_device, lang):
    global session, model_name, model_spec, language, _log_installed

    spec = CAPTURE_MODELS.get(model_id)
    if spec is None:
        send_error(
            "Unknown capture model: %s (known: %s)"
            % (model_id, ", ".join(sorted(CAPTURE_MODELS))))
        return

    try:
        import transcribe_cpp as tc
    except ImportError:
        send_error(
            "transcribe-cpp not installed in this interpreter (%s). "
            'Run: "%s" -m pip install "transcribe-cpp==0.1.3"' % (sys.executable, sys.executable))
        return

    try:
        if not _log_installed:
            tc.set_log_callback(lambda level, msg: sys.stderr.write("[transcribe.cpp] %s\n" % msg))
            _log_installed = True

        gguf = _resolve_gguf(spec)

        # gpu_device is OMITTED for the CPU backend. transcribe.cpp raises
        # InvalidArgument ("gpu_device 1 is invalid for a CPU backend request")
        # when a non-zero device accompanies backend='cpu', and the caller's
        # default device is 1 -- so passing it unconditionally makes every CPU
        # run fail at construction. Measured, not assumed: the throughput spike
        # hit exactly this.
        kwargs = {"backend": backend}
        if backend != "cpu":
            kwargs["gpu_device"] = gpu_device

        sys.stderr.write("[Capture STT] loading %s on %s...\n" % (model_id, backend))
        sys.stderr.flush()

        m = tc.Model(gguf, **kwargs)
        session = m.session()
        model_name = model_id
        model_spec = spec
        language = lang

        caps = m.capabilities
        send({
            "status": "ready",
            "model": model_id,
            "device": str(m.backend),
            "max_audio_ms": getattr(caps, "max_audio_ms", 0),
            "max_timestamp_kind": getattr(caps, "max_timestamp_kind", None),
        })
    except Exception as e:
        send_error("Capture model init failed: %s" % e)


def _decode_pcm16(audio_b64):
    raw = base64.b64decode(audio_b64)
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def transcribe_window(req_id, audio_b64, lang):
    if session is None:
        send_error("Capture model not initialized", req_id)
        return
    try:
        import transcribe_cpp as tc

        t0 = time.monotonic()
        pcm = _decode_pcm16(audio_b64)

        kw = {"task": "transcribe", "timestamps": "segment"}
        if lang or language:
            kw["language"] = lang or language

        # condition_on_prev_tokens=False for whisper families: every window here
        # is decoded ALONE, and whisper's classic long-form failure is carrying
        # hallucinated context across a silence. Other families take no such
        # option and must not be handed one.
        if model_spec.get("whisper"):
            kw["family"] = tc.WhisperRunOptions(condition_on_prev_tokens=False)

        result = session.run(pcm, **kw)

        segments = [
            {"text": s.text, "t0_ms": s.t0_ms, "t1_ms": s.t1_ms}
            for s in (result.segments or [])
        ]
        send({
            "id": req_id,
            "text": (result.text or "").strip(),
            "segments": segments,
            "duration_ms": int((time.monotonic() - t0) * 1000),
        })
    except Exception as e:
        # One window's failure must never kill the worker: the caller marks that
        # window failed and moves on, and the rest of the backlog still drains.
        send_error("transcribe_window failed: %s" % e, req_id)


def main():
    sys.stderr.write("[Capture STT] worker started\n")
    sys.stderr.flush()
    send({"status": "started"})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError as e:
            send_error("Invalid JSON: %s" % e)
            continue

        cmd = msg.get("cmd")
        if cmd == "init":
            init_model(
                msg.get("model", ""),
                msg.get("backend", "auto"),
                msg.get("gpu_device", 0),
                msg.get("language"),
            )
        elif cmd == "transcribe_window":
            transcribe_window(msg.get("id", "unknown"), msg.get("audio", ""), msg.get("language"))
        elif cmd == "ping":
            send({"status": "pong", "model": model_name})
        elif cmd == "shutdown":
            send({"status": "shutdown"})
            break
        else:
            send_error("Unknown command: %s" % cmd)

    sys.stderr.write("[Capture STT] worker shutting down\n")
    sys.stderr.flush()


if __name__ == "__main__":
    main()
