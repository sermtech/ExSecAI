"""The clipboard, and getting text into the focused window (Butler desk/paste.py).

Ctrl+V path only. Rules paid for by somebody else:

- The chord is RAW VK CODES, never characters (a character-derived scancode
  breaks on Russian, AZERTY and Dvorak; VK_V is VK_V on every layout).
- The owner's own modifiers are waited for (bounded), except the capturing
  chord's own, or the target sees Ctrl+Alt+V instead of Ctrl+V.
- No paste-delay SETTING: one conservative constant (Handy's #502 walked a
  delay through ten values and reproduced the wrong-clipboard bug at each).
- The clipboard is NOT restored. The owner wants the transcript to stay on it.
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as w
import time

from hook import MARK, modifiers_down

CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002
INPUT_KEYBOARD = 1
KEYEVENTF_KEYUP = 0x0002
VK_V = 0x56
VK_RETURN = 0x0D
VK_CONTROL, VK_SHIFT = 0x11, 0x10

CHORD_HOLD_S = 0.100         # modifier held around the keypress
CLIPBOARD_SETTLE_S = 0.120   # target must be able to READ the clipboard
MODIFIER_WAIT_S = 1.0        # bounded: a stuck modifier must not lose the text


class _U(ctypes.Union):
    class _KEYBDINPUT(ctypes.Structure):
        _fields_ = [("wVk", w.WORD), ("wScan", w.WORD), ("dwFlags", w.DWORD),
                    ("time", w.DWORD), ("dwExtraInfo", ctypes.c_ulonglong)]
    # The unused arms are LOAD-BEARING: keyboard-only the struct is 32 bytes
    # instead of 40 and SendInput silently presses nothing.
    _fields_ = [("ki", _KEYBDINPUT), ("pad", ctypes.c_byte * 32)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", w.DWORD), ("u", _U)]


def _dlls():
    u = ctypes.WinDLL("user32", use_last_error=True)
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    for fn, rt in ((u.GetClipboardData, ctypes.c_void_p),
                   (u.SetClipboardData, ctypes.c_void_p),
                   (k.GlobalAlloc, ctypes.c_void_p),
                   (k.GlobalLock, ctypes.c_void_p)):
        fn.restype = rt
    u.SetClipboardData.argtypes = [w.UINT, ctypes.c_void_p]
    u.GetClipboardData.argtypes = [w.UINT]
    # argtypes matter as much as restype: without them ctypes marshals the
    # 64-bit HGLOBAL as a C int and overflows.
    k.GlobalAlloc.argtypes = [w.UINT, ctypes.c_size_t]
    k.GlobalLock.argtypes = [ctypes.c_void_p]
    k.GlobalUnlock.argtypes = [ctypes.c_void_p]
    return u, k


class ClipboardError(RuntimeError):
    """The clipboard could not be opened or written. Loud, never silent."""


def _open(u32, tries: int = 50) -> bool:
    """The clipboard is system-wide and another process may hold it: retry."""
    for _ in range(tries):
        if u32.OpenClipboard(None):
            return True
        time.sleep(0.02)
    return False


def set_clipboard(text: str) -> None:
    u32, k32 = _dlls()
    buffer = ctypes.create_unicode_buffer(text)
    if not _open(u32):
        raise ClipboardError("another process is holding the clipboard")
    try:
        u32.EmptyClipboard()
        handle = k32.GlobalAlloc(GMEM_MOVEABLE, ctypes.sizeof(buffer))
        pointer = k32.GlobalLock(handle)
        ctypes.memmove(pointer, ctypes.byref(buffer), ctypes.sizeof(buffer))
        k32.GlobalUnlock(handle)
        if not u32.SetClipboardData(CF_UNICODETEXT, handle):
            raise ClipboardError(
                f"SetClipboardData refused, error {ctypes.get_last_error()}")
    finally:
        u32.CloseClipboard()


def _send(u32, *keys, mark: int = MARK) -> int:
    """`keys` is `(vk, is_up)` pairs. Answers how many events were accepted.
    Every event carries `MARK` so our own hook passes it through."""
    events = (INPUT * len(keys))()
    for i, (vk, up) in enumerate(keys):
        events[i].type = INPUT_KEYBOARD
        events[i].u.ki.wVk = vk
        events[i].u.ki.dwFlags = KEYEVENTF_KEYUP if up else 0
        events[i].u.ki.dwExtraInfo = mark
    return u32.SendInput(len(keys), ctypes.byref(events),
                         ctypes.sizeof(INPUT))


def wait_for_modifiers(budget_s: float = MODIFIER_WAIT_S,
                       ignore=()) -> list[str]:
    """Block until no modifier is physically down, or the budget expires.

    Answers whatever is STILL down. `ignore` names the capturing chord's own
    modifiers: the owner is still pressing them when the transcript lands, and
    injecting a key-up for a held key leaves Windows and the app disagreeing
    about it until it is pressed and released again.
    """
    skip = set(ignore or ())
    deadline = time.monotonic() + budget_s
    while time.monotonic() < deadline:
        still = [m for m in modifiers_down() if m not in skip]
        if not still:
            return []
        time.sleep(0.02)
    return [m for m in modifiers_down() if m not in skip]


def paste(text: str, ignore_mods=(), enter: bool = False) -> str:
    """Put `text` on the clipboard and press Ctrl+V (then Enter). Answers what it did.

    `enter` (the `paste_enter` output) is a SEPARATE VK_RETURN after the chord
    is fully released, one CHORD_HOLD_S later: sent inside the chord it would be
    Ctrl+Enter, which many apps read as something else (send-without-newline,
    run cell). Never sent when the chord was blocked -- an Enter into a window
    that did not get the text would submit whatever was there before.
    """
    set_clipboard(text)
    u32, _k32 = _dlls()
    stuck = wait_for_modifiers(ignore=ignore_mods)
    if stuck:
        # Explicit key-ups rather than pressing anyway: Ctrl+Shift+V is often
        # "paste without formatting", or nothing at all.
        _send(u32, (VK_CONTROL, True), (VK_SHIFT, True))
    time.sleep(CLIPBOARD_SETTLE_S)
    sent = _send(u32, (VK_CONTROL, False), (VK_V, False))
    time.sleep(CHORD_HOLD_S)
    sent += _send(u32, (VK_V, True), (VK_CONTROL, True))
    if sent != 4:
        # UIPI: SendInput reports an elevated target by accepting fewer
        # events. The text is still on the clipboard: degraded, not lost.
        return f"blocked ({sent}/4 events accepted; elevated window?)"
    how = "pasted"
    if enter:
        time.sleep(CHORD_HOLD_S)
        sent = _send(u32, (VK_RETURN, False), (VK_RETURN, True))
        if sent != 2:
            return f"pasted, Enter blocked ({sent}/2 events accepted)"
        how = "pasted+enter"
    return how if not stuck else f"{how} (after clearing {'+'.join(stuck)})"
