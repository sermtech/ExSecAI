"""
Phase 1 worker test (ATDD red-first): the stt-worker.py transcribe.cpp OFFLINE
branch. Drives the real worker over its stdin/stdout JSON protocol with a STUB
transcribe_cpp + huggingface_hub injected via PYTHONPATH (no GPU, no download).

Asserts:
  - init {model: parakeet-unified-en-0.6b} -> {status:ready, streaming:true, device}
  - transcribe -> {id, text, duration_ms} using the stub's offline run()
  - a missing-dep path fails LOUD (send_error), never falls back to whisper
  - EVERY stdout line is valid protocol JSON (ggml/Vulkan banners must be stderr)

Run:  python3 test/stt-worker-transcribe-cpp.test.py
Exit 0 = pass.
"""
import base64
import json
import os
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

WORKER = Path(__file__).resolve().parent.parent / "scripts" / "dashboard" / "server" / "lib" / "stt-worker.py"

# The stub models TWO native invariants that the worker must respect. Both are
# properties of transcribe.cpp itself, not of this test:
#   1. A Session holds ONE begun Stream. Session.stream() RAISES (InvalidArgument)
#      while the previous stream is neither finalized nor reset -- dropping the
#      Python reference does NOT end the native stream. An earlier version of this
#      stub happily handed out a second stream, which is exactly why no test caught
#      the wedged-worker defect: the worker's stream_feed error path nulled
#      tc_stream without resetting it, and against a permissive stub that read as
#      a clean recovery.
#   2. Silence commits nothing. A stream can be perfectly healthy and finalize with
#      empty text, which must stay distinguishable from "there was no stream".
STUB_TRANSCRIBE_CPP = '''
class InvalidArgument(Exception):
    pass
class _Caps:
    supports_streaming = True
    languages = ["en"]
class _Result:
    def __init__(self, text): self.text = text
class _Update:
    def __init__(self, cc, tc): self.committed_changed = cc; self.tentative_changed = tc
class _Text:
    def __init__(self, committed, tentative): self.committed = committed; self.tentative = tentative
class _Stream:
    def __init__(self, language=None, family=None):
        self._words = []; self.language = language; self.family = family
        self.active = True  # begun natively until finalize() or reset()
    def feed(self, pcm):
        if not self.active:
            raise InvalidArgument("stream is not active")
        if not any(float(s) != 0.0 for s in pcm):
            return _Update(False, False)  # silence commits nothing
        self._words.append("word%d" % (len(self._words) + 1))
        return _Update(True, False)
    def text(self): return _Text(" ".join(self._words), "")
    def finalize(self):
        if not self.active:
            raise InvalidArgument("stream is not active")
        self.active = False
        return _Update(True, False)
    def reset(self):
        self._words = []; self.active = False
class _Session:
    def __init__(self): self._live = None
    def run(self, pcm, **kw):
        n = len(pcm) if hasattr(pcm, "__len__") else 0
        return _Result(f"STUB {n} samples lang={kw.get('language')}")
    def stream(self, *, language=None, family=None):
        if self._live is not None and self._live.active:
            raise InvalidArgument(
                "a stream is already begun on this session; finalize() or reset() it first")
        self._live = _Stream(language=language, family=family)
        return self._live
class Model:
    def __init__(self, path, backend="auto"):
        self.path = path; self.backend = "CPU-stub"
        self.arch = "parakeet"; self.variant = "unified-en"
        self.capabilities = _Caps()
    def session(self): return _Session()
def ParakeetBufferedStreamOptions(**kw): return ("buffered", kw)
def ParakeetStreamOptions(**kw): return ("cache_aware", kw)
def set_log_callback(handler): pass
def backends(): return []
'''

STUB_HF = '''
def hf_hub_download(repo_id, filename, **kw):
    return f"/fake/{repo_id.replace('/', '_')}__{filename}"
'''


def _pcm16_b64(n_samples):
    return base64.b64encode(struct.pack("<%dh" % n_samples, *([1000] * n_samples))).decode()


def _silence_b64(n_samples):
    """All-zero PCM: a turn the model hears but commits no words from."""
    return base64.b64encode(struct.pack("<%dh" % n_samples, *([0] * n_samples))).decode()


def run_worker(env_extra, messages):
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", **env_extra}
    proc = subprocess.Popen(
        [sys.executable, "-X", "utf8", str(WORKER)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env=env, text=True, encoding="utf-8",
    )
    inp = "".join(json.dumps(m) + "\n" for m in messages) + json.dumps({"cmd": "shutdown"}) + "\n"
    out, err = proc.communicate(inp, timeout=60)
    return out, err


def parse_lines(out):
    lines = [l for l in out.splitlines() if l.strip()]
    parsed = []
    for l in lines:
        parsed.append(json.loads(l))  # raises if any stdout line is not JSON (purity)
    return parsed


def validate_stub():
    """VALIDATE THE INSTRUMENT before trusting any assertion made through it.
    An unvalidated stub is not evidence: if Session.stream() tolerates a re-begin,
    every test below passes whether or not the worker resets the native stream."""
    ns = {}
    exec(STUB_TRANSCRIBE_CPP, ns)  # noqa: S102 - the stub is this file's own source
    InvalidArgument = ns["InvalidArgument"]

    sess = ns["Model"]("/fake", backend="cpu").session()
    s1 = sess.stream(language=None, family=None)
    try:
        sess.stream(language=None, family=None)
        raise AssertionError("stub allows a re-begin while a stream is live "
                             "-- it does not model transcribe.cpp and proves nothing")
    except InvalidArgument:
        pass
    # dropping the PYTHON reference must NOT unblock it (the whole defect)
    del s1
    try:
        sess.stream(language=None, family=None)
        raise AssertionError("stub let a dropped reference end the native stream")
    except InvalidArgument:
        pass
    # reset() ends it; so does finalize()
    sess._live.reset()
    s2 = sess.stream(language=None, family=None)
    s2.finalize()
    sess.stream(language=None, family=None)  # must not raise
    # silence commits nothing; audio does
    s3 = sess._live
    assert s3.feed([0.0, 0.0]).committed_changed is False, "stub commits on silence"
    assert s3.feed([0.5, -0.5]).committed_changed is True, "stub ignores real audio"
    print("OK  instrument: stub raises InvalidArgument on re-begin without "
          "finalize/reset, and commits nothing on silence")


def main():
    validate_stub()
    tmp = Path(tempfile.mkdtemp())
    (tmp / "transcribe_cpp.py").write_text(STUB_TRANSCRIBE_CPP, encoding="utf-8")
    (tmp / "huggingface_hub.py").write_text(STUB_HF, encoding="utf-8")
    env_extra = {"PYTHONPATH": str(tmp) + os.pathsep + os.environ.get("PYTHONPATH", "")}

    # --- happy path: init + transcribe on the transcribe.cpp offline branch ---
    out, err = run_worker(env_extra, [
        {"cmd": "init", "model": "parakeet-unified-en-0.6b"},
        {"cmd": "transcribe", "id": "r1", "audio": _pcm16_b64(8000), "samples": 8000},
    ])
    msgs = parse_lines(out)  # purity assertion happens here
    ready = next((m for m in msgs if m.get("status") == "ready"), None)
    assert ready, f"no ready message. stdout={out!r} stderr={err[-400:]!r}"
    assert ready["model"] == "parakeet-unified-en-0.6b", ready
    assert ready.get("streaming") is True, f"ready must report streaming capability: {ready}"
    assert ready.get("device"), f"ready must report device: {ready}"
    res = next((m for m in msgs if m.get("id") == "r1"), None)
    assert res and "text" in res, f"no transcribe result: {out!r}"
    assert "STUB 8000 samples" in res["text"], f"offline run() not used: {res}"
    assert "duration_ms" in res, res
    print("OK  happy path: ready(streaming) + offline transcribe, stdout pure JSON")

    # --- fail-fast: missing dep must send_error, NOT silently load whisper ---
    # point transcribe_cpp import at a dir with a broken module
    bad = Path(tempfile.mkdtemp())
    (bad / "transcribe_cpp.py").write_text("raise ImportError('no native lib')\n", encoding="utf-8")
    out2, err2 = run_worker(
        {"PYTHONPATH": str(bad) + os.pathsep + os.environ.get("PYTHONPATH", "")},
        [{"cmd": "init", "model": "parakeet-unified-en-0.6b"}],
    )
    msgs2 = parse_lines(out2)
    err_msg = next((m for m in msgs2 if "error" in m), None)
    assert err_msg, f"missing-dep must emit an error, got {out2!r}"
    assert "transcribe-cpp" in err_msg["error"], err_msg
    assert not any(m.get("status") == "ready" for m in msgs2), "must NOT fall back to another engine"
    print("OK  fail-fast: missing dep -> loud error, no silent fallback")

    # --- the error names the package that is ACTUALLY missing ---
    # transcribe_cpp imports fine; huggingface_hub (the GGUF resolver) does not.
    # The old message blamed transcribe-cpp, which sent the owner after the wrong fix.
    nohf = Path(tempfile.mkdtemp())
    (nohf / "transcribe_cpp.py").write_text(STUB_TRANSCRIBE_CPP, encoding="utf-8")
    (nohf / "huggingface_hub.py").write_text("raise ModuleNotFoundError(\"No module named 'huggingface_hub'\", name='huggingface_hub')\n", encoding="utf-8")
    out3, _err3 = run_worker(
        {"PYTHONPATH": str(nohf) + os.pathsep + os.environ.get("PYTHONPATH", "")},
        [{"cmd": "init", "model": "parakeet-unified-en-0.6b"}],
    )
    msgs3 = parse_lines(out3)
    err3 = next((m for m in msgs3 if "error" in m), None)
    assert err3, f"missing huggingface_hub must emit an error, got {out3!r}"
    assert "huggingface_hub not installed" in err3["error"], err3
    assert "transcribe-cpp not installed" not in err3["error"], err3
    assert not any(m.get("status") == "ready" for m in msgs3), msgs3
    print("OK  missing huggingface_hub is reported as huggingface_hub, not transcribe-cpp")
    if sys.platform == "win32":
        assert "[STT Worker] high QoS (power throttling off)" in err2, f"worker must opt out of power throttling at startup: {err2!r}"
        print("OK  worker opts itself out of Windows power throttling at startup")

    # --- unknown model id fails LOUD (onnx-asr / whisper engines removed) ---
    # an id outside TRANSCRIBE_CPP_MODELS must send_error and never go ready --
    # there is no faster-whisper / onnx-asr fallback anymore.
    for unknown in ("parakeet-v3", "base"):
        out_u, err_u = run_worker(env_extra, [{"cmd": "init", "model": unknown}])
        msgs_u = parse_lines(out_u)
        err_u_msg = next((m for m in msgs_u if "error" in m), None)
        assert err_u_msg, f"unknown model '{unknown}' must emit an error, got {out_u!r}"
        assert "Unknown/unsupported STT model" in err_u_msg["error"], err_u_msg
        assert not any(m.get("status") == "ready" for m in msgs_u), \
            f"unknown model '{unknown}' must NOT load any engine: {out_u!r}"
    print("OK  fail-loud: unknown model id -> error, engines removed, no fallback")

    # --- streaming: stream_feed emits partials, stream_finalize emits final ---
    out3, err3 = run_worker(env_extra, [
        {"cmd": "init", "model": "parakeet-unified-en-0.6b"},
        {"cmd": "stream_feed", "id": "s1", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_feed", "id": "s1", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_finalize", "id": "s1"},
    ])
    msgs3 = parse_lines(out3)
    partials = [m for m in msgs3 if m.get("type") == "partial" and m.get("id") == "s1"]
    final = next((m for m in msgs3 if m.get("type") == "final" and m.get("id") == "s1"), None)
    assert len(partials) >= 1, f"expected interim partials, got {out3!r}"
    assert partials[-1].get("committed"), f"partial must carry committed text: {partials[-1]}"
    assert final and final.get("text"), f"no final text: {out3!r}"
    print(f"OK  streaming: {len(partials)} partial(s) + final={final['text']!r}")

    # --- second streaming turn works (multi-turn re-begin, spike bug guard) ---
    out4, err4 = run_worker(env_extra, [
        {"cmd": "init", "model": "parakeet-unified-en-0.6b"},
        {"cmd": "stream_feed", "id": "t1", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_finalize", "id": "t1"},
        {"cmd": "stream_feed", "id": "t2", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_finalize", "id": "t2"},
    ])
    msgs4 = parse_lines(out4)
    finals = [m for m in msgs4 if m.get("type") == "final"]
    assert len(finals) == 2 and all(f.get("text") for f in finals), f"multi-turn failed: {out4!r}"
    assert not any("error" in m for m in msgs4), f"multi-turn raised: {out4!r}"
    print("OK  streaming multi-turn: turn 2 re-begins cleanly")

    # --- stream_reset discards an abandoned turn (no cross-contamination) ---
    # Driven with ONE id throughout, which is the case reset actually exists for:
    # createStreamingSession REPLACES a session of the same id (a second stt_start
    # on one connection), destroying the old one mid-utterance. A different id
    # would prove nothing here -- it preempts on its own (see the case below), so
    # this read as green whether or not reset did anything at all.
    out5, err5 = run_worker(env_extra, [
        {"cmd": "init", "model": "parakeet-unified-en-0.6b"},
        {"cmd": "stream_feed", "id": "r1", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_reset", "id": "r1"},  # that session torn down mid-utterance
        {"cmd": "stream_feed", "id": "r1", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_finalize", "id": "r1"},
    ])
    msgs5 = parse_lines(out5)
    final5 = next((m for m in msgs5 if m.get("type") == "final"), None)
    # after reset, the second feed begins a FRESH stream -> exactly one word,
    # not "word1 word2" (which would prove the abandoned stream was resumed).
    assert final5 and final5["text"] == "word1", f"stream_reset did not discard the turn: {final5}"
    print("OK  stream_reset: abandoned turn discarded, next feed begins fresh")

    # --- preemption: two concurrent sessions, last active owner wins ---
    # Session A streams, then session B (a DIFFERENT id) streams while A is still
    # active. B must PREEMPT A (begin a fresh stream) rather than resume A's turn.
    # A's finalize -> "" (it was preempted); B's finalize -> only B's own feeds.
    out6, err6 = run_worker(env_extra, [
        {"cmd": "init", "model": "parakeet-unified-en-0.6b"},
        {"cmd": "stream_feed", "id": "A", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_feed", "id": "A", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_feed", "id": "B", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_finalize", "id": "A"},
        {"cmd": "stream_finalize", "id": "B"},
    ])
    msgs6 = parse_lines(out6)
    final_a = next((m for m in msgs6 if m.get("type") == "final" and m.get("id") == "A"), None)
    final_b = next((m for m in msgs6 if m.get("type") == "final" and m.get("id") == "B"), None)
    assert final_a is not None, f"no final for preempted session A: {out6!r}"
    assert final_a["text"] == "", f"preempted A must finalize empty, got {final_a!r}"
    assert final_b is not None and final_b.get("text"), f"no final for owner session B: {out6!r}"
    # B fed exactly once into its OWN fresh stream -> "word1". If B had resumed A's
    # stream (the bug), it would read "word1 word2 word3" -- A's two words + B's one.
    assert final_b["text"] == "word1", \
        f"B's final must reflect ONLY B's feeds, not A's: {final_b!r}"
    assert "word2" not in final_b["text"] and "word3" not in final_b["text"], \
        f"B's text leaked A's words (cross-contamination): {final_b!r}"
    # The two sessions never share committed text.
    assert final_a["text"] != final_b["text"] or final_b["text"] == "", \
        f"A and B shared final text: A={final_a!r} B={final_b!r}"
    print("OK  preemption: concurrent B preempts A, no cross-contamination")

    # --- stream_reset is OWNER-SCOPED, like stream_finalize ---
    # The worker holds ONE stream for the whole process, and EVERY session resets
    # on teardown (StreamingSession.destroy -> streamReset(this.id)) -- including
    # sessions on other connections, which are torn down on any disconnect. An
    # unguarded reset therefore let an unrelated teardown discard the live
    # owner's utterance mid-word: its finalize then returned only the tail, or
    # nothing at all, which reads as "STT worked but nothing happened".
    out7, err7 = run_worker(env_extra, [
        {"cmd": "init", "model": "parakeet-unified-en-0.6b"},
        {"cmd": "stream_feed", "id": "owner", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_feed", "id": "owner", "audio": _pcm16_b64(4000), "samples": 4000},
        # A DIFFERENT session is torn down while "owner" is still speaking.
        {"cmd": "stream_reset", "id": "someone-else"},
        {"cmd": "stream_finalize", "id": "owner"},
    ])
    msgs7 = parse_lines(out7)
    final7 = next((m for m in msgs7 if m.get("type") == "final" and m.get("id") == "owner"), None)
    assert final7 is not None, f"no final for the live owner: {out7!r}"
    assert final7["text"] == "word1 word2", \
        f"a non-owner teardown destroyed the live stream: {final7!r}"
    print("OK  stream_reset: a non-owner teardown leaves the live owner streaming")

    # --- a stream_feed ERROR must not wedge the worker for its whole life ---
    # The native stream stays BEGUN on the session until reset(); dropping the
    # Python reference does not end it. So an error path that only nulls
    # tc_stream leaves the session unable to begin another stream: every later
    # feed raises inside _begin_stream, lands back in the same handler, and
    # re-nulls -- 11 partials then silence, then an empty final in 1ms, for the
    # life of the process (measured in production 2026-08-18; only a respawn
    # cleared it). The recovery routes are all closed by then: _reset_stream()
    # no-ops on a None stream and stream_reset requires an owner that is None.
    out8, err8 = run_worker(env_extra, [
        {"cmd": "init", "model": "parakeet-unified-en-0.6b"},
        {"cmd": "stream_feed", "id": "w1", "audio": _pcm16_b64(4000), "samples": 4000},
        # invalid base64 -> raises inside the try, after the stream was begun
        {"cmd": "stream_feed", "id": "w1", "audio": "not_base64!!", "samples": 4000},
        {"cmd": "stream_feed", "id": "w1", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_finalize", "id": "w1"},
    ])
    msgs8 = parse_lines(out8)
    errs8 = [m for m in msgs8 if "error" in m]
    assert len(errs8) == 1, \
        f"expected exactly ONE error (the bad payload), got {len(errs8)}: {out8!r}"
    assert "stream_feed failed" in errs8[0]["error"], errs8[0]
    # the feed AFTER the error must reach the model again
    post = [m for m in msgs8 if m.get("type") == "partial"]
    assert len(post) >= 2, \
        f"worker wedged: no partial after the error turn, got {len(post)}: {out8!r}"
    final8 = next((m for m in msgs8 if m.get("type") == "final" and m.get("id") == "w1"), None)
    assert final8 is not None, f"no final after recovery: {out8!r}"
    assert final8.get("text"), \
        f"empty final after a recovered feed error -- the worker is wedged: {final8!r}"
    print(f"OK  feed error recovers: 1 error, then a live turn -> final={final8['text']!r}")

    # --- an empty final must say WHY it is empty ---
    # A finalize with no live stream and a healthy turn that committed nothing
    # both send text:"" -- indistinguishable on the wire, which is how a wedged
    # worker looked exactly like a silent user. Only the empty-because-there-was-
    # no-stream cases carry a reason.
    out9, err9 = run_worker(env_extra, [
        {"cmd": "init", "model": "parakeet-unified-en-0.6b"},
        {"cmd": "stream_finalize", "id": "n1"},  # nothing was ever fed
    ])
    msgs9 = parse_lines(out9)
    final9 = next((m for m in msgs9 if m.get("type") == "final" and m.get("id") == "n1"), None)
    assert final9 is not None, f"no final for a finalize with no stream: {out9!r}"
    assert final9.get("text") == "", final9
    assert final9.get("reason") == "no_stream", \
        f"an empty final with no live stream must say so: {final9!r}"

    # a preempted (non-owner) session is a DIFFERENT empty: the worker knows which
    out10, err10 = run_worker(env_extra, [
        {"cmd": "init", "model": "parakeet-unified-en-0.6b"},
        {"cmd": "stream_feed", "id": "P", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_feed", "id": "Q", "audio": _pcm16_b64(4000), "samples": 4000},
        {"cmd": "stream_finalize", "id": "P"},
        {"cmd": "stream_finalize", "id": "Q"},
    ])
    msgs10 = parse_lines(out10)
    final_p = next((m for m in msgs10 if m.get("type") == "final" and m.get("id") == "P"), None)
    final_q = next((m for m in msgs10 if m.get("type") == "final" and m.get("id") == "Q"), None)
    assert final_p and final_p.get("text") == "", final_p
    assert final_p.get("reason") == "not_owner", \
        f"a preempted session's empty final must say not_owner: {final_p!r}"
    assert final_q and final_q.get("text"), final_q
    assert "reason" not in final_q, f"the owner's real final must carry no reason: {final_q!r}"

    # a HEALTHY turn that genuinely committed nothing (silence) has NO reason --
    # otherwise the field would just be a second name for "empty".
    out11, err11 = run_worker(env_extra, [
        {"cmd": "init", "model": "parakeet-unified-en-0.6b"},
        {"cmd": "stream_feed", "id": "z1", "audio": _silence_b64(4000), "samples": 4000},
        {"cmd": "stream_finalize", "id": "z1"},
    ])
    msgs11 = parse_lines(out11)
    final11 = next((m for m in msgs11 if m.get("type") == "final" and m.get("id") == "z1"), None)
    assert final11 is not None, f"no final for the silent turn: {out11!r}"
    assert final11.get("text") == "", f"silence must commit nothing: {final11!r}"
    assert "reason" not in final11, \
        f"a healthy silent turn must NOT carry a reason: {final11!r}"
    assert not any("error" in m for m in msgs11), f"silent turn raised: {out11!r}"
    print("OK  empty final says why: no_stream / not_owner, and a silent turn says nothing")

    print("RESULT: PASS")


if __name__ == "__main__":
    main()
