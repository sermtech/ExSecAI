"""Tests for the batch runner behind `batch` and `playlist`.

Videos run BATCH_WORKERS at a time so one video's download overlaps another's
transcription (the GPU itself takes one transcription at a time, see
whisper_provider). A failing video is reported and does not stop the rest.

Run:
  uv --directory "C:\\Users\\user\\.pi\\agent\\skills\\yt-intelligence" \\
     run python -X utf8 -m pytest scripts/tests/test_batch.py -q
"""
import argparse
import os
import sys
import threading
import time

import pytest

SCRIPTS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import transcriptai


def _args():
    return argparse.Namespace(url=None, output_dir="unused")


def test_results_keep_input_order_and_failures_do_not_stop_the_batch():
    def process(a):
        if a.url == "u2":
            raise transcriptai.VideoError("boom")
        time.sleep(0.05 if a.url == "u1" else 0)
        return [a.url + ".txt"]

    results = transcriptai._run_batch(_args(), ["u1", "u2", "u3"], process=process)
    assert [r["url"] for r in results] == ["u1", "u2", "u3"]
    assert [r["status"] for r in results] == ["success", "error: boom", "success"]
    assert results[2]["files"] == ["u3.txt"]


def test_at_most_batch_workers_videos_run_at_once():
    lock = threading.Lock()
    running = [0]
    peak = [0]

    def process(a):
        with lock:
            running[0] += 1
            peak[0] = max(peak[0], running[0])
        time.sleep(0.05)
        with lock:
            running[0] -= 1
        return []

    transcriptai._run_batch(_args(), [f"u{i}" for i in range(9)], process=process)
    assert peak[0] == transcriptai.BATCH_WORKERS == 3


def test_each_video_gets_its_own_args():
    seen = []

    def process(a):
        seen.append(a.url)
        return []

    base = _args()
    transcriptai._run_batch(base, ["a", "b"], process=process)
    assert sorted(seen) == ["a", "b"]
    assert base.url is None


def test_batch_command_exits_nonzero_when_any_video_failed(monkeypatch, tmp_path):
    urls_file = tmp_path / "urls.txt"
    urls_file.write_text("u2\n\n# comment\nu3\n", encoding="utf8")
    calls = []

    def fake_run_batch(args, urls, process=None):
        calls.append(urls)
        return [{"url": u, "files": [], "status": "error: x" if u == "u2" else "success"}
                for u in urls]

    monkeypatch.setattr(transcriptai, "_run_batch", fake_run_batch)
    monkeypatch.setattr(sys, "argv", ["transcriptai", "batch", "u1",
                                      "--urls-file", str(urls_file)])
    with pytest.raises(SystemExit) as exc:
        transcriptai.main()
    assert exc.value.code == 1
    assert calls == [["u1", "u2", "u3"]]


def _captured_args(monkeypatch, argv):
    seen = {}

    def fake_run_batch(args, urls, process=None):
        seen["method"] = args.transcript_method
        return [{"url": u, "files": [], "status": "success"} for u in urls]

    monkeypatch.setattr(transcriptai, "_run_batch", fake_run_batch)
    monkeypatch.setattr(sys, "argv", ["transcriptai"] + argv)
    transcriptai.main()
    return seen["method"]


def test_batch_defaults_to_the_audio_route(monkeypatch):
    # Captions are spaced 120 s apart; GPU Whisper takes ~40 s for a 20-min
    # video, so in a batch the audio route is the fast one.
    assert _captured_args(monkeypatch, ["batch", "u1"]) == "whisper"


def test_batch_still_honours_an_explicit_transcript_method(monkeypatch):
    assert _captured_args(monkeypatch, ["batch", "u1", "--transcript-method", "auto"]) == "auto"


def test_process_keeps_auto_as_its_default(monkeypatch):
    seen = {}
    monkeypatch.setattr(transcriptai, "process_single_video",
                        lambda a: seen.setdefault("method", a.transcript_method))
    monkeypatch.setattr(sys, "argv", ["transcriptai", "process", "u1"])
    transcriptai.main()
    assert seen["method"] == "auto"


def test_models_are_freed_once_after_the_whole_batch(monkeypatch):
    events = []
    monkeypatch.setattr(transcriptai, "release_models", lambda: events.append("release"))

    def process(a):
        events.append(a.url)
        if a.url == "u2":
            raise transcriptai.VideoError("boom")
        return []

    transcriptai._run_batch(_args(), ["u1", "u2", "u3"], process=process)
    assert sorted(events[:3]) == ["u1", "u2", "u3"]
    assert events[3:] == ["release"]
