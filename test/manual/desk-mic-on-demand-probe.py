"""By hand, REAL microphone: does a per-press desk microphone capture and release?

Run: python -X utf8 test/manual/desk-mic-on-demand-probe.py [seconds]

Arms `audio.Microphone(preroll_ms=0)` (no stream), runs one capture of
`seconds` (default 2) on the default input, and reports the blocks it got. A
live 16 kHz stream yields ~31 blocks per second; 0 means the device is open but
silent (the stalled RDP "Remote Audio" case,
docs/plans/2026-10-25-desk-mic-on-demand.md). Afterwards Windows' own record
(CapabilityAccessManager) says whether this interpreter still holds a
microphone -- the helper running on the same python.exe shares that entry, so
read it with the helper idle.
"""
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                "..", "..", "scripts", "dashboard", "server", "lib",
                                "desk-dictation"))
import audio  # noqa: E402

PS = r"""
$k='HKCU:\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged'
$me = '{exe}'.Replace('\','#')
Get-ChildItem $k | Where-Object {{ $_.PSChildName -eq $me }} | ForEach-Object {{
  if ((Get-ItemProperty $_.PSPath).LastUsedTimeStop -eq 0) {{ 'HOLDING' }} else {{ 'released' }} }}
"""


def holding() -> str:
    out = subprocess.run(["powershell", "-NoProfile", "-Command",
                          PS.format(exe=sys.executable)],
                         capture_output=True, text=True, timeout=30)
    return out.stdout.strip() or "no record for this interpreter"


def main() -> int:
    seconds = float(sys.argv[1]) if len(sys.argv) > 1 else 2.0
    mic = audio.Microphone(preroll_ms=0, max_seconds=30)
    mic.open()
    print(f"armed: {mic.info}; stream open: {mic.live}")
    t0 = time.monotonic()
    mic.begin()
    print(f"begin() took {1000 * (time.monotonic() - t0):.0f} ms")
    time.sleep(seconds)
    pcm, _ = mic.end()
    blocks = mic.live_blocks
    print(f"captured {blocks} blocks ({len(pcm) / (audio.SAMPLE_RATE * 2):.2f} s) "
          f"in {seconds:.1f} s; expect ~{int(seconds * 31)}; stream open after end: {mic.live}")
    time.sleep(1.0)
    print(f"windows says this interpreter is: {holding()}")
    return 0 if blocks else 1


if __name__ == "__main__":
    sys.exit(main())
