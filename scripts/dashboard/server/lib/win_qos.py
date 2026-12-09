"""
Opt a process out of Windows 11 EXECUTION_SPEED power throttling.

Why: Windows 11 may demote a background process's threads onto the E-cores
(measured 2026-10-09: kokoro TTS ONNX threads pinned to CPU16-19 at 100% while
the P-cores idled, synthesis 4.3x -> 0.8x realtime). Clearing the StateMask bit
with the ControlMask bit set tells the scheduler "never throttle this process".
It is a performance setting, not a correctness one: callers log a failure and
carry on.

  python -X utf8 win_qos.py <pid>     exit 0 on success, non-zero + stderr on failure

Single definition. Callers: stt-worker.py (itself, at startup) and
tts-service.js (the CLI, against each forked kokoro child).
"""
import sys

PROCESS_SET_INFORMATION = 0x0200
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
PROCESS_POWER_THROTTLING = 4
EXECUTION_SPEED = 0x1


def _api():
    import ctypes
    from ctypes import wintypes

    class State(ctypes.Structure):
        _fields_ = [("Version", wintypes.ULONG), ("ControlMask", wintypes.ULONG), ("StateMask", wintypes.ULONG)]

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.OpenProcess.restype = wintypes.HANDLE
    k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k32.GetCurrentProcess.restype = wintypes.HANDLE
    k32.CloseHandle.argtypes = [wintypes.HANDLE]
    k32.SetProcessInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    k32.GetProcessInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    return ctypes, k32, State


def _open(k32, ctypes, pid):
    if pid is None:
        return k32.GetCurrentProcess(), False
    h = k32.OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        raise OSError(ctypes.get_last_error(), "OpenProcess(pid=%s) failed" % pid)
    return h, True


def set_high_qos(pid=None):
    """Disable EXECUTION_SPEED throttling for pid (None = this process).

    Returns True on success, False on non-Windows. Raises OSError (with the
    Windows error code) on failure.
    """
    if sys.platform != "win32":
        return False
    ctypes, k32, State = _api()
    h, owned = _open(k32, ctypes, pid)
    try:
        st = State(1, EXECUTION_SPEED, 0)
        if not k32.SetProcessInformation(h, PROCESS_POWER_THROTTLING, ctypes.byref(st), ctypes.sizeof(st)):
            raise OSError(ctypes.get_last_error(), "SetProcessInformation(pid=%s) failed" % pid)
        return True
    finally:
        if owned:
            k32.CloseHandle(h)


def query_qos(pid=None):
    """Read the throttling state back: (ControlMask, StateMask), or None off Windows.

    Note: Windows reports the masks as last SET; a process never opted in
    reads (0, 0).
    """
    if sys.platform != "win32":
        return None
    ctypes, k32, State = _api()
    h, owned = _open(k32, ctypes, pid)
    try:
        st = State(1, 0, 0)
        if not k32.GetProcessInformation(h, PROCESS_POWER_THROTTLING, ctypes.byref(st), ctypes.sizeof(st)):
            raise OSError(ctypes.get_last_error(), "GetProcessInformation(pid=%s) failed" % pid)
        return (st.ControlMask, st.StateMask)
    finally:
        if owned:
            k32.CloseHandle(h)


def main(argv):
    if len(argv) != 2 or not argv[1].isdigit():
        sys.stderr.write("usage: win_qos.py <pid>\n")
        return 2
    try:
        if not set_high_qos(int(argv[1])):
            sys.stderr.write("win_qos: not Windows, nothing applied\n")
            return 3
    except OSError as e:
        sys.stderr.write("win_qos: %s (winerror %s)\n" % (e.strerror or e, e.errno))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
