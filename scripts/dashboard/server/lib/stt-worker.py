"""
Persistent STT worker process for server-side speech-to-text.
Communicates via stdin/stdout using line-delimited JSON.

Protocol:
  -> {"cmd":"init","model":"tiny","language":"en"}
  <- {"status":"ready","model":"tiny"}

  -> {"cmd":"transcribe","id":"req-1","audio":"<base64 PCM16 16kHz mono>","samples":<int>,"language":"en"}
  <- {"id":"req-1","text":"transcribed text","duration_ms":<int>}
  (language is optional per-request; decoding language can change without
  reinitializing the model. Omitted -> defaults to "en".)

  -> {"cmd":"stream_feed","id":"conn-1","audio":"<base64 PCM16 16kHz mono>"}
  <- {"id":"conn-1","type":"partial","committed":"...","tentative":"..."}
  <- {"id":"conn-1","error":"stream_feed failed: ..."}   (turn dropped, worker lives)

  -> {"cmd":"stream_finalize","id":"conn-1"}
  <- {"id":"conn-1","type":"final","text":"...","duration_ms":<int>}
  <- {"id":"conn-1","type":"final","text":"","reason":"no_stream"|"not_owner"}
  (`reason` marks an empty final the worker DISCARDED -- there was no live
  stream, or this session had been preempted -- as opposed to a real turn that
  simply committed no words, which is empty with NO reason. Without it the two
  are identical on the wire and a broken worker reads as a silent user.)

  -> {"cmd":"shutdown"}
  <- {"status":"shutdown"}

transcribe.cpp is the ONLY engine. Model ids are dispatched at init time:
  - transcribe.cpp ids ('parakeet-unified-en-0.6b', 'nemotron-3.5-asr-streaming-0.6b')
    -> transcribe_cpp (ggml; CPU/Vulkan). GGUF downloaded from the HF hub on
    first load. Offline decode-on-pause via Session.run() plus a live streaming
    path (stream_feed / stream_finalize / stream_reset). Requires: transcribe-cpp
    (see stt-worker-requirements.txt).
  - Any other model id fails LOUD (send_error). There is no onnx-asr / whisper
    fallback -- a wrong id is a configuration error, surfaced immediately.
"""
import sys
import json
import base64
import time
import struct
import os
import numpy as np

# Force UTF-8 on Windows
if sys.platform == 'win32':
    import codecs
    sys.stdout = codecs.getwriter('utf-8')(sys.stdout.buffer)
    sys.stderr = codecs.getwriter('utf-8')(sys.stderr.buffer)


def send(obj):
    line = json.dumps(obj, ensure_ascii=True)
    sys.stdout.write(line + '\n')
    sys.stdout.flush()


def send_error(msg, req_id=None):
    obj = {"error": msg}
    if req_id:
        obj["id"] = req_id
    send(obj)


def _missing_dep_message(pkg_name, pip_spec):
    # Point the user at the EXACT interpreter this worker runs under. The
    # dashboard spawns whatever `python`/`python3` is first on PATH (often a
    # conda env), so a bare `uv pip install` or `pip install` can silently
    # target a DIFFERENT environment and leave this worker still broken. Using
    # sys.executable makes the command install into the env that actually
    # failed the import.
    return (
        f"{pkg_name} not installed in this interpreter ({sys.executable}). "
        f'Run: "{sys.executable}" -m pip install "{pip_spec}"'
    )


model = None
model_name = None
engine = None  # "transcribe_cpp" (the only engine)

# transcribe.cpp (ggml) session + resolved language + spec + live stream, set at
# init for the transcribe_cpp engine only. tc_stream holds the ONE active
# streaming turn (begun lazily on the first stream_feed, reset on finalize).
tc_session = None
tc_lang = None
tc_spec = None
tc_stream = None
# The session id (WebSocket req_id) that owns the ONE active stream. Only ONE
# turn can be live at a time; if a DIFFERENT session feeds while a stream is
# active it PREEMPTS the owner (last active session wins -- e.g. push-to-talk
# dictation preempts the always-on Phoenix wake capture) rather than resuming
# the owner's turn and cross-contaminating the two utterances.
tc_stream_owner = None
_tc_log_installed = False

# Model ids that select the transcribe.cpp (ggml) engine. Each maps to a GGUF
# on the Hugging Face hub (downloaded + cached on first load) plus the language
# run() needs. parakeet-unified is English-only and takes no language; nemotron
# is multilingual and detects the language when given none. A model id that is not in this
# table fails fast via send_error in init_model -- there is no silent fallback.
TRANSCRIBE_CPP_MODELS = {
    "parakeet-unified-en-0.6b": {
        "repo": "handy-computer/parakeet-unified-en-0.6b-gguf",
        "filename": "parakeet-unified-en-0.6b-Q8_0.gguf",
        "language": None,  # English-only; run() needs no language
        "license": "CC-BY-4.0 (NVIDIA Parakeet-Unified-EN)",
        # Buffered streaming (L,C,R) in ms. Parakeet-unified recomputes the whole
        # 5.6s left context on EVERY step, so a small chunk is CPU-murder:
        # (70,2,2)=160ms chunk is ~37x realtime overhead and cannot sustain
        # realtime on this box (esp. with the always-on wake ONNX contending for
        # the GPU) -- the worker backs up and the final lands ~30s late.
        # (70,7,7)=560ms chunk is ~11x overhead (3.4x less): measured at realtime
        # it keeps up with headroom -- first partial ~1.6s, final ~0.2s after
        # stop. (If it still lags under heavy GPU contention, (70,13,13) has ~7x
        # overhead / 2x more headroom at the cost of a ~3.2s first partial.)
        "stream": {"kind": "buffered", "left_ms": 5600, "chunk_ms": 560, "right_ms": 560},
    },
    "nemotron-3.5-asr-streaming-0.6b": {
        "repo": "handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf",
        "filename": "nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
        # None = the model detects the spoken language itself (voice.json
        # language 'auto'). Measured 2026-11-29 on this box: en, de, pt, es, it,
        # nl and fr clips all transcribed in their own language, streaming and
        # offline. It was pinned to "en-US" before, so a non-English voice.json
        # language selected this model and still decoded English.
        "language": None,
        "license": "OpenMDW-1.1 (NVIDIA Nemotron-3.5)",
        # Cache-aware streaming: att_context_right in {0,3,6,13}; 3 = 240ms lookahead.
        "stream": {"kind": "cache_aware", "att_right": 3},
    },
}


def _resolve_gguf(spec):
    # Download-on-first-use into the standard HF hub cache. hf_hub_download
    # resumes a partial download and returns the cached path on subsequent loads.
    from huggingface_hub import hf_hub_download
    return hf_hub_download(repo_id=spec["repo"], filename=spec["filename"])


def _stream_family_ext(spec):
    import transcribe_cpp as tc
    s = spec["stream"]
    if s["kind"] == "buffered":
        return tc.ParakeetBufferedStreamOptions(
            left_ms=s["left_ms"], chunk_ms=s["chunk_ms"], right_ms=s["right_ms"])
    # cache_aware: att_context_right in the model's trained menu {0,3,6,13}
    return tc.ParakeetStreamOptions(att_context_right=s["att_right"])


def _reset_stream():
    """Discard the active stream (turn abandoned before finalize, e.g. the
    session was torn down mid-utterance). The next stream_feed begins fresh."""
    global tc_stream, tc_stream_owner
    if tc_stream is not None:
        try:
            tc_stream.reset()
        except Exception:
            pass
        tc_stream = None
    tc_stream_owner = None


def _begin_stream():
    """Begin a fresh streaming turn. A transcribe.cpp Stream is ONE utterance --
    after finalize()/reset() it cannot be fed again -- so every turn begins a new
    one (lazily, on its first feed). Any leftover stream is discarded first so an
    abandoned turn can never be resumed."""
    global tc_stream
    _reset_stream()
    family = _stream_family_ext(tc_spec)
    tc_stream = tc_session.stream(language=tc_lang or None, family=family)


def stream_feed(req_id, audio_b64):
    """Feed one PCM chunk into the live stream and emit an interim partial when
    the committed/tentative text changes."""
    global tc_stream, tc_stream_owner
    if engine != "transcribe_cpp":
        send_error("stream_feed requires a transcribe.cpp streaming model", req_id)
        return
    try:
        # Owner-tracked preemption: a fresh stream begins when there is none OR
        # when a DIFFERENT session feeds (last active session wins). _begin_stream
        # discards any leftover stream first, so the preempted owner's turn is
        # dropped rather than resumed for this session's audio.
        if tc_stream is None or req_id != tc_stream_owner:
            _begin_stream()
            tc_stream_owner = req_id
        audio = _decode_pcm16_to_float32(audio_b64)
        if audio.size == 0:
            return
        update = tc_stream.feed(audio)
        if update.committed_changed or update.tentative_changed:
            txt = tc_stream.text()
            send({"id": req_id, "type": "partial",
                  "committed": txt.committed, "tentative": txt.tentative})
    except Exception as e:
        # One turn's error must never kill the worker: report it, then RESET the
        # stream through _reset_stream() while the reference is still held.
        # Nulling tc_stream alone is not a recovery -- a transcribe.cpp Stream
        # stays BEGUN on the session until reset(), so dropping the Python
        # reference leaves the native stream open with nothing able to close it:
        # _reset_stream() no-ops on a None stream and the stream_reset command
        # requires an owner that is now None. Every later _begin_stream then
        # raises "a stream is already begun", lands back here and re-nulls, and
        # the worker is wedged for the life of the process (measured
        # 2026-08-18: 11 partials, then silence, then empty finals in ~1ms
        # forever; only a respawn cleared it).
        send({"id": req_id, "error": f"stream_feed failed: {str(e)}"})
        _reset_stream()


def stream_finalize(req_id):
    """Flush the live stream, emit the final committed text, and reset so the
    next feed begins a fresh turn."""
    global tc_stream, tc_stream_owner
    # Only the CURRENT owner may finalize the live stream. A non-owner session
    # that was preempted still sends its finalize; it gets an empty final and
    # must NOT touch the active stream/owner (the current owner keeps streaming).
    # An empty final from HERE carries a `reason`, because "" alone is
    # indistinguishable from a real turn that committed no words -- which is how
    # a wedged worker looked exactly like a silent user. The worker knows which
    # of the two cases it is in, so it says so; a final produced by an actual
    # finalize() below never carries a reason, whatever its text.
    if tc_stream is None:
        send({"id": req_id, "type": "final", "text": "", "reason": "no_stream"})
        return
    if req_id != tc_stream_owner:
        send({"id": req_id, "type": "final", "text": "", "reason": "not_owner"})
        return
    try:
        t0 = time.monotonic()
        tc_stream.finalize()
        text = (tc_stream.text().committed or "").strip()
        send({"id": req_id, "type": "final", "text": text,
              "duration_ms": int((time.monotonic() - t0) * 1000)})
    except Exception as e:
        send({"id": req_id, "error": f"stream_finalize failed: {str(e)}"})
    finally:
        try:
            if tc_stream is not None:
                tc_stream.reset()
        except Exception:
            pass
        tc_stream = None
        tc_stream_owner = None


def _init_transcribe_cpp(model_id):
    global model, model_name, engine, tc_session, tc_lang, tc_spec, _tc_log_installed
    import transcribe_cpp as tc

    # Route ALL native (ggml/Vulkan) log output to stderr so the stdout JSON
    # protocol is never corrupted. Installed once; later inits just swap nothing.
    if not _tc_log_installed:
        tc.set_log_callback(lambda level, msg: sys.stderr.write(f"[transcribe.cpp] {msg}\n"))
        _tc_log_installed = True

    spec = TRANSCRIBE_CPP_MODELS[model_id]
    backend = os.environ.get("STT_BACKEND", "auto")  # auto -> Vulkan if present, else CPU
    sys.stderr.write(f"[STT Worker] Loading transcribe.cpp model '{model_id}' (backend={backend})...\n")
    sys.stderr.flush()

    gguf = _resolve_gguf(spec)
    m = tc.Model(gguf, backend=backend)
    caps = m.capabilities
    tc_session = m.session()
    tc_lang = spec.get("language")
    tc_spec = spec

    model = m
    model_name = model_id
    engine = "transcribe_cpp"

    sys.stderr.write(
        f"[STT Worker] Model '{model_id}' loaded on {m.backend} "
        f"(streaming={caps.supports_streaming})\n")
    sys.stderr.flush()

    send({"status": "ready", "model": model_id, "device": str(m.backend),
          "streaming": bool(caps.supports_streaming)})


def init_model(model_size, language="en"):
    try:
        if model_size in TRANSCRIBE_CPP_MODELS:
            try:
                _init_transcribe_cpp(model_size)
            except ImportError as e:
                # _resolve_gguf imports huggingface_hub; blaming transcribe-cpp for
                # that sent the owner after the wrong package.
                if e.name == "huggingface_hub":
                    send_error(_missing_dep_message("huggingface_hub", "huggingface_hub"))
                else:
                    send_error(_missing_dep_message("transcribe-cpp", "transcribe-cpp==0.1.3"))
        else:
            # transcribe.cpp is the only engine -- an unknown id is a config
            # error, surfaced immediately (no onnx-asr / whisper fallback).
            send_error(f"Unknown/unsupported STT model: {model_size}")
    except Exception as e:
        send_error(f"Model init failed: {str(e)}")


def _decode_pcm16_to_float32(audio_b64):
    raw_bytes = base64.b64decode(audio_b64)
    pcm16 = np.frombuffer(raw_bytes, dtype=np.int16)
    return pcm16.astype(np.float32) / 32768.0


def transcribe_audio(req_id, audio_b64, num_samples, language="en"):
    global model
    if model is None:
        send_error("Model not initialized", req_id)
        return

    try:
        t0 = time.monotonic()
        audio = _decode_pcm16_to_float32(audio_b64)

        if engine == "transcribe_cpp":
            # Offline decode-on-pause via the ggml engine. run() takes 16 kHz
            # mono float32 PCM (already decoded above). The live streaming path
            # is handled by stream_feed / stream_finalize.
            kw = {"language": tc_lang} if tc_lang else {}
            result = tc_session.run(audio, **kw)
            text = (result.text or "").strip()
        else:
            send_error(f"Unknown engine for loaded model: {engine}", req_id)
            return

        duration_ms = int((time.monotonic() - t0) * 1000)
        send({"id": req_id, "text": text, "duration_ms": duration_ms})

    except Exception as e:
        send_error(f"Transcription failed: {str(e)}", req_id)


def apply_high_qos():
    """Opt this process out of Windows power throttling (E-core demotion).
    Performance only: a failure is logged loudly and the worker carries on."""
    try:
        from win_qos import set_high_qos
        applied = set_high_qos()
        sys.stderr.write("[STT Worker] high QoS (power throttling off)\n" if applied else "[STT Worker] high QoS skipped (not Windows)\n")
    except Exception as e:
        sys.stderr.write(f"[STT Worker] WARNING: high QoS FAILED, worker may be throttled to E-cores: {e!r}\n")
    sys.stderr.flush()


def main():
    apply_high_qos()
    sys.stderr.write("[STT Worker] Started, waiting for commands...\n")
    sys.stderr.flush()
    send({"status": "started"})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        try:
            msg = json.loads(line)
        except json.JSONDecodeError as e:
            send_error(f"Invalid JSON: {str(e)}")
            continue

        cmd = msg.get("cmd")

        if cmd == "init":
            model_size = msg.get("model", "tiny")
            language = msg.get("language", "en")
            init_model(model_size, language)

        elif cmd == "transcribe":
            req_id = msg.get("id", "unknown")
            audio_b64 = msg.get("audio", "")
            num_samples = msg.get("samples", 0)
            language = msg.get("language", "en")
            transcribe_audio(req_id, audio_b64, num_samples, language)

        elif cmd == "stream_feed":
            stream_feed(msg.get("id", "unknown"), msg.get("audio", ""))

        elif cmd == "stream_finalize":
            stream_finalize(msg.get("id", "unknown"))

        elif cmd == "stream_reset":
            # Owner-scoped, exactly like stream_finalize above. EVERY session
            # resets on teardown (StreamingSession.destroy -> streamReset(this.id))
            # and there is ONE stream for the whole worker, so an unguarded reset
            # let a session on ANOTHER connection discard the live owner's
            # utterance mid-word -- the owner's finalize then returned the tail,
            # or nothing at all. The id has always been on the wire; it was the
            # worker that ignored it.
            if msg.get("id") == tc_stream_owner:
                _reset_stream()

        elif cmd == "ping":
            send({"status": "pong", "model": model_name})

        elif cmd == "shutdown":
            send({"status": "shutdown"})
            break

        else:
            send_error(f"Unknown command: {cmd}")

    sys.stderr.write("[STT Worker] Shutting down\n")
    sys.stderr.flush()


if __name__ == "__main__":
    main()
