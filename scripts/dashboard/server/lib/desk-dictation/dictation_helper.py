"""Desk dictation helper: hold a key, speak, release, the text is pasted.

Ported from Butler's proven desk agent (`E:/PROJECTS/butler/desk/deskd.py`),
same author. Butler's agent polls an HTTP daemon; this one is a child process
of the ExSecAI dashboard server and speaks JSON lines instead
(docs/plans/2026-10-16-desk-dictation.md):

  stdin  : {"type":"config","dictation":bool,"bindings":[{id,vk,mods,action,
           mode?,output?,stream?}],"silenceMs":..,"pauseMs":..,..},
           {"type":"result","id":N,"text":..,"deliver":..} | {..,"error":..},
           {"type":"stop","id":N}, {"type":"cue","which":..},
           {"type":"clipboard","text":..},
           {"type":"shortcut_result","id":..,"ok":bool},
           {"type":"speak","pcm":b64 PCM16 mono,"rate":8000..48000} (one piece
           of a desk chat reply, queued on `speaker.Player`) and
           {"type":"speak_stop"} (drop the reply now)
  stdout : status / clip / audio / pause / pasted / shortcut / speech_stopped /
           log messages (clip, audio and pause carry the capture's `binding`
           and `mode`). BARGE-IN: any dictate key-DOWN while the reply plays
           stops it and emits {"type":"speech_stopped","reason":"hotkey"}
           before the press is handled, so the server drops the rest too.
           Headset button and stop modes: docs/plans/2026-10-21-headset-button.md
           ("Helper protocol"). A `terminal`
           binding (docs/plans/2026-10-16-desk-terminal-shortcuts.md) emits
           {"type":"shortcut","id":..} on its press; the microphone is opened
           only while `dictation` is true. PROTOCOL ONLY, every line
           through the one `emit` (`make_emitter`), which serialises writers:
           the coordinator, and a beep thread reporting a failed cue.
  stderr : tracebacks.

THE SHAPE: the coordinator thread owns every decision. The hook thread only
classifies and enqueues, PortAudio fills the ring from a third thread, and a
stdin reader thread only parses lines into a queue. Nothing is hooked and no
microphone is opened until the first `config` arrives. The helper exits 0 on
stdin EOF (so a killed server can never leave a system-wide hook installed).

The helper holds NO model: a finished clip is sent to the server, which
transcribes it and answers with a `result`. While waiting the loop keeps
pumping (stuck-key recovery, session watch), it never blocks on the answer.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import queue
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import audio                                           # noqa: E402
import cues                                            # noqa: E402
import hook as hook_mod                                # noqa: E402
import paste as paste_mod                              # noqa: E402
import speaker                                         # noqa: E402

IDLE, RECORDING, PROCESSING = "idle", "recording", "processing"

# What a binding can do. "dictate" is a capture, ended per its `mode`;
# "terminal" is a PRESS that asks the server to open the shortcut it names --
# the helper never sees a path or a command.
ACTIONS = ("dictate", "terminal")
# How a dictate capture ends (core/voice-config.js DESK_STOP_MODES). "hold" is
# the original key-up path, untouched; every other mode is a PRESS mode: a DOWN
# starts or stops, the UP is ignored. `silence` ends itself here; `endword` and
# `smartturn` stream audio and pauses to the server, which answers `stop`.
HOLD = "hold"
PRESS_MODES = ("toggle", "silence", "endword", "smartturn")
MODES = (HOLD,) + PRESS_MODES
STREAM_MODES = ("endword", "smartturn")
# Where the server sends the text (core/voice-config.js DESK_OUTPUTS). The
# helper only carries it; what it does with a transcript is `result.deliver`.
# "agent" = the server sends it to desk chat as a turn (deliver "none" here).
OUTPUTS = ("paste", "paste_enter", "composer", "composer_send", "agent")
# What a `result` asks of the helper. "none" = the server delivers elsewhere
# (a dashboard composer) and the helper just goes idle.
DELIVERIES = ("paste", "paste_enter", "clipboard", "none")

# Shorter than this is a mistouch rather than a dictation.
MIN_HOLD_MS = 200
# A press-mode DOWN this soon after the binding's previous DOWN is dropped: a
# bounce, or auto-repeat from a held numpad *. A CLOCK, never the `_held` set:
# a lost key-up leaves the key "held" forever, and gating on `_held` would
# swallow every later press -- the measured headset failure.
PRESS_DEBOUNCE_S = 0.3
# endword/smartturn hand the server new audio this often.
AUDIO_EVERY_S = 0.5
# A dictate binding with `stream: true` (a composer output: the server shows
# its live words in the dashboard) hands over audio this often instead, in
# EVERY stop mode, hold included. It adds no stop logic: a hold capture still
# ends at the key-up, and only endword/smartturn send pauses.
STREAM_AUDIO_EVERY_S = 0.2
# An open stream that delivers nothing for this long is dead, not quiet: a live
# stream produces a block every 32 ms whether or not anyone is speaking.
STREAM_DEAD_S = 1.0
# How far past the ceiling a key-up may be before it is concluded never to
# come. The mic stopped accumulating at the ceiling, so waiting costs no audio.
STUCK_SLACK_S = 3.0
# A result that never arrives is a failure.
RESULT_TIMEOUT_S = 60.0
TICK_S = 0.01
WATCH_S = 2.0
# A loop gap this long means the machine slept; the audio device and the
# session may be different now.
LOOP_GAP_S = 10.0
# Failed arming (no mic, hook refused) is retried at this interval.
RETRY_S = 5.0
# A `speak` piece's sample rate must be in this range (kokoro is 24000).
SPEAK_RATES = (8000, 48000)

EOF = object()


class Coordinator:
    """The state machine, and the only thing here that decides anything."""

    def __init__(self, *, hook_factory, mic_factory, paste_fn, cue_fn, emit,
                 desktop_fn, protocol_fn, clock=time.monotonic,
                 reinit_fn=audio.reinit_portaudio,
                 clipboard_fn=paste_mod.set_clipboard, player):
        self.hook_factory = hook_factory      # (Table) -> hook
        self.mic_factory = mic_factory        # (preroll_ms, max_seconds) -> mic
        self.paste_fn = paste_fn              # (text, ignore_mods=[...], enter=bool) -> str
        self.clipboard_fn = clipboard_fn      # (text) -> None, raises ClipboardError
        self.player = player                  # speaker.Player: play(pcm, rate), stop(), busy()
        self.cue_fn = cue_fn                  # (theme, which) -> None
        self.emit = emit
        self.desktop_fn = desktop_fn          # () -> (ok, why)
        self.protocol_fn = protocol_fn        # () -> int
        self.clock = clock
        self.reinit_fn = reinit_fn

        self.inbox: queue.Queue = queue.Queue()
        self.stage = IDLE
        self.hook = None
        self.mic = None
        self.exit_requested = False

        self._config: dict | None = None
        self._table = hook_mod.Table()
        self._held: set = set()
        self._capturing_vk: int | None = None
        self._capturing_mods = 0
        self._began_at = 0.0
        # The capture in progress: its id (assigned at the press, so a `stop`
        # can name it), binding id and mode. Cleared by _finish.
        self._capture_id: int | None = None
        self._capture_binding: str | None = None
        self._capture_mode: str | None = None
        self._capture_stream = False          # the binding asked for live audio
        self._last_press: dict = {}           # binding id -> clock of last DOWN
        self._next_audio_at = 0.0
        self._pause_sent = False
        self._next_id = 1
        self._pending_id: int | None = None
        self._pending_mods = 0
        self._pending_seconds = 0.0
        self._result_deadline = 0.0

        self._state = ""
        self._last_status = None
        self._session_key = None
        self._rearm_reason = ""
        self._mic_dirty = False
        self._next_watch = 0.0
        self._retry_at = 0.0
        self._last_tick = clock()

    # -- output ------------------------------------------------------------- #
    def log(self, message: str, level: str = "info") -> None:
        self.emit({"type": "log", "level": level, "message": message})

    def _warn(self, message: str) -> None:
        self.log(message, "warn")

    def _status(self, state: str, detail: str = "") -> None:
        self._state = state
        mic = self.mic.info if self.mic is not None else ""
        key = (state, detail, mic)
        if key == self._last_status:
            return
        self._last_status = key
        self.emit({"type": "status", "state": state, "detail": detail,
                   "mic": mic})

    def _cue(self, which: str) -> None:
        theme = (self._config or {}).get("cues", "off")
        self.cue_fn(theme, which)

    # -- config ------------------------------------------------------------- #
    @staticmethod
    def _validate(msg: dict) -> dict:
        """Check a config at the boundary; raises ValueError naming the field."""
        def num(name, lo, hi, src=msg):
            v = src.get(name)
            if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi:
                raise ValueError(f"{name} must be an integer in {lo}..{hi}, got {v!r}")
            return v
        cue = msg.get("cues")
        if cue not in cues.THEMES:
            raise ValueError(f"cues must be one of {cues.THEMES}, got {cue!r}")
        dictation = msg.get("dictation")
        if not isinstance(dictation, bool):
            raise ValueError(f"dictation must be true or false, got {dictation!r}")
        raw = msg.get("bindings")
        if not isinstance(raw, list):
            raise ValueError(f"bindings must be a list, got {raw!r}")
        bindings = []
        ids = set()
        streams = set()
        for b in raw:
            if not isinstance(b, dict):
                raise ValueError(f"a binding must be an object, got {b!r}")
            action = b.get("action")
            if action not in ACTIONS:
                raise ValueError(f"binding action must be one of {ACTIONS}, got {action!r}")
            if action == "dictate" and not dictation:
                raise ValueError("a dictate binding was sent with dictation off")
            bid = b.get("id")
            if not isinstance(bid, str) or not bid:
                raise ValueError(f"binding id must be a non-empty string, got {bid!r}")
            # Ids name the capture in `clip` and re-resolve a replayed DOWN,
            # so two bindings may share a key table but never an id.
            if bid in ids:
                raise ValueError(f"two bindings with id {bid!r}")
            ids.add(bid)
            mode = output = None
            if action == "dictate":
                mode, output = b.get("mode"), b.get("output")
                if mode not in MODES:
                    raise ValueError(f"binding {bid} mode must be one of {MODES}, got {mode!r}")
                if output not in OUTPUTS:
                    raise ValueError(f"binding {bid} output must be one of {OUTPUTS}, got {output!r}")
                # Kept here, not on hook.Binding: the hook never needs it.
                stream = b.get("stream", False)
                if not isinstance(stream, bool):
                    raise ValueError(f"binding {bid} stream must be true or false, got {stream!r}")
                if stream:
                    streams.add(bid)
            bindings.append(hook_mod.Binding(num("vk", 1, 254, b),
                                             num("mods", 0, 15, b), action, bid,
                                             mode, output))
        try:
            table = hook_mod.Table(*bindings)
        except ValueError as e:
            raise ValueError(f"bindings collide: {e}") from None
        return {"dictation": dictation, "table": table, "streams": frozenset(streams),
                "cues": cue, "prerollMs": num("prerollMs", 0, 2000),
                "maxSeconds": num("maxSeconds", 10, 600),
                "silenceMs": num("silenceMs", 500, 5000),
                "pauseMs": num("pauseMs", 200, 3000)}

    def _apply_config(self, msg: dict) -> None:
        try:
            new = self._validate(msg)
        except ValueError as e:
            self._warn(f"config refused: {e}")
            return
        old = self._config
        self._config = new
        self._table = new["table"]
        if old is None:
            self._arm(reinit=False, reason="first config")
            return
        if old["dictation"] != new["dictation"]:
            # The microphone opens or closes: a full re-arm, applied when idle.
            self._rearm_reason = f"dictation switched {'on' if new['dictation'] else 'off'}"
            return
        if old["table"] != new["table"]:
            if self.hook is not None:
                # Table swap only: the mic stays open, a held key's release
                # is still delivered (the hook's `held` is untouched).
                self.hook.set_table(self._table)
            self.log(f"bindings are now {self._describe()}")
        if new["dictation"] and (old["prerollMs"], old["maxSeconds"]) != (new["prerollMs"], new["maxSeconds"]):
            self._mic_dirty = True        # applied when idle, see _apply_pending

    def _describe(self) -> str:
        return ", ".join(f"{b.action} {b.id} (vk {b.vk} mods {b.mods}"
                         f"{', ' + b.mode if b.mode else ''})"
                         for b in self._table.bindings) or "none"

    def _armed(self) -> bool:
        """Hook installed, and the microphone armed whenever dictation is on
        (open, or found and opened per press when there is no lookback)."""
        return self.hook is not None and (self.mic is not None or not self._config["dictation"])

    # -- arming ------------------------------------------------------------- #
    def _teardown(self) -> None:
        if self.hook is not None:
            self.hook.stop()
            self.hook = None
        if self.mic is not None:
            if self.mic.dropped_blocks:
                self.log(f"the microphone reported {self.mic.dropped_blocks} "
                         f"dropped blocks while it was open")
            self.mic.close()
            self.mic = None
        self._held.clear()
        self._capturing_vk = None
        self._capturing_mods = 0

    def _open_mic(self) -> bool:
        cfg = self._config
        mic = self.mic_factory(cfg["prerollMs"], cfg["maxSeconds"])
        try:
            mic.open()
        except audio.MicrophoneError as e:
            self.mic = None
            self._warn(f"{e}; hotkey stays off")
            self._status("no_mic", str(e))
            self._retry_at = self.clock() + RETRY_S
            return False
        self.mic = mic
        return True

    def _arm(self, reinit: bool, reason: str) -> None:
        """Arm completely: unhook, close mic, (re-init PortAudio), open mic, hook."""
        self._teardown()
        self.stage = IDLE
        self._mic_dirty = False
        self._rearm_reason = ""
        ok, why = self.desktop_fn()
        self._session_key = (ok, self.protocol_fn())
        self._next_watch = self.clock() + WATCH_S
        if not ok:
            # Checked BEFORE anything is opened: a hook on a session that does
            # not own the input desktop succeeds and receives nothing forever.
            self._warn(f"hotkey is on but {why}")
            self._status("no_desktop", why)
            return
        cfg = self._config
        mic_ok = True
        if cfg["dictation"]:
            if reinit:
                try:
                    self.reinit_fn()
                except Exception as e:                # noqa: BLE001
                    self._warn(f"PortAudio re-initialisation failed: {e!r}")
            mic_ok = self._open_mic()
            # No microphone stops dictation, not the terminal shortcuts: with
            # one of those bound the hook still goes on, status stays no_mic,
            # and _watch retries the whole arm.
            if not mic_ok and not any(b.action == "terminal" for b in self._table.bindings):
                return
        hook = self.hook_factory(self._table)
        if not hook.start():
            self._warn(f"the keyboard hook would not install ({hook.error}); "
                       f"hotkey stays off")
            if self.mic is not None:
                self.mic.close()
                self.mic = None
            self._status("hook_failed", hook.error)
            self._retry_at = self.clock() + RETRY_S
            return
        self.hook = hook
        if not mic_ok:
            self.log(f"armed ({reason}) WITHOUT the microphone: {self._describe()}; "
                     f"the terminal shortcuts work, dictation does not")
            return
        mic = f", microphone {self.mic.info}" if self.mic is not None else ", no microphone (dictation off)"
        self.log(f"armed ({reason}): {self._describe()}, {cfg['prerollMs']} ms "
                 f"lookback, {cfg['maxSeconds']} s ceiling{mic}")
        self._status("armed")

    def _reopen_mic_only(self) -> None:
        """New preroll/ceiling: the ring is sized at construction, so a new mic."""
        self._mic_dirty = False
        if self.hook is None or self.mic is None:
            self._arm(reinit=False, reason="settings changed")
            return
        self.mic.close()
        self.mic = None
        if not self._open_mic():
            return
        self.log(f"microphone reopened with new settings: {self.mic.info}")
        self._status("armed")

    # -- the loop ----------------------------------------------------------- #
    def tick(self) -> bool:
        """One 10 ms pass. Answers False once the helper should exit."""
        now = self.clock()
        gap = now - self._last_tick
        self._last_tick = now
        self._drain_inbox()
        if self.exit_requested:
            return False
        self._drain_hook()
        self.check_stuck()
        self._pump_capture(now)
        self._check_result_timeout()
        self._watch(now, gap)
        self._apply_pending()
        return True

    def _drain_inbox(self) -> None:
        while True:
            try:
                msg = self.inbox.get_nowait()
            except queue.Empty:
                return
            if msg is EOF:
                self.exit_requested = True
                return
            self.handle_message(msg)

    def handle_message(self, msg) -> None:
        if not isinstance(msg, dict):
            self._warn(f"ignored a non-object message: {str(msg)[:80]!r}")
            return
        kind = msg.get("type")
        if kind == "config":
            self._apply_config(msg)
        elif kind == "result":
            self._on_result(msg)
        elif kind == "stop":
            # The server's end-of-turn verdict (endword / smartturn). Ignored
            # unless it names the capture still recording: a press may have
            # ended it while the server was deciding.
            if self.stage == RECORDING and msg.get("id") == self._capture_id:
                self.log(f"the server ended capture {self._capture_id}")
                self._finish()
        elif kind == "cue":
            which = msg.get("which")
            if which in cues.WHICH:
                self._cue(which)
            else:
                self._warn(f"ignored a cue {which!r} (not one of {cues.WHICH})")
        elif kind == "clipboard":
            # Any stage: a composer delivery no tab claimed falls back here.
            self._to_clipboard(msg.get("text"))
        elif kind == "speak":
            self._speak(msg)
        elif kind == "speak_stop":
            self.player.stop()
        elif kind == "shortcut_result":
            # Success is the window appearing; only a failure needs a sound.
            if not msg.get("ok"):
                self._cue("fail")
        elif kind == "_bad_line":
            self._warn(f"ignored an unparseable line: {msg.get('line')!r}")
        else:
            self._warn(f"ignored an unknown message type {kind!r}")

    def _speak(self, msg: dict) -> None:
        """One reply piece: checked at the boundary, then queued on the player."""
        rate, raw = msg.get("rate"), msg.get("pcm")
        lo, hi = SPEAK_RATES
        if isinstance(rate, bool) or not isinstance(rate, int) or not lo <= rate <= hi:
            self._warn(f"ignored a speak message: rate must be an integer in {lo}..{hi}, got {rate!r}")
            return
        try:
            if not isinstance(raw, str):
                raise ValueError(f"pcm must be a base64 string, got {type(raw).__name__}")
            pcm = base64.b64decode(raw, validate=True)
        except ValueError as e:
            self._warn(f"ignored a speak message: {e}")
            return
        if not pcm:
            self._warn("ignored a speak message with no audio")
            return
        self.player.play(pcm, rate)

    def _drain_hook(self) -> None:
        if self.hook is None:
            return
        while True:
            try:
                binding, edge = self.hook.events.get_nowait()
            except queue.Empty:
                return
            self._handle_edge(binding, edge)

    def _handle_edge(self, binding, edge: str) -> None:
        if binding.action == "dictate" and edge == hook_mod.DOWN and self.player.busy():
            # BARGE-IN, every dictate mode: the owner is about to speak, so the
            # reply stops now and the server drops what it has not sent yet.
            self.player.stop()
            self.emit({"type": "speech_stopped", "reason": "hotkey"})
        if binding.action == "dictate":
            current = self._current(binding)
            if (current or binding).mode != HOLD:
                self._handle_press(current, edge)
                return
        if edge == hook_mod.UP:
            self._held.discard(binding.vk)
            # Only the key that OWNS the capture ends it.
            if (self.stage == RECORDING and self._capturing_vk == binding.vk
                    and self._capture_mode == HOLD):
                self._finish()
            return
        # A low-level hook delivers a held key as a stream of key-downs; only
        # the leading edge is an instruction.
        if binding.vk in self._held:
            return
        self._held.add(binding.vk)
        if binding.action == "terminal":
            # A PRESS, not a hold, and independent of the dictation stage: a
            # terminal may be opened mid-recording. The server owns the path
            # and the command; this only names the shortcut.
            self.emit({"type": "shortcut", "id": binding.id})
            return
        # The current table's binding, so the clip names today's mode.
        self._begin(self._current(binding) or binding)

    def _current(self, binding):
        """The binding with this id in the CURRENT table, or None. A replayed
        DOWN after a lost UP carries the binding of the old table."""
        for b in self._table.bindings:
            if b.id == binding.id and b.action == binding.action:
                return b
        return None

    def _handle_press(self, binding, edge: str) -> None:
        """A press-mode binding: DOWN starts or stops, UP is never an instruction."""
        if edge == hook_mod.UP or binding is None:
            return
        now = self.clock()
        last = self._last_press.get(binding.id)
        self._last_press[binding.id] = now
        if last is not None and now - last < PRESS_DEBOUNCE_S:
            return
        if self.stage == IDLE:
            self._begin(binding)
        elif self.stage == RECORDING and self._capture_binding == binding.id:
            self._finish()

    def _watch(self, now: float, gap: float) -> None:
        if self._config is None:
            return
        gap_hit = gap > LOOP_GAP_S
        if gap_hit:
            self._rearm_reason = f"loop gap of {gap:.0f} s (sleep or resume)"
        if now >= self._next_watch or gap_hit:
            self._next_watch = now + WATCH_S
            ok, _why = self.desktop_fn()
            key = (ok, self.protocol_fn())
            if key != self._session_key:
                self._rearm_reason = (f"session changed "
                                      f"(desktop reachable {key[0]}, protocol {key[1]})")
                if self.stage == RECORDING:
                    # An RDP drop or lock: the key-up (hold) or second press
                    # (toggle) may never come, and the device under the stream
                    # is about to change. Transcribe what was heard now; the
                    # re-arm waits for the result as before.
                    self._warn(f"{self._rearm_reason} during capture "
                               f"{self._capture_id}; finishing it now")
                    if self._capturing_vk is not None:
                        self._held.discard(self._capturing_vk)
                    self._finish()
            elif self._state in ("no_mic", "hook_failed") and now >= self._retry_at:
                self._rearm_reason = f"retrying after {self._state}"

    def _apply_pending(self) -> None:
        """Re-arm / reopen, but only when no capture or recognition is running."""
        if self.stage != IDLE or self._config is None:
            return
        if self._rearm_reason:
            reason = self._rearm_reason
            self._arm(reinit=True, reason=reason)
        elif self._mic_dirty:
            self._reopen_mic_only()

    # -- capture ------------------------------------------------------------ #
    def _revive(self, why: str) -> bool:
        """A deaf stream never recovers by itself; a fresh one delivers at once."""
        self.log(f"the microphone {why}; reopening it")
        try:
            self.mic.reopen()
        except audio.MicrophoneError as e:
            self._warn(f"the microphone would not reopen: {e}")
            return False
        self.log(f"the microphone is open again: {self.mic.info}")
        return True

    def _begin(self, binding) -> None:
        if self.stage != IDLE or self.mic is None:
            return
        self._capturing_vk = binding.vk
        self._capturing_mods = binding.mods
        self._capture_id = self._next_id
        self._next_id += 1
        self._capture_binding = binding.id
        self._capture_mode = binding.mode
        self._capture_stream = binding.id in self._config["streams"]
        self._pause_sent = False
        # Checked BEFORE the capture so the press WORKS instead of failing
        # with a better message. Only a held-open stream can be stale; a
        # per-press one is opened fresh by begin().
        if self.mic.holds_open and self.mic.silent_for() > STREAM_DEAD_S:
            self._revive(f"has delivered nothing for {self.mic.silent_for():.1f} s")
        # begin() FIRST, then the cue: a 0.6 s marimba must never delay the
        # capture start or clip the first word.
        try:
            self.mic.begin()
        except audio.MicrophoneError as e:
            # Per press the device opens HERE. Loud, and nothing is left
            # recording: the stage stays IDLE so the next press tries again.
            self._warn(f"{e}; this press records nothing, the next one tries again")
            self._cue("fail")
            self._capturing_vk = None
            self._capturing_mods = 0
            self._capture_id = self._capture_binding = self._capture_mode = None
            self._capture_stream = False
            return
        self._cue("start")
        self._began_at = self.clock()
        self._next_audio_at = self._began_at + self._audio_every()
        self.stage = RECORDING
        self._status("recording")

    def check_stuck(self) -> None:
        """Recover a key-up the hook never delivered. A TIMEOUT, never a poll:
        a suppressed key reads as UP in GetAsyncKeyState. It cannot fire early,
        the mic stopped accumulating at the ceiling already."""
        if (self.stage != RECORDING or self._capturing_vk is None
                or self._capture_mode != HOLD):
            return
        ceiling = self._config["maxSeconds"]
        held_s = self.clock() - self._began_at
        if held_s < ceiling + STUCK_SLACK_S:
            return
        self._warn(f"no key-up arrived in {held_s:.0f} s, past the {ceiling} s "
                   f"ceiling; finishing this capture so the hotkey works again")
        self._held.discard(self._capturing_vk)
        self._finish()

    def _audio_every(self) -> float:
        return STREAM_AUDIO_EVERY_S if self._capture_stream else AUDIO_EVERY_S

    def _pump_capture(self, now: float) -> None:
        """A press-mode capture's own ending: the ceiling, `silence`, and the
        audio / pause stream of endword and smartturn. No key-up exists here,
        so the stuck-key slack does not apply; the ceiling is exact. A
        `stream` binding's audio is sent here too, in any mode (hold
        included), and decides nothing."""
        mode = self._capture_mode
        if self.stage != RECORDING or mode is None:
            return
        cfg = self._config
        if mode != HOLD and now - self._began_at >= cfg["maxSeconds"]:
            self.log(f"the {cfg['maxSeconds']} s ceiling ended capture {self._capture_id}")
            self._finish()
            return
        mic = self.mic
        if mode == "silence" and mic.speech_heard and mic.silent_ms >= cfg["silenceMs"]:
            self._finish()
            return
        if mode not in STREAM_MODES and not self._capture_stream:
            return
        if now >= self._next_audio_at:
            self._next_audio_at = now + self._audio_every()
            self._send_audio()
        if mode not in STREAM_MODES:
            return
        if mic.speech_heard and mic.silent_ms >= cfg["pauseMs"]:
            if not self._pause_sent:
                # The tail FIRST: the server judges the pause on the audio it
                # holds, and the last words are in the unsent blocks.
                self._send_audio()
                self._pause_sent = True
                self.emit({"type": "pause", "id": self._capture_id,
                           "binding": self._capture_binding, "mode": self._capture_mode,
                           "silentMs": mic.silent_ms, "speechMs": mic.speech_ms})
        else:
            self._pause_sent = False          # speech resumed: the next pause counts

    def _send_audio(self) -> None:
        pcm = self.mic.take_new_blocks()
        if not pcm:
            return
        # binding + mode on every capture message, as on `clip`: the server
        # picks endword vs smartturn per binding, and two bindings may differ.
        self.emit({"type": "audio", "id": self._capture_id,
                   "binding": self._capture_binding, "mode": self._capture_mode,
                   "pcm": base64.b64encode(pcm).decode("ascii"),
                   "ms": len(pcm) // audio.BYTES_PER_MS})

    def _finish(self) -> None:
        held_ms = (self.clock() - self._began_at) * 1000.0
        pcm, overflowed = self.mic.end()
        mods = self._capturing_mods
        clip_id, binding_id, mode = self._capture_id, self._capture_binding, self._capture_mode
        self._capturing_vk = None
        self._capturing_mods = 0
        self._capture_id = self._capture_binding = self._capture_mode = None
        self._capture_stream = False
        self._cue("stop")
        if held_ms >= MIN_HOLD_MS and self.mic.live_blocks == 0:
            # The DEVICE failed (not silence): checked before anything else,
            # both paths below would misreport it as a statement about speech.
            self._warn(f"NO AUDIO: the microphone delivered nothing while the "
                       f"key was held for {held_ms:.0f} ms -- {self.mic.info}. "
                       f"Another application may be holding it.")
            self._cue("fail")
            if self.mic.holds_open:
                self._revive("delivered no audio during a capture")
            else:
                self.log("the microphone is released; the next press opens it fresh")
            self._go_idle()
            return
        if held_ms < MIN_HOLD_MS or not pcm:
            # A brushed key, not a dictation. Silent on purpose.
            self._go_idle()
            return
        seconds = len(pcm) / (audio.SAMPLE_RATE * 2)
        if overflowed:
            self.log(f"the ceiling stopped this capture at {seconds:.0f} s; "
                     f"transcribing what was heard")
        self._pending_id = clip_id
        self._pending_mods = mods
        self._pending_seconds = seconds
        self._result_deadline = self.clock() + RESULT_TIMEOUT_S
        self.stage = PROCESSING
        self.emit({"type": "clip", "id": clip_id, "binding": binding_id, "mode": mode,
                   "pcm": base64.b64encode(pcm).decode("ascii"),
                   "seconds": round(seconds, 3), "overflowed": bool(overflowed)})
        self._status("processing")

    def _go_idle(self) -> None:
        """Back to IDLE. Load-bearing: a stage left in PROCESSING refuses every
        future press and the owner has a dead hotkey with nothing to say why."""
        self.stage = IDLE
        self._pending_id = None
        if self._armed():
            self._status("armed")

    # -- results ------------------------------------------------------------ #
    def _on_result(self, msg: dict) -> None:
        rid = msg.get("id")
        if self.stage != PROCESSING or rid != self._pending_id:
            self._warn(f"ignored a result for id {rid!r} (waiting for {self._pending_id!r})")
            return
        try:
            text = msg.get("text")
            error = msg.get("error")
            if error or not isinstance(text, str) or not text.strip():
                # NOTHING is written: not the clipboard, not a keystroke.
                self._warn(f"no text for clip {rid}: {error or 'empty transcript'} "
                           f"[{self._pending_seconds:.1f} s of audio]")
                self._cue("fail")
                return
            deliver = msg.get("deliver")
            if deliver not in DELIVERIES:
                self._warn(f"result for clip {rid} has no valid deliver ({deliver!r}, "
                           f"one of {DELIVERIES}); nothing written")
                self._cue("fail")
                return
            if deliver == "none":
                # The server took the text (a dashboard composer). Nothing to
                # write here, and no cue: the stop cue already played.
                self.log(f"clip {rid}: {len(text)} chars handed to the server")
                return
            try:
                if deliver == "clipboard":
                    self.clipboard_fn(text)
                    how = "clipboard"
                else:
                    # The capturing chord's OWN modifiers are excluded from the
                    # modifier wait: injecting a key-up for a held key desyncs it.
                    how = self.paste_fn(text, ignore_mods=hook_mod.mod_names(self._pending_mods),
                                        enter=deliver == "paste_enter")
            except paste_mod.ClipboardError as e:
                self._warn(f"the clipboard refused the transcript: {e}")
                self._cue("fail")
                return
            if how.startswith("blocked"):
                self._warn(f"{how}; the text is on the clipboard")
            self.emit({"type": "pasted", "id": rid, "how": how, "chars": len(text)})
        finally:
            self._go_idle()

    def _to_clipboard(self, text) -> None:
        if not isinstance(text, str) or not text:
            self._warn(f"ignored a clipboard message without text ({text!r})")
            return
        try:
            self.clipboard_fn(text)
        except paste_mod.ClipboardError as e:
            self._warn(f"the clipboard refused {len(text)} chars: {e}")
            self._cue("fail")
            return
        self.log(f"{len(text)} chars put on the clipboard")

    def _check_result_timeout(self) -> None:
        if self.stage != PROCESSING or self.clock() < self._result_deadline:
            return
        self._warn(f"no result for clip {self._pending_id} within "
                   f"{RESULT_TIMEOUT_S:.0f} s; giving up")
        self._cue("fail")
        self._go_idle()

    # -- lifetime ----------------------------------------------------------- #
    def shutdown(self) -> None:
        self.player.stop()
        self._teardown()
        self.stage = IDLE

    def run(self, sleep=time.sleep) -> int:
        try:
            while self.tick():
                sleep(TICK_S)
        finally:
            self.shutdown()
        return 0


def _pipe_lines(stream):
    """Yield the raw lines of a pipe WITHOUT ever leaving a blocking read pending.

    MEASURED 2026-10-16: while one thread sat in a blocking read on stdin,
    opening the microphone (`sounddevice.InputStream`) on another thread waited
    for that read to complete -- 5.2 s, then forever with a quiet server. The
    server sends ONE config and waits, so the helper never armed. Windows
    serialises synchronous I/O on a handle, and PortAudio's device open touches
    it. So this asks the pipe how many bytes are waiting (`PeekNamedPipe`) and
    reads exactly those, which cannot block. A broken pipe is EOF.
    """
    import ctypes
    import ctypes.wintypes as w
    import msvcrt

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.PeekNamedPipe.argtypes = [ctypes.c_void_p, ctypes.c_void_p, w.DWORD,
                                  ctypes.c_void_p, ctypes.POINTER(w.DWORD),
                                  ctypes.c_void_p]
    k32.PeekNamedPipe.restype = w.BOOL
    fd = stream.fileno()
    handle = msvcrt.get_osfhandle(fd)
    avail = w.DWORD()
    pending = b""
    while True:
        if not k32.PeekNamedPipe(handle, None, 0, None, ctypes.byref(avail), None):
            break
        if not avail.value:
            time.sleep(TICK_S)
            continue
        chunk = os.read(fd, avail.value)
        if not chunk:
            break
        pending += chunk
        while b"\n" in pending:
            line, pending = pending.split(b"\n", 1)
            yield line
    if pending:
        yield pending


def _stdin_reader(inbox: queue.Queue) -> None:
    """Parses lines into the queue; never writes to stdout."""
    try:
        for raw in _pipe_lines(sys.stdin.buffer):
            line = raw.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            try:
                inbox.put(json.loads(line))
            except ValueError:
                inbox.put({"type": "_bad_line", "line": line[:120]})
    finally:
        inbox.put(EOF)


def make_emitter():
    # A lock, because two threads write here (see the module docstring) and an
    # interleaved half-line is a corrupt protocol message. Never taken on the
    # hook or audio callback threads, which do not log at all.
    lock = threading.Lock()

    def emit(obj: dict) -> None:
        line = json.dumps(obj, separators=(",", ":")) + "\n"
        with lock:
            sys.stdout.write(line)
            sys.stdout.flush()
    return emit


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="dictation_helper")
    ap.add_argument("--check", action="store_true",
                    help="import, print one JSON log line and exit 0")
    args = ap.parse_args(argv)
    emit = make_emitter()
    if args.check:
        emit({"type": "log", "level": "info",
              "message": f"check ok, python {sys.version.split()[0]}, os {os.name}"})
        return 0

    def log_cb(message: str) -> None:
        emit({"type": "log", "level": "warn", "message": message})

    coord = Coordinator(
        hook_factory=hook_mod.Hook,
        mic_factory=lambda preroll, ceiling: audio.Microphone(preroll, ceiling),
        paste_fn=paste_mod.paste,
        cue_fn=lambda theme, which: cues.play(theme, which, log_cb),
        emit=emit,
        desktop_fn=hook_mod.input_desktop_reachable,
        protocol_fn=hook_mod.session_protocol,
        player=speaker.Player(log_cb))
    threading.Thread(target=_stdin_reader, args=(coord.inbox,), daemon=True,
                     name="desk-stdin").start()
    coord.log(f"helper up, pid {os.getpid()}, waiting for config")
    return coord.run()


if __name__ == "__main__":
    sys.exit(main())
