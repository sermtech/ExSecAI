"""Tests for the desk dictation helper. Plain script: exit 0 = pass.

Run: python -X utf8 test/desk-dictation-helper.test.py

Everything uses fakes: no real keyboard hook, no real microphone, no keys
pressed, no clipboard touched. The only real processes spawned are the helper
itself with --check and with NO config (nothing is hooked before a config).
"""
import base64
import json
import os
import queue
import subprocess
import sys
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HELPER_DIR = os.path.join(ROOT, "scripts", "dashboard", "server", "lib", "desk-dictation")
HELPER = os.path.join(HELPER_DIR, "dictation_helper.py")
sys.path.insert(0, HELPER_DIR)

import audio                                           # noqa: E402
import dictation_helper as dh                          # noqa: E402
import hook as hk                                      # noqa: E402
import paste as paste_mod                              # noqa: E402

VK_MULT = 106
STAR = hk.Table(hk.Binding(VK_MULT, 0))
CTRL_F13 = hk.Table(hk.Binding(124, hk.CTRL))
STAR_B = STAR.bindings[0]
VK_1 = 0x31
VK_PLAY = 0xB3
CTRL_ALT = hk.CTRL | hk.ALT
PCM = b"\x01\x02" * 16000          # 1 s of fake PCM16


class FakeClock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t

    def advance(self, s):
        self.t += s


class FakeHook:
    instances = []

    def __init__(self, table):
        self.table = table
        self.events = queue.Queue()
        self.started = False
        self.stopped = False
        self.error = "fake failure"
        self.table_sets = 0
        FakeHook.instances.append(self)

    def start(self):
        self.started = True
        return True

    def stop(self):
        self.stopped = True

    def set_table(self, table):
        self.table = table
        self.table_sets += 1


class FakeMic:
    instances = []
    fail_open = False

    fail_begin = False

    def __init__(self, preroll, ceiling):
        self.preroll, self.ceiling = preroll, ceiling
        self.holds_open = preroll > 0
        self.info = "fake mic"
        self.opened = 0
        self.closed = False
        self.reopened = 0
        self.live_blocks = 5
        self.silent = 0.0
        self.dropped_blocks = 0
        self.pcm = PCM
        self.overflow = False
        self.calls = None
        # the pause detector's readings, set by a test
        self.speech_heard = False
        self.silent_ms = 0
        self.speech_ms = 0
        self.new_blocks = []
        FakeMic.instances.append(self)

    def open(self):
        if FakeMic.fail_open:
            raise audio.MicrophoneError("no device")
        self.opened += 1

    def close(self):
        self.closed = True

    def reopen(self):
        self.reopened += 1

    def silent_for(self):
        return self.silent

    def begin(self):
        if FakeMic.fail_begin:
            raise audio.MicrophoneError("the device would not start")
        if self.calls is not None:
            self.calls.append("begin")

    def end(self):
        return self.pcm, self.overflow

    def take_new_blocks(self):
        out, self.new_blocks = b"".join(self.new_blocks), []
        return out


class FakePlayer:
    """speaker.Player's surface: play(pcm, rate), stop(), busy()."""

    def __init__(self):
        self.plays = []
        self.stops = 0
        self.is_busy = False

    def play(self, pcm, rate):
        self.plays.append((pcm, rate))

    def stop(self):
        self.stops += 1
        self.is_busy = False

    def busy(self):
        return self.is_busy


class Rig:
    """A coordinator wired to fakes, with a shared ordered call log."""

    def __init__(self, paste_result="pasted", paste_exc=None):
        FakeHook.instances = []
        FakeMic.instances = []
        FakeMic.fail_open = False
        FakeMic.fail_begin = False
        self.clock = FakeClock()
        self.out = []
        self.calls = []
        self.pastes = []
        self.enters = []
        self.clipboard = []
        self.reinits = 0
        self.desktop = (True, "")
        self.protocol = 0
        self.paste_result, self.paste_exc = paste_result, paste_exc
        self.player = FakePlayer()

        def mic_factory(preroll, ceiling):
            m = FakeMic(preroll, ceiling)
            m.calls = self.calls
            return m

        def cue(theme, which):
            self.calls.append(f"cue:{theme}:{which}")

        def paste_fn(text, ignore_mods=(), enter=False):
            self.pastes.append((text, list(ignore_mods)))
            self.enters.append(enter)
            if self.paste_exc:
                raise self.paste_exc
            return self.paste_result

        def reinit():
            self.reinits += 1

        def clipboard_fn(text):
            if self.paste_exc:
                raise self.paste_exc
            self.clipboard.append(text)

        self.c = dh.Coordinator(
            hook_factory=FakeHook, mic_factory=mic_factory, paste_fn=paste_fn,
            cue_fn=cue, emit=self.out.append, desktop_fn=lambda: self.desktop,
            protocol_fn=lambda: self.protocol, clock=self.clock,
            reinit_fn=reinit, clipboard_fn=clipboard_fn, player=self.player)

    def config(self, vk=VK_MULT, mods=0, terminals=(), dictation=True,
               mode="hold", output="paste", headset=None, stream=None, **kw):
        """`vk`/`mods`/`mode`/`output`/`stream` are the dictate binding (no
        `stream` key when None); `headset` (a mode) adds the second dictate
        binding on Play/Pause; `terminals` adds (id, vk, mods)."""
        bindings = [{"id": "dictate", "vk": vk, "mods": mods, "action": "dictate",
                     "mode": mode, "output": output}] if dictation else []
        if dictation and stream is not None:
            bindings[0]["stream"] = stream
        if headset:
            bindings.append({"id": "headset", "vk": VK_PLAY, "mods": 0, "action": "dictate",
                             "mode": headset, "output": "paste"})
        bindings += [{"id": i, "vk": v, "mods": m, "action": "terminal"} for i, v, m in terminals]
        msg = {"type": "config", "dictation": dictation, "bindings": bindings,
               "cues": "marimba", "prerollMs": 400, "maxSeconds": 120,
               "silenceMs": 1500, "pauseMs": 700}
        msg.update(kw)
        self.c.handle_message(msg)

    def of(self, kind):
        return [m for m in self.out if m.get("type") == kind]

    def states(self):
        return [m["state"] for m in self.of("status")]

    def binding(self, bid="dictate"):
        return next(b for b in self.c.hook.table.bindings if b.id == bid)

    def press(self, bid="dictate"):
        self.c.hook.events.put((self.binding(bid), hk.DOWN))
        self.c.tick()

    def release(self, bid="dictate"):
        self.c.hook.events.put((self.binding(bid), hk.UP))
        self.c.tick()

    def dictate(self, hold_s=1.0):
        self.press()
        self.clock.advance(hold_s)
        self.release()


def test_classify():
    held = {}
    # bound key, right modifiers: event + suppressed, held recorded
    ev, sup = hk.classify(STAR, held, VK_MULT, hk.WM_KEYDOWN, 0)
    assert sup and ev == (STAR_B, hk.DOWN) and VK_MULT in held
    # auto-repeat: replayed from held, still suppressed, even with changed mods
    ev, sup = hk.classify(STAR, held, VK_MULT, hk.WM_KEYDOWN, hk.SHIFT)
    assert sup and ev == (STAR_B, hk.DOWN)
    # key-up replays and pops
    ev, sup = hk.classify(STAR, held, VK_MULT, hk.WM_KEYUP, 0)
    assert sup and ev == (STAR_B, hk.UP) and not held
    # unrelated key: hot path, passes
    assert hk.classify(STAR, held, 65, hk.WM_KEYDOWN, 0) == (None, False)
    # wrong modifiers: passes through, not recorded, and its UP passes too
    held = {}
    assert hk.classify(CTRL_F13, held, 124, hk.WM_KEYDOWN, 0) == (None, False)
    assert not held
    assert hk.classify(CTRL_F13, held, 124, hk.WM_KEYUP, hk.CTRL) == (None, False)
    # right modifiers on the ctrl chord
    ev, sup = hk.classify(CTRL_F13, held, 124, hk.WM_KEYDOWN, hk.CTRL)
    assert sup and ev[1] == hk.DOWN
    # rebound away while held: the new table does not know the key, UP still delivered
    ev, sup = hk.classify(STAR, held, 124, hk.WM_KEYUP, 0)
    assert sup and ev[1] == hk.UP and not held
    # non-key message passes
    held = {VK_MULT: STAR_B}
    assert hk.classify(STAR, held, VK_MULT, 0x0200, 0) == (None, False)
    assert hk.mod_names(hk.CTRL | hk.WIN) == ["ctrl", "win"]


def test_nothing_before_config():
    r = Rig()
    for _ in range(5):
        r.c.tick()
    assert not FakeHook.instances and not FakeMic.instances
    assert r.of("status") == []
    # an invalid config is refused and still arms nothing
    r.config(vk="x")
    assert not FakeHook.instances and r.of("log")[-1]["level"] == "warn"
    r.config()
    assert len(FakeHook.instances) == 1 and FakeHook.instances[0].started
    assert FakeMic.instances[0].opened == 1
    assert r.states() == ["armed"] and r.of("status")[0]["mic"] == "fake mic"


def test_press_release_clip_and_order():
    r = Rig()
    r.config()
    r.press()
    # mic.begin() strictly before the start cue
    assert r.calls.index("begin") < r.calls.index("cue:marimba:start"), r.calls
    assert r.c.stage == dh.RECORDING and r.states()[-1] == "recording"
    r.clock.advance(1.0)
    r.release()
    clips = r.of("clip")
    assert len(clips) == 1 and clips[0]["id"] == 1
    assert base64.b64decode(clips[0]["pcm"]) == PCM
    assert clips[0]["seconds"] == 1.0 and clips[0]["overflowed"] is False
    assert clips[0]["binding"] == "dictate" and clips[0]["mode"] == "hold"
    assert "cue:marimba:stop" in r.calls and r.c.stage == dh.PROCESSING
    assert r.states()[-1] == "processing"
    # second press while processing is refused
    r.press()
    assert r.c.stage == dh.PROCESSING and len(r.of("clip")) == 1


def test_mistouch_emits_nothing():
    r = Rig()
    r.config()
    r.dictate(hold_s=0.1)
    assert not r.of("clip") and r.c.stage == dh.IDLE and r.states()[-1] == "armed"
    assert "cue:marimba:fail" not in r.calls


def test_zero_live_blocks_is_device_failure():
    r = Rig()
    r.config()
    r.press()
    mic = FakeMic.instances[0]
    mic.live_blocks = 0
    r.clock.advance(1.0)
    r.release()
    assert not r.of("clip")
    assert "cue:marimba:fail" in r.calls
    assert mic.reopened == 1
    assert any(m["level"] == "warn" and "NO AUDIO" in m["message"] for m in r.of("log"))
    assert r.c.stage == dh.IDLE


def test_dead_stream_reopens_before_capture():
    r = Rig()
    r.config()
    FakeMic.instances[0].silent = 2.5
    r.press()
    assert FakeMic.instances[0].reopened == 1 and r.c.stage == dh.RECORDING


def test_result_text_pastes_and_returns_to_armed():
    r = Rig()
    r.config(vk=124, mods=hk.CTRL | hk.ALT)
    r.dictate()
    r.c.handle_message({"type": "result", "id": 1, "text": "hello world", "deliver": "paste"})
    assert r.pastes == [("hello world", ["ctrl", "alt"])]
    pasted = r.of("pasted")
    assert pasted == [{"type": "pasted", "id": 1, "how": "pasted", "chars": 11}]
    assert r.enters == [False]
    assert r.c.stage == dh.IDLE and r.states()[-1] == "armed"
    # ids increment
    r.dictate()
    assert r.of("clip")[-1]["id"] == 2
    # a result for the wrong id is ignored
    r.c.handle_message({"type": "result", "id": 99, "text": "stray"})
    assert len(r.pastes) == 1 and r.c.stage == dh.PROCESSING


def test_result_error_and_empty_write_nothing():
    for result in ({"error": "boom"}, {"text": ""}, {"text": "   "}):
        r = Rig()
        r.config()
        r.dictate()
        r.c.handle_message(dict({"type": "result", "id": 1}, **result))
        assert not r.pastes and not r.of("pasted"), result
        assert "cue:marimba:fail" in r.calls and r.c.stage == dh.IDLE
        assert any(m["level"] == "warn" for m in r.of("log"))


def test_clipboard_error_is_a_failure():
    r = Rig(paste_exc=paste_mod.ClipboardError("held"))
    r.config()
    r.dictate()
    r.c.handle_message({"type": "result", "id": 1, "text": "x"})
    assert not r.of("pasted") and "cue:marimba:fail" in r.calls and r.c.stage == dh.IDLE


def test_result_timeout():
    r = Rig()
    r.config()
    r.dictate()
    r.clock.advance(59)
    r.c.tick()
    assert r.c.stage == dh.PROCESSING
    r.clock.advance(1.5)
    r.c.tick()
    assert r.c.stage == dh.IDLE and "cue:marimba:fail" in r.calls
    assert any("no result" in m["message"] for m in r.of("log"))
    # a late result is ignored, nothing pasted
    r.c.handle_message({"type": "result", "id": 1, "text": "late"})
    assert not r.pastes


def test_stuck_key_timeout():
    r = Rig()
    r.config(maxSeconds=10)
    r.press()
    # nothing in the fake hook or mic can answer a key-state query; if the
    # coordinator asked it would raise AttributeError
    assert not hasattr(r.c.hook, "key_down") and not hasattr(r.c.mic, "key_down")
    r.clock.advance(12.9)
    r.c.tick()
    assert r.c.stage == dh.RECORDING and not r.of("clip")
    r.clock.advance(0.2)
    r.c.tick()
    assert r.c.stage == dh.PROCESSING and len(r.of("clip")) == 1
    assert any("no key-up" in m["message"] for m in r.of("log"))
    # the latch was cleared so the next press works after the result
    r.c.handle_message({"type": "result", "id": 1, "error": "x"})
    r.press()
    assert r.c.stage == dh.RECORDING


def test_config_vk_change_swaps_table_only():
    r = Rig()
    r.config()
    hook, mic = FakeHook.instances[0], FakeMic.instances[0]
    r.config(vk=124, mods=hk.CTRL, cues="beeps")
    assert hook.table_sets == 1 and hook.table.bindings == (hk.Binding(124, hk.CTRL, "dictate", "dictate", "hold", "paste"),)
    assert len(FakeHook.instances) == 1 and len(FakeMic.instances) == 1
    assert mic.opened == 1 and not mic.closed and not hook.stopped
    # cues apply to the next capture without any re-arm
    r.dictate()
    assert "cue:beeps:start" in r.calls


def test_config_preroll_change_reopens_mic_when_idle():
    r = Rig()
    r.config()
    r.config(prerollMs=800)
    r.c.tick()
    assert len(FakeMic.instances) == 2 and FakeMic.instances[0].closed
    assert FakeMic.instances[1].preroll == 800 and FakeMic.instances[1].opened == 1
    assert len(FakeHook.instances) == 1 and not FakeHook.instances[0].stopped
    # during a capture it is deferred
    r.press()
    r.config(maxSeconds=60)
    r.c.tick()
    assert len(FakeMic.instances) == 2
    r.clock.advance(1.0)
    r.release()
    r.c.handle_message({"type": "result", "id": 1, "error": "x"})
    r.c.tick()
    assert len(FakeMic.instances) == 3 and FakeMic.instances[2].ceiling == 60


def test_session_protocol_change_rearms_when_idle():
    r = Rig()
    r.config()
    first_hook, first_mic = FakeHook.instances[0], FakeMic.instances[0]
    r.protocol = 2
    r.clock.advance(2.1)
    r.c.tick()
    assert first_hook.stopped and first_mic.closed
    assert r.reinits == 1
    assert len(FakeHook.instances) == 2 and FakeHook.instances[1].started
    assert len(FakeMic.instances) == 2 and FakeMic.instances[1].opened == 1
    assert r.states()[-1] == "armed"
    # no change: no further re-arm
    r.clock.advance(2.1)
    r.c.tick()
    assert r.reinits == 1


def test_session_change_while_recording_finishes_then_rearms_when_idle():
    # An RDP drop changes the session and the key-up may never come (the
    # headset's toggle has no key-up at all): the capture is finished at once
    # and transcribed, and the re-arm still waits for the result.
    r = Rig()
    r.config()
    r.press()
    r.protocol = 2
    r.clock.advance(2.1)
    r.c.tick()
    assert r.reinits == 0 and len(FakeHook.instances) == 1
    assert r.c.stage == dh.PROCESSING and len(r.of("clip")) == 1
    assert any("session changed" in m["message"] for m in r.of("log"))
    r.release()                                        # late key-up: harmless
    assert r.reinits == 0 and r.c.stage == dh.PROCESSING and len(r.of("clip")) == 1
    r.c.handle_message({"type": "result", "id": 1, "text": "ok", "deliver": "paste"})
    r.c.tick()
    assert r.reinits == 1 and len(FakeHook.instances) == 2


def test_no_desktop_then_recovery():
    r = Rig()
    r.desktop = (False, "locked")
    r.config()
    assert r.states() == ["no_desktop"] and not FakeHook.instances and not FakeMic.instances
    r.desktop = (True, "")
    r.clock.advance(2.1)
    r.c.tick()
    assert r.states()[-1] == "armed" and len(FakeHook.instances) == 1


def test_no_mic_state_and_retry():
    r = Rig()
    FakeMic.fail_open = True
    r.config()
    assert r.states() == ["no_mic"] and not FakeHook.instances
    FakeMic.fail_open = False
    r.clock.advance(6)
    r.c.tick()
    assert r.states()[-1] == "armed"


def test_hook_failed_state():
    r = Rig()
    orig = FakeHook.start
    FakeHook.start = lambda self: False
    try:
        r.config()
    finally:
        FakeHook.start = orig
    assert r.states() == ["hook_failed"] and FakeMic.instances[0].closed


def test_loop_gap_rearms():
    r = Rig()
    r.config()
    r.clock.advance(11)           # nothing changed, but the loop slept
    r.c.tick()
    assert r.reinits == 1 and len(FakeHook.instances) == 2


def test_stdin_eof_exits():
    r = Rig()
    r.config()
    r.c.inbox.put(dh.EOF)
    assert r.c.tick() is False
    r.c.shutdown()
    assert FakeHook.instances[0].stopped and FakeMic.instances[0].closed
    # and run() itself returns 0
    r2 = Rig()
    r2.config()
    r2.c.inbox.put(dh.EOF)
    assert r2.c.run(sleep=lambda s: None) == 0 and FakeHook.instances[-1].stopped


def test_messages_are_json_only_and_unknown_ignored():
    r = Rig()
    r.c.handle_message({"type": "bogus"})
    r.c.handle_message("not a dict")
    r.c.handle_message({"type": "_bad_line", "line": "{{"})
    assert all(m["type"] == "log" and m["level"] == "warn" for m in r.out)
    json.dumps(r.out)


def test_subprocess_check():
    p = subprocess.run([sys.executable, "-X", "utf8", HELPER, "--check"],
                       capture_output=True, text=True, timeout=30)
    assert p.returncode == 0, p.stderr
    lines = p.stdout.splitlines()
    assert len(lines) == 1 and json.loads(lines[0])["type"] == "log", p.stdout


def test_subprocess_no_config_exits_on_eof():
    p = subprocess.Popen([sys.executable, "-X", "utf8", "-u", HELPER],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, text=True)
    time.sleep(0.5)
    p.stdin.close()
    try:
        out, err = p.communicate(timeout=5)
    except subprocess.TimeoutExpired:
        p.kill()
        raise AssertionError("helper did not exit within 5 s of stdin EOF")
    assert p.returncode == 0, err
    for line in out.splitlines():
        msg = json.loads(line)
        assert msg["type"] == "log", msg      # nothing armed, so no status/clip


def test_pipe_lines_splits_buffers_and_ends_on_eof():
    # `_pipe_lines` replaced a blocking stdin read that froze the microphone
    # open (test/manual/desk-dictation-stdin-probe.py reproduces that). Here:
    # whole lines, a line split across writes, nothing yielded while the pipe
    # is merely EMPTY, and the writer closing is EOF.
    r, wfd = os.pipe()
    got = []
    done = threading.Event()

    def reader():
        with os.fdopen(r, "rb", buffering=0) as stream:
            for line in dh._pipe_lines(stream):
                got.append(line)
        done.set()

    threading.Thread(target=reader, daemon=True).start()
    os.write(wfd, b'{"a":1}\n{"b"')
    time.sleep(0.2)
    assert got == [b'{"a":1}'], got
    os.write(wfd, b':2}\n')
    time.sleep(0.2)
    assert got == [b'{"a":1}', b'{"b":2}'], got
    assert not done.is_set(), "an empty pipe is not EOF"
    os.close(wfd)
    assert done.wait(2), "closing the writer must end the reader"


def test_win32_queries_are_safe_and_total():
    # read-only queries: no hook, no mic, no keys
    assert isinstance(hk.session_protocol(), int)
    ok, _why = hk.input_desktop_reachable()
    assert isinstance(ok, bool)


# -- terminal shortcuts (docs/plans/2026-10-16-desk-terminal-shortcuts.md) -- #

def test_table_holds_many_bindings_and_refuses_a_shared_chord():
    a = hk.Binding(VK_1, CTRL_ALT, "terminal", "ds-a")
    b = hk.Binding(VK_1, CTRL_ALT | hk.SHIFT, "terminal", "ds-b")
    t = hk.Table(STAR_B, a, b)
    assert t.match(VK_1, CTRL_ALT) is a and t.match(VK_1, CTRL_ALT | hk.SHIFT) is b
    assert t.match(VK_MULT, 0) is STAR_B and t.match(VK_1, 0) is None
    assert t.keys == {VK_1, VK_MULT} and len(t) == 3
    try:
        hk.Table(a, hk.Binding(VK_1, CTRL_ALT, "terminal", "ds-c"))
    except ValueError:
        pass
    else:
        raise AssertionError("two bindings on one chord must be refused")


def test_shortcuts_alone_never_open_the_microphone():
    r = Rig()
    r.config(dictation=False, terminals=[("ds-a", VK_1, CTRL_ALT)])
    assert len(FakeHook.instances) == 1 and FakeHook.instances[0].started
    assert not FakeMic.instances, "no dictation means no microphone"
    assert r.states() == ["armed"]
    r.press("ds-a")
    assert r.of("shortcut") == [{"type": "shortcut", "id": "ds-a"}]
    assert r.c.stage == dh.IDLE and not any(c.startswith("cue:") for c in r.calls)


def test_a_shortcut_with_dictation_armed_never_starts_a_recording():
    r = Rig()
    r.config(terminals=[("ds-a", VK_1, CTRL_ALT)])
    r.press("ds-a")
    assert r.of("shortcut") and r.c.stage == dh.IDLE
    assert "cue:marimba:start" not in r.calls and "begin" not in r.calls


def test_a_held_shortcut_opens_one_terminal_per_press():
    r = Rig()
    r.config(dictation=False, terminals=[("ds-a", VK_1, CTRL_ALT)])
    r.press("ds-a")
    r.press("ds-a")                      # auto-repeat while held
    assert len(r.of("shortcut")) == 1
    r.release("ds-a")
    r.press("ds-a")
    assert len(r.of("shortcut")) == 2


def test_shortcut_failure_plays_the_fail_tone_and_success_is_silent():
    r = Rig()
    r.config(terminals=[("ds-a", VK_1, CTRL_ALT)])
    r.c.handle_message({"type": "shortcut_result", "id": "ds-a", "ok": True})
    assert "cue:marimba:fail" not in r.calls
    r.c.handle_message({"type": "shortcut_result", "id": "ds-a", "ok": False})
    assert "cue:marimba:fail" in r.calls


def test_a_shortcut_mid_dictation_does_not_disturb_the_capture():
    r = Rig()
    r.config(terminals=[("ds-a", VK_1, CTRL_ALT)])
    r.press()
    r.press("ds-a")
    assert r.of("shortcut") and r.c.stage == dh.RECORDING
    r.clock.advance(1.0)
    r.release()
    assert len(r.of("clip")) == 1


def test_no_microphone_keeps_the_shortcuts_armed():
    r = Rig()
    FakeMic.fail_open = True
    r.config(terminals=[("ds-a", VK_1, CTRL_ALT)])
    assert len(FakeHook.instances) == 1 and FakeHook.instances[0].started
    assert r.states()[-1] == "no_mic"
    r.press("ds-a")
    assert r.of("shortcut")
    r.press()                            # dictation itself does nothing
    assert r.c.stage == dh.IDLE and not r.of("clip")


def test_no_microphone_and_no_shortcuts_installs_no_hook():
    r = Rig()
    FakeMic.fail_open = True
    r.config()
    assert not FakeHook.instances and r.states()[-1] == "no_mic"


def test_switching_dictation_off_closes_the_microphone_and_keeps_the_hook():
    r = Rig()
    r.config(terminals=[("ds-a", VK_1, CTRL_ALT)])
    mic = FakeMic.instances[0]
    r.config(dictation=False, terminals=[("ds-a", VK_1, CTRL_ALT)])
    r.c.tick()                           # re-arm is applied when idle
    assert mic.closed and len(FakeMic.instances) == 1
    assert FakeHook.instances[-1].started and not FakeHook.instances[-1].stopped
    assert [b.id for b in FakeHook.instances[-1].table.bindings] == ["ds-a"]
    r.press("ds-a")
    assert r.of("shortcut")


def test_bad_binding_configs_are_refused():
    for bad in ({"dictation": False},                                   # dictate binding with dictation off
                {"terminals": [("ds-a", VK_MULT, 0)]},                  # same chord as dictation
                {"terminals": [("", VK_1, CTRL_ALT)]},                  # empty id
                {"bindings": [{"id": "x", "vk": VK_1, "mods": 0, "action": "shell"}]}):
        r = Rig()
        kw = dict(bad)
        if "bindings" in kw:
            r.config(**kw)
        elif kw.get("dictation") is False:
            r.c.handle_message({"type": "config", "dictation": False, "cues": "off",
                                "prerollMs": 400, "maxSeconds": 120,
                                "bindings": [{"id": "dictate", "vk": VK_MULT, "mods": 0, "action": "dictate"}]})
        else:
            r.config(**kw)
        assert not FakeHook.instances, bad
        assert r.of("log")[-1]["level"] == "warn", bad


# -- headset button and stop modes (docs/plans/2026-10-21-headset-button.md) -- #

def test_toggle_press_press_is_one_clip_and_up_is_ignored():
    r = Rig()
    r.config(headset="toggle")
    r.press("headset")
    assert r.c.stage == dh.RECORDING and r.calls.index("begin") < r.calls.index("cue:marimba:start")
    r.clock.advance(0.5)
    r.release("headset")                     # a toggle's UP is not an instruction
    assert r.c.stage == dh.RECORDING and not r.of("clip")
    r.clock.advance(1.0)
    r.press("headset")
    clips = r.of("clip")
    assert len(clips) == 1 and r.c.stage == dh.PROCESSING
    assert clips[0]["binding"] == "headset" and clips[0]["mode"] == "toggle"
    r.release("headset")
    assert len(r.of("clip")) == 1


def test_toggle_debounces_a_down_within_300_ms():
    r = Rig()
    r.config(headset="toggle")
    r.press("headset")
    r.clock.advance(0.1)
    r.press("headset")                       # bounce or auto-repeat: dropped
    assert r.c.stage == dh.RECORDING and not r.of("clip")
    r.clock.advance(0.5)
    r.press("headset")
    assert r.c.stage == dh.PROCESSING and len(r.of("clip")) == 1


def test_a_replayed_down_after_a_lost_up_still_toggles():
    # The hook replays the held binding when the UP was lost; the coordinator
    # must not treat it as auto-repeat (no `_held` gate in a press mode).
    r = Rig()
    r.config(headset="toggle")
    r.press("headset")                       # its UP never arrives
    r.clock.advance(2.0)
    r.press("headset")
    assert r.c.stage == dh.PROCESSING
    r.c.handle_message({"type": "result", "id": 1, "text": "hi", "deliver": "paste"})
    r.clock.advance(1.0)
    r.press("headset")                       # still no UP in between
    assert r.c.stage == dh.RECORDING


def test_a_replayed_down_uses_the_current_binding():
    # A binding replayed by the hook after a lost UP was resolved under the OLD
    # table; the coordinator acts on the current one with the same id.
    r = Rig()
    r.config(headset="toggle")
    stale = r.binding("headset")
    r.config(headset="silence")
    r.c.hook.events.put((stale, hk.DOWN))
    r.c.tick()
    assert r.c.stage == dh.RECORDING and r.c._capture_mode == "silence"


def test_toggle_ignores_a_press_of_another_binding_while_recording():
    r = Rig()
    r.config(headset="toggle")
    r.press("headset")
    r.clock.advance(1.0)
    r.press()                                # numpad * (hold) during a headset capture
    r.release()
    assert r.c.stage == dh.RECORDING and not r.of("clip")


def test_toggle_runs_to_the_ceiling_without_stuck_slack():
    r = Rig()
    r.config(headset="toggle", maxSeconds=10)
    r.press("headset")
    r.clock.advance(9.9)
    r.c.tick()
    assert r.c.stage == dh.RECORDING
    r.clock.advance(0.2)
    r.c.tick()
    assert r.c.stage == dh.PROCESSING and len(r.of("clip")) == 1


def test_silence_mode_finishes_at_silence_ms_after_speech():
    r = Rig()
    r.config(headset="silence")
    r.press("headset")
    mic = FakeMic.instances[0]
    mic.silent_ms = 3000                     # quiet, but nobody has spoken yet
    r.clock.advance(3.0)
    r.c.tick()
    assert r.c.stage == dh.RECORDING
    mic.speech_heard, mic.silent_ms = True, 1400
    r.c.tick()
    assert r.c.stage == dh.RECORDING
    mic.silent_ms = 1500
    r.c.tick()
    assert r.c.stage == dh.PROCESSING and r.of("clip")[0]["mode"] == "silence"
    assert not r.of("audio") and not r.of("pause")   # only endword/smartturn stream


def test_silence_mode_is_still_stopped_by_a_press():
    r = Rig()
    r.config(headset="silence")
    r.press("headset")
    r.clock.advance(1.0)
    r.press("headset")
    assert r.c.stage == dh.PROCESSING


def test_endword_streams_audio_and_pauses_and_a_stop_finishes():
    r = Rig()
    r.config(headset="endword")
    r.press("headset")
    mic = FakeMic.instances[0]
    cid = r.c._capture_id
    mic.new_blocks = [b"\x00\x01" * 8000]   # 0.5 s
    r.clock.advance(0.5)
    r.c.tick()
    audio_msgs = r.of("audio")
    assert len(audio_msgs) == 1 and audio_msgs[0]["id"] == cid and audio_msgs[0]["ms"] == 500
    assert audio_msgs[0]["binding"] == "headset" and audio_msgs[0]["mode"] == "endword"
    assert base64.b64decode(audio_msgs[0]["pcm"]) == b"\x00\x01" * 8000
    r.clock.advance(0.5)
    r.c.tick()                               # nothing new: no empty audio message
    assert len(r.of("audio")) == 1
    mic.speech_heard, mic.silent_ms, mic.speech_ms = True, 700, 1200
    mic.new_blocks = [b"\x00\x00" * 512]    # the tail is flushed BEFORE the pause
    r.c.tick()
    kinds = [m["type"] for m in r.out if m["type"] in ("audio", "pause")]
    assert kinds[-2:] == ["audio", "pause"], kinds
    assert r.of("pause") == [{"type": "pause", "id": cid, "binding": "headset", "mode": "endword",
                              "silentMs": 700, "speechMs": 1200}]
    r.c.tick()                               # one pause per pause
    assert len(r.of("pause")) == 1
    mic.silent_ms = 0                        # speech resumed
    r.c.tick()
    mic.silent_ms = 800
    r.c.tick()
    assert len(r.of("pause")) == 2
    r.c.handle_message({"type": "stop", "id": cid + 7})   # wrong id: ignored
    assert r.c.stage == dh.RECORDING
    r.c.handle_message({"type": "stop", "id": cid})
    assert r.c.stage == dh.PROCESSING and r.of("clip")[0]["id"] == cid
    r.c.handle_message({"type": "stop", "id": cid})       # not recording: ignored
    assert r.c.stage == dh.PROCESSING


def test_smartturn_streams_like_endword():
    r = Rig()
    r.config(headset="smartturn")
    r.press("headset")
    mic = FakeMic.instances[0]
    mic.new_blocks = [b"\x00\x00" * 100]
    mic.speech_heard, mic.silent_ms = True, 900
    r.clock.advance(0.5)
    r.c.tick()
    assert r.of("audio") and r.of("pause") and r.c.stage == dh.RECORDING
    assert r.of("pause")[0]["mode"] == "smartturn" and r.of("audio")[0]["binding"] == "headset"


def test_hold_mode_streams_nothing():
    r = Rig()
    r.config()
    r.press()
    FakeMic.instances[0].new_blocks = [b"\x00" * 100]
    FakeMic.instances[0].speech_heard, FakeMic.instances[0].silent_ms = True, 5000
    r.clock.advance(1.0)
    r.c.tick()
    assert not r.of("audio") and not r.of("pause") and r.c.stage == dh.RECORDING


def test_a_stream_binding_in_hold_mode_streams_audio_every_200ms_and_never_pauses():
    # The live preview (docs/plans/2026-10-29-live-preview-everywhere.md): a
    # composer binding is armed with stream true, in any stop mode.
    r = Rig()
    r.config(output="composer", stream=True)
    r.press()
    mic = FakeMic.instances[0]
    cid = r.c._capture_id
    mic.new_blocks = [b"\x00\x01" * 3200]   # 0.2 s
    mic.speech_heard, mic.silent_ms = True, 5000
    r.clock.advance(0.19)
    r.c.tick()
    assert not r.of("audio")
    r.clock.advance(0.01)
    r.c.tick()
    msgs = r.of("audio")
    assert len(msgs) == 1, msgs
    assert msgs[0]["id"] == cid and msgs[0]["binding"] == "dictate" and msgs[0]["mode"] == "hold"
    assert msgs[0]["ms"] == 200
    mic.new_blocks = [b"\x00\x02" * 1600]
    r.clock.advance(0.1)
    r.c.tick()
    assert len(r.of("audio")) == 1
    r.clock.advance(0.1)
    r.c.tick()
    assert len(r.of("audio")) == 2
    assert not r.of("pause"), "hold mode has no pause logic, stream or not"
    assert r.c.stage == dh.RECORDING
    r.release()
    clip = r.of("clip")[0]
    assert clip["id"] == cid and base64.b64decode(clip["pcm"]) == PCM, "the clip is still the whole capture"


def test_a_stream_binding_in_toggle_mode_streams_and_still_stops_at_the_ceiling():
    r = Rig()
    r.config(mode="toggle", output="composer_send", stream=True, maxSeconds=10)
    r.press()
    FakeMic.instances[0].new_blocks = [b"\x00\x01" * 100]
    r.clock.advance(0.2)
    r.c.tick()
    assert len(r.of("audio")) == 1 and not r.of("pause")
    r.clock.advance(10.0)
    r.c.tick()
    assert r.c.stage == dh.PROCESSING and len(r.of("clip")) == 1


def test_endword_without_stream_keeps_its_500ms_cadence():
    r = Rig()
    r.config(headset="endword")
    r.press("headset")
    FakeMic.instances[0].new_blocks = [b"\x00\x01" * 100]
    r.clock.advance(0.3)
    r.c.tick()
    assert not r.of("audio")
    r.clock.advance(0.2)
    r.c.tick()
    assert len(r.of("audio")) == 1


def test_a_stream_flag_that_is_not_a_boolean_is_refused():
    r = Rig()
    r.config(stream="yes")
    assert r.c._config is None
    assert any("stream" in m["message"] for m in r.of("log") if m["level"] == "warn")


def test_capture_id_is_assigned_at_begin():
    r = Rig()
    r.config(headset="toggle")
    r.press("headset")
    assert r.c._capture_id == 1
    r.clock.advance(1.0)
    r.press("headset")
    assert r.of("clip")[0]["id"] == 1


def test_deliver_paste_enter_presses_enter():
    r = Rig(paste_result="pasted+enter")
    r.config()
    r.dictate()
    r.c.handle_message({"type": "result", "id": 1, "text": "go", "deliver": "paste_enter"})
    assert r.pastes == [("go", [])] and r.enters == [True]
    assert r.of("pasted")[0]["how"] == "pasted+enter" and r.c.stage == dh.IDLE


def test_deliver_clipboard_sets_the_clipboard_only():
    r = Rig()
    r.config()
    r.dictate()
    r.c.handle_message({"type": "result", "id": 1, "text": "x", "deliver": "clipboard"})
    assert not r.pastes and r.clipboard == ["x"]
    assert r.of("pasted") == [{"type": "pasted", "id": 1, "how": "clipboard", "chars": 1}]
    assert r.c.stage == dh.IDLE


def test_deliver_none_pastes_nothing_and_idles():
    r = Rig()
    r.config()
    r.dictate()
    r.c.handle_message({"type": "result", "id": 1, "text": "for the composer", "deliver": "none"})
    assert not r.pastes and not r.clipboard and not r.of("pasted")
    assert r.c.stage == dh.IDLE and r.states()[-1] == "armed"
    assert "cue:marimba:fail" not in r.calls


def test_a_text_result_without_a_valid_deliver_is_a_failure():
    for bad in ({}, {"deliver": "fax"}):
        r = Rig()
        r.config()
        r.dictate()
        r.c.handle_message(dict({"type": "result", "id": 1, "text": "x"}, **bad))
        assert not r.pastes and not r.clipboard and "cue:marimba:fail" in r.calls, bad
        assert r.c.stage == dh.IDLE


def test_clipboard_and_cue_are_handled_while_idle():
    r = Rig()
    r.config()
    r.c.handle_message({"type": "clipboard", "text": "unclaimed"})
    r.c.handle_message({"type": "cue", "which": "fail"})
    assert r.clipboard == ["unclaimed"] and "cue:marimba:fail" in r.calls
    assert r.c.stage == dh.IDLE
    r.c.handle_message({"type": "cue", "which": "gong"})
    assert r.of("log")[-1]["level"] == "warn"


def test_a_clipboard_message_that_fails_plays_the_fail_cue():
    r = Rig(paste_exc=paste_mod.ClipboardError("held"))
    r.config()
    r.c.handle_message({"type": "clipboard", "text": "x"})
    assert "cue:marimba:fail" in r.calls and r.of("log")[-1]["level"] == "warn"


def test_bad_mode_output_and_pause_settings_are_refused():
    for kw in ({"mode": "forever"}, {"output": "fax"}, {"mode": None},
               {"silenceMs": 100}, {"pauseMs": 5000}, {"silenceMs": None}):
        r = Rig()
        r.config(**kw)
        assert not FakeHook.instances, kw
        assert r.of("log")[-1]["level"] == "warn", kw


def test_two_dictate_bindings_are_allowed_but_not_two_with_one_id():
    r = Rig()
    r.config(headset="toggle")
    assert {b.id for b in FakeHook.instances[0].table.bindings} == {"dictate", "headset"}
    r2 = Rig()
    r2.c.handle_message({"type": "config", "dictation": True, "cues": "off",
                         "prerollMs": 400, "maxSeconds": 120, "silenceMs": 1500, "pauseMs": 700,
                         "bindings": [
                             {"id": "x", "vk": VK_MULT, "mods": 0, "action": "dictate", "mode": "hold", "output": "paste"},
                             {"id": "x", "vk": VK_PLAY, "mods": 0, "action": "dictate", "mode": "toggle", "output": "paste"}]})
    assert not FakeHook.instances and r2.of("log")[-1]["level"] == "warn"


def test_hold_mode_numpad_star_unchanged_beside_a_headset_binding():
    r = Rig()
    r.config(headset="toggle")
    r.press()
    r.press()                                # auto-repeat while held: ignored
    r.clock.advance(1.0)
    r.release()
    assert len(r.of("clip")) == 1 and r.of("clip")[0]["mode"] == "hold"


def test_pause_detector_hears_speech_then_counts_silence():
    import array
    quiet = array.array("h", [30, -30] * (audio.BLOCK // 2)).tobytes()
    loud = array.array("h", [4000, -4000] * (audio.BLOCK // 2)).tobytes()
    d = audio.PauseDetector()
    d.seed([quiet] * 5)
    for _ in range(10):
        d.feed(quiet)
    assert not d.speech_heard and d.speech_ms == 0
    d.feed(loud)                             # one click is not speech
    assert not d.speech_heard
    for _ in range(5):
        d.feed(loud)
    assert d.speech_heard and d.silent_ms == 0 and d.speech_ms == 6 * audio.BLOCK_MS
    for _ in range(10):
        d.feed(quiet)
    assert d.silent_ms == 10 * audio.BLOCK_MS


def test_microphone_take_new_blocks_hands_out_each_block_once():
    m = audio.Microphone(preroll_ms=64, max_seconds=10)
    blk = b"\x00\x00" * audio.BLOCK
    m._on_block(blk, audio.BLOCK, None, None)          # into the ring
    m.begin()
    assert m.take_new_blocks() == blk                  # the lookback comes first
    assert m.take_new_blocks() == b""
    m._on_block(blk, audio.BLOCK, None, None)
    assert m.take_new_blocks() == blk
    assert m.silent_ms == 2 * audio.BLOCK_MS and not m.speech_heard


# -- the microphone held only while capturing (prerollMs 0) ------------------ #
# docs/plans/2026-10-25-desk-mic-on-demand.md: a held-open RDP microphone pins
# a stalled channel, so with no lookback there is nothing to hold it open for.

class FakeStream:
    def __init__(self, sd, kw):
        self.sd, self.kw = sd, kw
        self.device = 1
        self.samplerate = kw["samplerate"]
        self.started = self.stopped = self.closed = False

    def start(self):
        if self.sd.fail_start:
            raise RuntimeError("Error opening InputStream: Unanticipated host error")
        self.started = True

    def stop(self):
        if self.sd.fail_stop:
            raise RuntimeError("Error stopping stream: device lost")
        self.stopped = True

    def close(self):
        self.closed = True


class FakeSoundDevice:
    """Stands in for the `sounddevice` module that Microphone imports lazily."""

    def __init__(self):
        self.streams = []
        self.fail_start = False
        self.fail_stop = False
        self.no_input = False

    def InputStream(self, **kw):                         # noqa: N802
        s = FakeStream(self, kw)
        self.streams.append(s)
        return s

    def query_devices(self, device=None, kind=None):
        if self.no_input:
            raise ValueError("No input device matching ''")
        return {"name": "Remote Audio", "hostapi": 0}

    def query_hostapis(self, index):
        return {"name": "MME"}


def with_fake_sd(fn):
    def run():
        sd = FakeSoundDevice()
        saved = sys.modules.get("sounddevice")
        sys.modules["sounddevice"] = sd
        try:
            fn(sd)
        finally:
            if saved is None:
                sys.modules.pop("sounddevice", None)
            else:
                sys.modules["sounddevice"] = saved
    run.__name__ = fn.__name__
    return run


@with_fake_sd
def test_on_demand_microphone_opens_only_for_a_capture(sd):
    m = audio.Microphone(preroll_ms=0, max_seconds=10)
    assert not m.holds_open
    m.open()
    assert sd.streams == [], "arming must not open a stream"
    assert "Remote Audio" in m.info and "MME" in m.info and "per press" in m.info
    assert m.silent_for() == 0.0
    m.begin()
    assert len(sd.streams) == 1 and sd.streams[0].started
    blk = b"\x00\x00" * audio.BLOCK
    m._on_block(blk, audio.BLOCK, None, None)
    pcm, overflow = m.end()
    assert pcm == blk and not overflow and m.live_blocks == 1
    assert sd.streams[0].stopped and sd.streams[0].closed, "end() must release the device"
    assert m.silent_for() == 0.0
    m.begin()                                          # the next press: a fresh stream
    assert len(sd.streams) == 2 and sd.streams[1].started
    m.end()
    assert sd.streams[1].closed


@with_fake_sd
def test_on_demand_begin_that_cannot_open_raises_and_holds_nothing(sd):
    m = audio.Microphone(preroll_ms=0, max_seconds=10)
    m.open()
    sd.fail_start = True
    try:
        m.begin()
        raise AssertionError("begin() should have raised")
    except audio.MicrophoneError as e:
        assert "would not open" in str(e)
    assert sd.streams[0].closed, "a stream that failed to start must not hold the device"
    m._on_block(b"\x00\x00" * audio.BLOCK, audio.BLOCK, None, None)
    pcm, _ = m.end()
    assert pcm == b"", "a capture that never started holds no audio"


@with_fake_sd
def test_a_stream_that_will_not_stop_is_still_closed(sd):
    m = audio.Microphone(preroll_ms=0, max_seconds=10)
    m.open()
    m.begin()
    sd.fail_stop = True
    m.end()
    assert sd.streams[0].closed and not m.live


@with_fake_sd
def test_on_demand_open_without_an_input_device_fails_at_arming(sd):
    sd.no_input = True
    m = audio.Microphone(preroll_ms=0, max_seconds=10)
    try:
        m.open()
        raise AssertionError("open() should have raised")
    except audio.MicrophoneError as e:
        assert "No input device" in str(e)


@with_fake_sd
def test_a_lookback_still_holds_the_microphone_open(sd):
    m = audio.Microphone(preroll_ms=400, max_seconds=10)
    assert m.holds_open
    m.open()
    assert len(sd.streams) == 1 and sd.streams[0].started
    m.begin()
    m.end()
    assert len(sd.streams) == 1 and not sd.streams[0].closed


def test_on_demand_no_audio_reopens_nothing():
    r = Rig()
    r.config(prerollMs=0)
    r.press()
    mic = FakeMic.instances[0]
    mic.live_blocks = 0
    r.clock.advance(1.0)
    r.release()
    assert not r.of("clip") and "cue:marimba:fail" in r.calls
    assert mic.reopened == 0
    assert any("NO AUDIO" in m["message"] for m in r.of("log"))
    assert any("next press" in m["message"] for m in r.of("log"))
    assert r.c.stage == dh.IDLE and r.states()[-1] == "armed"


def test_on_demand_dead_stream_check_is_skipped_before_capture():
    r = Rig()
    r.config(prerollMs=0)
    FakeMic.instances[0].silent = 2.5
    r.press()
    assert FakeMic.instances[0].reopened == 0 and r.c.stage == dh.RECORDING


def test_a_capture_that_cannot_open_the_microphone_fails_loudly_then_recovers():
    r = Rig()
    r.config(prerollMs=0)
    FakeMic.fail_begin = True
    r.press()
    assert r.c.stage == dh.IDLE
    assert "cue:marimba:fail" in r.calls and "cue:marimba:start" not in r.calls
    assert any(m["level"] == "warn" and "would not start" in m["message"] for m in r.of("log"))
    r.clock.advance(1.0)
    r.release()
    assert not r.of("clip")
    FakeMic.fail_begin = False
    r.clock.advance(1.0)
    r.dictate()
    assert len(r.of("clip")) == 1 and r.c.stage == dh.PROCESSING


def test_a_toggle_capture_that_cannot_open_leaves_the_next_press_working():
    r = Rig()
    r.config(prerollMs=0, mode="toggle")
    FakeMic.fail_begin = True
    r.press()
    assert r.c.stage == dh.IDLE
    FakeMic.fail_begin = False
    r.clock.advance(1.0)
    r.press()
    assert r.c.stage == dh.RECORDING


# -- desk chat: the 'agent' output, the reply speaker and barge-in ---------- #

def test_outputs_accept_agent():
    r = Rig()
    r.config(output="agent")
    assert FakeHook.instances and r.binding().output == "agent"


def test_speak_plays_valid_pcm_and_speak_stop_stops():
    r = Rig()
    r.config()
    pcm = b"" * 10
    r.c.handle_message({"type": "speak", "pcm": base64.b64encode(pcm).decode("ascii"), "rate": 24000})
    assert r.player.plays == [(pcm, 24000)]
    r.c.handle_message({"type": "speak_stop"})
    assert r.player.stops == 1
    assert not r.of("speech_stopped"), "a server stop is not reported back"


def test_bad_speak_messages_are_warned_and_ignored():
    good = base64.b64encode(b"").decode("ascii")
    for bad in ({"pcm": good, "rate": 7999}, {"pcm": good, "rate": 48001},
                {"pcm": good, "rate": "24000"}, {"pcm": good, "rate": True},
                {"pcm": good}, {"pcm": "", "rate": 24000}, {"pcm": None, "rate": 24000},
                {"pcm": "not base64!", "rate": 24000}, {"rate": 24000}):
        r = Rig()
        r.config()
        r.out.clear()
        r.c.handle_message(dict({"type": "speak"}, **bad))
        assert not r.player.plays, bad
        assert r.of("log") and r.of("log")[-1]["level"] == "warn", bad


def test_barge_in_on_a_hold_key_down_stops_the_reply_first():
    r = Rig()
    r.config()
    r.player.is_busy = True
    r.press()
    assert r.player.stops == 1
    kinds = [m["type"] if m["type"] != "status" else m["state"] for m in r.out]
    assert r.of("speech_stopped") == [{"type": "speech_stopped", "reason": "hotkey"}]
    assert kinds.index("speech_stopped") < kinds.index("recording"), kinds
    assert r.c.stage == dh.RECORDING, "the press still starts a capture"


def test_barge_in_in_toggle_mode_and_only_while_busy():
    r = Rig()
    r.config(headset="toggle")
    r.press("headset")
    assert r.player.stops == 0 and not r.of("speech_stopped"), "nothing playing: no barge-in"
    r.clock.advance(1.0)
    r.player.is_busy = True
    r.press("headset")                       # the stopping press barges in too
    assert r.player.stops == 1 and len(r.of("speech_stopped")) == 1
    assert len(r.of("clip")) == 1


def test_a_terminal_press_does_not_barge_in():
    r = Rig()
    r.config(terminals=[("ds-1", VK_1, CTRL_ALT)])
    r.player.is_busy = True
    r.press("ds-1")
    assert r.player.stops == 0 and not r.of("speech_stopped")


def test_shutdown_stops_the_player():
    r = Rig()
    r.config()
    r.c.shutdown()
    assert r.player.stops == 1


def main():
    tests = [(n, f) for n, f in sorted(globals().items())
             if n.startswith("test_") and callable(f)]
    failed = 0
    for name, fn in tests:
        try:
            fn()
            print(f"ok   {name}")
        except Exception as e:                            # noqa: BLE001
            failed += 1
            import traceback
            print(f"FAIL {name}: {e!r}")
            traceback.print_exc()
    print(f"{len(tests) - failed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
