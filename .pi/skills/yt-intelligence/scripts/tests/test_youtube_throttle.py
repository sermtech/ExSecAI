"""Tests for the 120 s gap between YouTube transcript fetches.

YouTube blocks an IP that pulls captions back to back, so every caption fetch
reserves a slot at least YOUTUBE_FETCH_GAP_S after the previous one. The slot
lives in a stamp file, so the gap holds across separate processes (two agents,
or a script calling yti.cmd in a loop), not only inside one playlist run.

Run:
  uv --directory "C:\\Users\\user\\.pi\\agent\\skills\\yt-intelligence" \\
     run python -X utf8 -m pytest scripts/tests/test_youtube_throttle.py -q
"""
import os
import sys

import pytest

SCRIPTS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

from transcript_providers import youtube_api


@pytest.fixture
def stamp(tmp_path, monkeypatch):
    path = str(tmp_path / "youtube-state.json")
    monkeypatch.setattr(youtube_api, "STATE_PATH", path)
    return path


def test_gap_is_120_seconds():
    assert youtube_api.YOUTUBE_FETCH_GAP_S == 120


def test_first_fetch_does_not_wait(stamp):
    assert youtube_api._reserve_fetch_slot(1000.0) == 0


def test_next_fetch_waits_out_the_rest_of_the_gap(stamp):
    youtube_api._reserve_fetch_slot(1000.0)
    assert youtube_api._reserve_fetch_slot(1010.0) == 110


def test_fetch_after_the_gap_does_not_wait(stamp):
    youtube_api._reserve_fetch_slot(1000.0)
    assert youtube_api._reserve_fetch_slot(1500.0) == 0


def test_simultaneous_fetches_queue_120_seconds_apart(stamp):
    # Three callers arriving at the same instant (e.g. parallel agents).
    waits = [youtube_api._reserve_fetch_slot(1000.0) for _ in range(3)]
    assert waits == [0, 120, 240]


class _Snippet:
    text, start, duration = "hello", 0.0, 1.0


class _Fetched:
    snippets = [_Snippet()]
    language_code = "en"


class _FakeApi:
    def __init__(self):
        self.calls = 0

    def fetch(self, video_id, languages):
        self.calls += 1
        return _Fetched()


def test_each_get_transcript_sleeps_for_its_slot(stamp, monkeypatch):
    clock = [1000.0]
    slept = []

    def fake_sleep(s):
        slept.append(s)
        clock[0] += s

    monkeypatch.setattr(youtube_api.time, "time", lambda: clock[0])
    monkeypatch.setattr(youtube_api.time, "sleep", fake_sleep)

    provider = youtube_api.YouTubeAPIProvider()
    provider._api = _FakeApi()
    for _ in range(3):
        provider.get_transcript("abcdefghijk")

    # Fetches start at 1000, 1120, 1240: the gap holds in a batch. Waits are
    # sliced into BLOCK_POLL_S steps so a block can cancel them.
    assert sum(slept) == 240
    assert max(slept) == youtube_api.BLOCK_POLL_S
    assert provider._api.calls == 3


class _BlockedApi:
    def __init__(self):
        self.calls = 0

    def fetch(self, video_id, languages):
        self.calls += 1
        raise youtube_api.IpBlocked(video_id)


def _frozen_clock(monkeypatch, start=1000.0):
    clock = [start]
    slept = []

    def fake_sleep(s):
        slept.append(s)
        clock[0] += s

    monkeypatch.setattr(youtube_api.time, "time", lambda: clock[0])
    monkeypatch.setattr(youtube_api.time, "sleep", fake_sleep)
    return clock, slept


def test_a_block_skips_captions_for_the_cooldown(stamp, monkeypatch):
    # Once YouTube says "blocked", later fetches fail at once -- no 120 s wait
    # and no request -- so `auto` drops straight to audio + Whisper.
    clock, slept = _frozen_clock(monkeypatch)
    provider = youtube_api.YouTubeAPIProvider()
    provider._api = _BlockedApi()
    with pytest.raises(youtube_api.TranscriptError, match="blocking"):
        provider.get_transcript("abcdefghijk")

    clock[0] += 5
    with pytest.raises(youtube_api.TranscriptError, match="blocked until"):
        provider.get_transcript("abcdefghijk")
    assert provider._api.calls == 1
    assert slept == []


def test_captions_are_tried_again_after_the_cooldown(stamp, monkeypatch):
    clock, slept = _frozen_clock(monkeypatch)
    provider = youtube_api.YouTubeAPIProvider()
    provider._api = _BlockedApi()
    with pytest.raises(youtube_api.TranscriptError):
        provider.get_transcript("abcdefghijk")

    clock[0] += youtube_api.BLOCK_COOLDOWN_S + 1
    provider._api = _FakeApi()
    provider.get_transcript("abcdefghijk")
    assert provider._api.calls == 1


def test_cooldown_is_one_hour():
    assert youtube_api.BLOCK_COOLDOWN_S == 3600


def test_a_block_during_the_wait_cancels_the_waiting_fetch(stamp, monkeypatch):
    # Seen live 2026-10-10: worker 2 had reserved the next slot, worker 1 got
    # blocked one second later, and worker 2 still slept 120 s and asked again.
    clock, slept = _frozen_clock(monkeypatch)
    youtube_api._reserve_fetch_slot(clock[0])  # another worker's fetch, now
    real_sleep_hook = youtube_api.time.sleep

    def sleep_then_block(s):
        real_sleep_hook(s)
        if len(slept) == 1:
            youtube_api._mark_blocked(clock[0])

    monkeypatch.setattr(youtube_api.time, "sleep", sleep_then_block)
    provider = youtube_api.YouTubeAPIProvider()
    provider._api = _FakeApi()
    with pytest.raises(youtube_api.TranscriptError, match="blocked until"):
        provider.get_transcript("abcdefghijk")
    assert provider._api.calls == 0
    assert sum(slept) <= youtube_api.BLOCK_POLL_S
