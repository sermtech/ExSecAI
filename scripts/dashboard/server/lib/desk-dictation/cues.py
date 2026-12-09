"""Start/stop/fail sounds. `play(theme, which)` never blocks and never raises.

Themes: marimba, pop (Handy's WAVs, see sounds/HANDY-LICENSE.txt, played with
SND_ASYNC), beeps (Butler's tones on a daemon thread), off (silence, including
no failure tone). Failure is a 300 Hz / 220 ms tone in every theme but off.
Problems are reported through the `log` callback, never printed: stdout is the
protocol channel.
"""
from __future__ import annotations

import os
import threading
from pathlib import Path

THEMES = ("marimba", "pop", "beeps", "off")
WHICH = ("start", "stop", "fail")

SOUNDS_DIR = Path(__file__).resolve().parent / "sounds"
_WAVS = {(t, e): SOUNDS_DIR / f"{t}_{e}.wav"
         for t in ("marimba", "pop") for e in ("start", "stop")}
_missing = [str(p) for p in _WAVS.values() if not p.is_file()]
if _missing:
    # Fail fast at import: a missing file would otherwise be a silent cue.
    raise FileNotFoundError("desk-dictation sound files missing: "
                            + ", ".join(_missing))

_TONES = {"start": (880, 120), "stop": (660, 150), "fail": (300, 220)}
_IS_WINDOWS = os.name == "nt"


def _beep(freq: int, ms: int, log) -> None:
    try:
        import winsound
        winsound.Beep(freq, ms)
    except Exception as e:                                # noqa: BLE001
        if log:
            log(f"the cue would not sound: {e!r}")


def play(theme: str, which: str, log=None) -> None:
    try:
        if theme == "off" or not _IS_WINDOWS:
            return
        if theme not in THEMES or which not in WHICH:
            if log:
                log(f"unknown cue {theme!r}/{which!r}")
            return
        if which != "fail" and theme in ("marimba", "pop"):
            import winsound
            winsound.PlaySound(
                str(_WAVS[(theme, which)]),
                winsound.SND_FILENAME | winsound.SND_ASYNC | winsound.SND_NODEFAULT)
            return
        freq, ms = _TONES[which]
        threading.Thread(target=_beep, args=(freq, ms, log), daemon=True,
                         name="desk-cue").start()
    except Exception as e:                                # noqa: BLE001
        if log:
            log(f"the cue would not sound: {e!r}")
