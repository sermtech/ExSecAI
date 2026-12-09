"""Reproduce the stall that `dictation_helper._pipe_lines` exists to prevent.

MEASURED 2026-10-16: with a thread blocked in a plain read on stdin (a pipe),
opening a sounddevice InputStream on another thread waited until that read
completed. Run by hand; it OPENS THE DEFAULT MICROPHONE for a moment (nothing
is recorded or kept) and prints how long the open took in each mode.

    python -X utf8 test/manual/desk-dictation-stdin-probe.py

Expected: "blocking" open about 3 s (it waits for the parent's line),
"peek" open well under 1 s.
"""
import os
import subprocess
import sys
import time

HELPER_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "scripts",
                          "dashboard", "server", "lib", "desk-dictation")

CHILD = r'''
import sys, threading, time
sys.path.insert(0, sys.argv[2])
mode = sys.argv[1]
if mode == "blocking":
    target = lambda: sys.stdin.buffer.readline()
else:
    import dictation_helper as dh
    target = lambda: list(dh._pipe_lines(sys.stdin.buffer))
threading.Thread(target=target, daemon=True).start()
time.sleep(0.3)
import sounddevice as sd
t = time.time()
s = sd.InputStream(samplerate=16000, channels=1, dtype="int16", blocksize=512)
s.start(); s.close()
print(f"{mode}: microphone open took {time.time() - t:.2f} s", flush=True)
'''

for mode in ("blocking", "peek"):
    p = subprocess.Popen([sys.executable, "-X", "utf8", "-u", "-c", CHILD, mode, HELPER_DIR],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    time.sleep(3)
    try:
        p.stdin.write("unblock\n")
        p.stdin.close()
    except OSError:
        pass  # the child already finished: its open did not wait for us
    print(p.communicate(timeout=15)[0].strip())
