"""The global keyboard hook, and nothing else (ported from Butler desk/hotkeys.py).

A `WH_KEYBOARD_LL` hook rather than `RegisterHotKey`, because `RegisterHotKey`
gives no key-UP and push-to-talk is defined by the release.

ctypes on purpose; three traps each cost a run in Butler (measured 2026-09-09):

  1. Without `restype`/`argtypes`, ctypes truncates a 64-bit handle and
     `SetWindowsHookExW` fails with error 126, which reads like a missing DLL.
     hMod NULL is legal for a low-level hook whose proc is in this process.
  2. `dwExtraInfo` is a `ULONG_PTR` VALUE. Passing a pointer to one hands
     Windows an address, and the marker comes back different every event.
  3. `INPUT` must keep its unused union arms (see paste.py) or `SendInput`
     validates `cbSize` and silently presses NOTHING.

RULES THIS FILE EXISTS TO KEEP
------------------------------
The callback does no work. It classifies, suppresses and enqueues. A hook that
blocks stalls every keystroke on the machine, and Windows silently REMOVES a
hook whose thread stops pumping past `LowLevelHooksTimeout`.

NOTHING HERE MAY PRINT, LOG OR LOCK. A console write BLOCKS INDEFINITELY while
the operator has text selected in quick-edit mode, and a lock held by another
thread is the same removed hook. `classify` answers rather than reports.

Our own injected keys carry `MARK` and pass through (the paste chord is Ctrl+V;
a hook reading its own injection would be reading what it just sent).

The table is published by a SINGLE ATTRIBUTE STORE and read ONCE into a local.

A SUPPRESSED KEY CANNOT BE POLLED. Returning non-zero from the callback stops
Windows updating the async key-state table, so `GetAsyncKeyState(vk)` reads UP
for a key that is physically held (Butler measured 5 of 5 each way). Nothing may
ask whether a suppressed key is still down; a lost key-up is recovered by a
TIMEOUT in the coordinator.

The DOWN resolves and the UP REPLAYS it (`_held` maps vk to the binding its
key-down matched), so suppression is symmetric and a release is never
re-resolved from whatever modifiers happen to be held at that instant.
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as w
import queue
import threading

WH_KEYBOARD_LL = 13
WM_KEYDOWN, WM_KEYUP = 0x0100, 0x0101
WM_SYSKEYDOWN, WM_SYSKEYUP = 0x0104, 0x0105

# Modifier mask shared with core/desk-hotkeys.js: ctrl 1, alt 2, shift 4, win 8.
CTRL, ALT, SHIFT, WIN = 1, 2, 4, 8
MODS = {"ctrl": CTRL, "alt": ALT, "shift": SHIFT, "win": WIN}
MOD_ORDER = ("ctrl", "alt", "shift", "win")

VK_CONTROL, VK_SHIFT, VK_MENU = 0x11, 0x10, 0x12
VK_LWIN, VK_RWIN = 0x5B, 0x5C
MOD_VKS = ((VK_CONTROL, CTRL), (VK_MENU, ALT), (VK_SHIFT, SHIFT),
           (VK_LWIN, WIN), (VK_RWIN, WIN))

# Stamped into every keystroke this PROCESS injects. An arbitrary constant whose
# only requirement is that nothing else uses it.
MARK = 0xB1717

DOWN, UP = "down", "up"


def mod_names(mods: int) -> list[str]:
    """The mask as names in canonical order (paste ignores the chord's own)."""
    return [name for name in MOD_ORDER if mods & MODS[name]]


class Binding:
    """One hotkey: a VK code, an exact modifier mask, and what it does. Immutable.

    `action` is "dictate" (a capture) or "terminal" (a PRESS: the server opens
    the shortcut named `id`). A dictate binding carries `mode` -- "hold" (the
    release ends the capture) or a press mode (toggle / silence / endword /
    smartturn, where the UP is ignored) -- and `output`; a terminal binding
    carries neither (None). The hook itself never reads any of these; only the
    coordinator does. They are in the equality key, so a mode change is a
    table change and reaches the hook by `set_table`.

    A press-mode key whose UP was lost (measured: the headset button over RDP
    on a fast double tap) stays in `held`, so its next DOWN is REPLAYED with the
    binding of the old DOWN. That replay is what keeps the button working; the
    coordinator re-resolves it by `id` against the current table.
    """
    __slots__ = ("vk", "mods", "action", "id", "mode", "output")

    def __init__(self, vk: int, mods: int, action: str = "dictate", id: str = "",
                 mode: str | None = None, output: str | None = None):
        object.__setattr__(self, "vk", int(vk))
        object.__setattr__(self, "mods", int(mods))
        object.__setattr__(self, "action", action)
        object.__setattr__(self, "id", id)
        object.__setattr__(self, "mode", mode)
        object.__setattr__(self, "output", output)

    def __setattr__(self, name, value):
        raise AttributeError("Binding is immutable")

    def _key(self):
        return (self.vk, self.mods, self.action, self.id, self.mode, self.output)

    def __eq__(self, other):
        return isinstance(other, Binding) and self._key() == other._key()

    def __hash__(self):
        return hash(self._key())

    def __repr__(self):
        return (f"Binding(vk={self.vk}, mods={self.mods}, action={self.action!r}, "
                f"id={self.id!r}, mode={self.mode!r}, output={self.output!r})")


class Table:
    """An immutable set of bindings, matched on the exact (vk, mods) pair.

    Two bindings on one (vk, mods) are refused: only one could ever fire. One
    key under DIFFERENT modifiers is fine (ctrl+alt+1 and ctrl+alt+shift+1).
    """
    __slots__ = ("bindings", "keys", "_by_chord")

    def __init__(self, *bindings: Binding):
        by_chord = {}
        for b in bindings:
            if (b.vk, b.mods) in by_chord:
                raise ValueError(f"two bindings on vk {b.vk} mods {b.mods}")
            by_chord[(b.vk, b.mods)] = b
        object.__setattr__(self, "bindings", tuple(bindings))
        object.__setattr__(self, "keys", frozenset(b.vk for b in bindings))
        object.__setattr__(self, "_by_chord", by_chord)

    def __setattr__(self, name, value):
        raise AttributeError("Table is immutable")

    def match(self, vk: int, mods: int):
        return self._by_chord.get((vk, mods))

    def __eq__(self, other):
        return isinstance(other, Table) and set(self.bindings) == set(other.bindings)

    def __hash__(self):
        return hash(frozenset(self.bindings))

    def __len__(self):
        return len(self.bindings)


class KBDLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [("vkCode", w.DWORD), ("scanCode", w.DWORD),
                ("flags", w.DWORD), ("time", w.DWORD),
                ("dwExtraInfo", ctypes.c_ulonglong)]


_HOOKPROC = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_int, w.WPARAM, w.LPARAM)


def _user32():
    u = ctypes.WinDLL("user32", use_last_error=True)
    u.SetWindowsHookExW.restype = ctypes.c_void_p
    u.SetWindowsHookExW.argtypes = [ctypes.c_int, _HOOKPROC, ctypes.c_void_p,
                                    w.DWORD]
    u.CallNextHookEx.restype = ctypes.c_long
    u.CallNextHookEx.argtypes = [ctypes.c_void_p, ctypes.c_int, w.WPARAM,
                                 w.LPARAM]
    u.UnhookWindowsHookEx.argtypes = [ctypes.c_void_p]
    u.GetAsyncKeyState.restype = ctypes.c_short
    return u


def modifiers_down(u32=None) -> list[str]:
    """Which modifier keys are PHYSICALLY held right now (names, sorted).

    The HIGH bit is "down now"; the low bit is "pressed since last asked" and
    would report a key released a moment ago.
    """
    u = u32 or _user32()
    names = {VK_CONTROL: "ctrl", VK_SHIFT: "shift", VK_MENU: "alt",
             VK_LWIN: "win", VK_RWIN: "win"}
    return sorted({name for vk, name in names.items()
                   if u.GetAsyncKeyState(vk) & 0x8000})


def input_desktop_reachable() -> tuple[bool, str]:
    """Can this process see the desktop the owner is typing on? `(ok, why_not)`.

    A hook installed on a session that does not own the input desktop SUCCEEDS
    and then receives nothing, forever, with no error. That is what a machine
    reached over RDP becomes when the connection drops or the screen locks.
    Never raises.
    """
    try:
        u = ctypes.WinDLL("user32", use_last_error=True)
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        u.OpenInputDesktop.restype = ctypes.c_void_p
        handle = u.OpenInputDesktop(0, False, 0x0100)   # DESKTOP_READOBJECTS
        if handle:
            u.CloseDesktop(ctypes.c_void_p(handle))
            return True, ""
        err = ctypes.get_last_error()
        ours = w.DWORD()
        k.ProcessIdToSessionId(k.GetCurrentProcessId(), ctypes.byref(ours))
        console = k.WTSGetActiveConsoleSessionId()
        return False, (
            f"this process cannot reach the input desktop (error {err}); it "
            f"is in session {ours.value} and the console session is "
            f"{console}. A hotkey installed here would never fire. The usual "
            f"cause is a locked screen or a disconnected remote session")
    except Exception as e:                                # noqa: BLE001
        return True, f"the input-desktop check itself failed ({e!r})"


def session_protocol() -> int:
    """The current session's client protocol: 0 console, 2 RDP, -1 unknown.

    Switching between the physical console and RDP changes the default audio
    device ("Remote Audio" vs the desk microphone), which is why the
    coordinator re-arms on a change. Never raises.
    """
    try:
        wts = ctypes.WinDLL("wtsapi32", use_last_error=True)
        wts.WTSQuerySessionInformationW.restype = w.BOOL
        wts.WTSQuerySessionInformationW.argtypes = [
            ctypes.c_void_p, w.DWORD, ctypes.c_int,
            ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(w.DWORD)]
        wts.WTSFreeMemory.argtypes = [ctypes.c_void_p]
        buf = ctypes.c_void_p()
        size = w.DWORD()
        # WTS_CURRENT_SERVER_HANDLE is NULL; WTS_CURRENT_SESSION is (DWORD)-1;
        # 16 is WTSClientProtocolType.
        if not wts.WTSQuerySessionInformationW(
                None, 0xFFFFFFFF, 16, ctypes.byref(buf), ctypes.byref(size)):
            return -1
        try:
            if not buf.value or size.value < 2:
                return -1
            return int(ctypes.c_ushort.from_address(buf.value).value)
        finally:
            wts.WTSFreeMemory(buf)
    except Exception:                                     # noqa: BLE001
        return -1


def mods_now(u32) -> int:
    """The modifier bitmask, PHYSICALLY, right now. Runs only for a claimed key."""
    mods = 0
    for vk, bit in MOD_VKS:
        if u32.GetAsyncKeyState(vk) & 0x8000:
            mods |= bit
    return mods


def classify(table, held: dict, vk: int, wparam: int, mods: int):
    """One keyboard edge, decided. Answers `((binding, edge) | None, suppress)`.

    THE SEAM: nothing here touches Win32. It is pure of Windows, not of state:
    it updates `held`, which belongs to the caller (the hook thread).
    """
    if vk not in table.keys and vk not in held:
        # THE HOT PATH, runs for every keystroke on the machine. The `held`
        # half is load-bearing: a key REBOUND AWAY while physically held still
        # owes its key-up, or the capture runs on with the mic open.
        return None, False
    if wparam in (WM_KEYDOWN, WM_SYSKEYDOWN):
        edge = DOWN
    elif wparam in (WM_KEYUP, WM_SYSKEYUP):
        edge = UP
    else:
        return None, False
    if edge is DOWN:
        already = held.get(vk)
        if already is not None:
            # AUTO-REPEAT: replayed, not re-resolved, and still suppressed or
            # the character appears twenty times in the target window.
            return (already, DOWN), True
        binding = table.match(vk, mods)
        if binding is None:
            # Bound key under the WRONG modifiers: passed through and NOT
            # recorded, so its key-up passes through too (symmetric).
            return None, False
        held[vk] = binding
        return (binding, DOWN), True
    binding = held.pop(vk, None)
    if binding is None:
        return None, False
    return (binding, UP), True


class Hook:
    """The hook, its thread, and the queue it feeds with `(binding, edge)`."""

    def __init__(self, table=None):
        self._table = table if table is not None else Table()
        # Owned by the hook thread alone; `set_table` never touches it, so
        # swapping the table mid-hold still lets the release end the press.
        self._held: dict = {}
        self.events: queue.Queue = queue.Queue()
        self.installed = threading.Event()
        self.error: str = ""
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._u32 = None
        self._handle = None
        # Held on the instance so the trampoline is never garbage collected
        # while Windows still holds a pointer to it (a crash in the hook chain).
        self._proc = None

    def set_table(self, table) -> None:
        """Swap the table. ONE assignment, no lock (see module docstring)."""
        self._table = table

    @property
    def table(self):
        return self._table

    def _callback(self, code, wparam, lparam):
        if code != 0:
            return self._u32.CallNextHookEx(None, code, wparam, lparam)
        kb = ctypes.cast(lparam, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents
        if int(kb.dwExtraInfo) == MARK:
            return self._u32.CallNextHookEx(None, code, wparam, lparam)
        table = self._table        # ONCE into a local
        vk = kb.vkCode
        if vk not in table.keys and vk not in self._held:
            return self._u32.CallNextHookEx(None, code, wparam, lparam)
        mods = mods_now(self._u32)
        event, suppress = classify(table, self._held, vk, wparam, mods)
        if event is not None:
            self.events.put(event)
        if suppress:
            return 1
        return self._u32.CallNextHookEx(None, code, wparam, lparam)

    def _run(self) -> None:
        self._u32 = _user32()
        self._proc = _HOOKPROC(self._callback)
        self._handle = self._u32.SetWindowsHookExW(
            WH_KEYBOARD_LL, self._proc, None, 0)
        if not self._handle:
            self.error = (f"SetWindowsHookExW failed, error "
                          f"{ctypes.get_last_error()}")
            self.installed.set()
            return
        self.installed.set()
        msg = w.MSG()
        # PeekMessage in a loop, not GetMessage: a low-level hook thread may
        # get no message for hours and nothing would notice `_stop`.
        while not self._stop.is_set():
            while self._u32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 1):
                self._u32.TranslateMessage(ctypes.byref(msg))
                self._u32.DispatchMessageW(ctypes.byref(msg))
            self._stop.wait(0.005)
        self._u32.UnhookWindowsHookEx(ctypes.c_void_p(self._handle))
        self._handle = None

    def start(self, timeout: float = 5.0) -> bool:
        """Install the hook on its own thread. Answers whether it took."""
        self._thread = threading.Thread(target=self._run, daemon=True,
                                        name="desk-hook")
        self._thread.start()
        self.installed.wait(timeout)
        return bool(self._handle)

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None
