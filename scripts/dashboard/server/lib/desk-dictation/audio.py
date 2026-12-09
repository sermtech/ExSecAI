"""The desk microphone, with a lookback ring in front of it (Butler desk/audio.py).

WHY A RING AND NOT AN OPEN-ON-KEYDOWN STREAM: opening the stream returned in
27 ms yet one second of wall clock after that yielded 0.74 s of audio (Butler,
measured 2026-09-09), so about 260 ms of the first syllable goes missing. The
stream is held open while armed, a bounded ring keeps the last `preroll_ms`,
and key-down is an INDEX into audio that already exists.

Privacy cost, stated: the last `preroll_ms` of the room is in this process's
memory while armed. It never reaches disk and none of it leaves the machine
unless the key is held.

THE PAUSE DETECTOR (`PauseDetector`, docs/plans/2026-10-21-headset-button.md)
lets the press modes end a capture without a second press: `silence` finishes
in the helper, `endword` / `smartturn` report each pause to the server. It is
an ENERGY gate, not a VAD -- RMS per block against an adaptive noise floor --
because the helper holds no model and the STT worker's VAD has one stream
owner. Stdlib only. Its constants are UNMEASURED on RDP "Remote Audio"; the
`maxSeconds` ceiling still ends a capture the gate never closes.
"""
from __future__ import annotations

import array
import collections
import math
import threading
import time

SAMPLE_RATE = 16000
BLOCK = 512                  # 32 ms at 16 kHz, the ring's granularity
BYTES_PER_MS = SAMPLE_RATE * 2 // 1000
BLOCK_MS = BLOCK * 1000 // SAMPLE_RATE

# A block is speech when its RMS is SPEECH_RATIO times the floor (~9.5 dB)
# AND above SPEECH_MIN_RMS, so digital silence (floor 0) does not make every
# breath speech.
SPEECH_RATIO = 3.0
SPEECH_MIN_RMS = 150.0
# Speech must total this much before a pause can count: one click or a cough
# is not "the owner spoke", and `silence` would finish on it.
SPEECH_CONFIRM_MS = 96
# The floor before any quiet block was seen (preroll 0 and speech first).
FLOOR_START = 300.0
# The floor follows quiet blocks quickly; on speech blocks it only CREEPS, so a
# noise that rose above the gate (a fan turning on) is absorbed in seconds
# instead of reading as endless speech.
FLOOR_QUIET_RATE = 0.05
FLOOR_SPEECH_RATE = 0.002


def block_rms(block: bytes) -> float:
    samples = array.array("h")
    samples.frombytes(block[:len(block) - len(block) % 2])
    if not samples:
        return 0.0
    return math.sqrt(sum(x * x for x in samples) / len(samples))


class PauseDetector:
    """Speech / silence bookkeeping for ONE capture. Pure: blocks in, numbers out.

    `speech_heard` once SPEECH_CONFIRM_MS of speech has been seen, `speech_ms`
    the total, `silent_ms` the run of non-speech since the last speech block.
    """

    def __init__(self):
        self.floor = FLOOR_START
        self.speech_ms = 0
        self.silent_ms = 0

    @property
    def speech_heard(self) -> bool:
        return self.speech_ms >= SPEECH_CONFIRM_MS

    def seed(self, blocks) -> None:
        """Start the floor at the quietest lookback block: the min, because the
        lookback may already hold the first syllable."""
        levels = [block_rms(b) for b in blocks]
        if levels:
            self.floor = min(levels)

    def feed(self, block: bytes) -> None:
        rms = block_rms(block)
        if rms > max(self.floor * SPEECH_RATIO, SPEECH_MIN_RMS):
            self.speech_ms += BLOCK_MS
            self.silent_ms = 0
            self.floor += (rms - self.floor) * FLOOR_SPEECH_RATE
            return
        self.silent_ms += BLOCK_MS
        self.floor = min(rms, self.floor + (rms - self.floor) * FLOOR_QUIET_RATE)


class MicrophoneError(RuntimeError):
    """The device could not be opened or died. Loud; the caller decides."""


def reinit_portaudio() -> None:
    """Make PortAudio re-enumerate devices so a changed default is seen.

    PortAudio snapshots the device list at initialisation, so after switching
    between RDP ("Remote Audio") and the physical console the old default would
    keep being opened. Every stream must be closed before calling this.
    """
    import sounddevice as sd
    sd._terminate()
    sd._initialize()


class Microphone:
    """A 16 kHz mono int16 stream, with a lookback ring.

    THE RING IS THE ONLY REASON TO HOLD THE DEVICE OPEN, so `preroll_ms`
    decides it (`holds_open`). Above 0 the stream is open from `open()` to
    `close()`. At 0 `open()` only checks that an input device exists, `begin()`
    opens the stream and `end()` closes it -- the way Handy holds a microphone.
    MEASURED 2026-10-25 (docs/plans/2026-10-25-desk-mic-on-demand.md): an RDP
    "Remote Audio" channel that stalls recovers only when NO process holds the
    device, so a permanently open stream pins it dead for every app.

    16 kHz is asked of the device DIRECTLY (no silent resampler); a refusal is
    a loud MicrophoneError.
    """

    def __init__(self, preroll_ms: int = 400, max_seconds: int = 120,
                 device=None):
        self.preroll_ms = max(0, int(preroll_ms))
        self.max_bytes = int(max_seconds) * SAMPLE_RATE * 2
        self.device = device
        self._stream = None
        self._lock = threading.Lock()
        # maxlen=0 is legal and is what 0 ms MUST mean (no `max(1, ...)`).
        frames = (self.preroll_ms * BYTES_PER_MS) // (BLOCK * 2)
        self._ring: collections.deque = collections.deque(maxlen=frames)
        self._capture: list[bytes] = []
        self._capturing = False
        # How many capture blocks `take_new_blocks` has already handed out.
        self._taken = 0
        self._detector = PauseDetector()
        self._overflow = False
        self._dropped = 0
        # A stream can open cleanly and then receive nothing, with no
        # exception and no status flag; the only evidence is no callbacks.
        self._live_blocks = 0
        self._last_block = 0.0
        self.info = "not open"

    @property
    def holds_open(self) -> bool:
        return self.preroll_ms > 0

    def open(self) -> None:
        """Arm. Held open: start the stream. Per press: only find and describe
        the input device. Raises rather than degrading (fail fast)."""
        if self.holds_open:
            self._start()
            return
        import sounddevice as sd
        try:
            info = sd.query_devices(self.device, kind="input")
            api = sd.query_hostapis(info["hostapi"])["name"]
        except Exception as e:                            # noqa: BLE001
            raise MicrophoneError(f"no desk microphone to open: {e}") from e
        self.info = f"{info['name']!r} via {api}, opened per press"

    def _start(self) -> None:
        import sounddevice as sd

        if self._stream is not None:
            return
        try:
            self._stream = sd.InputStream(
                samplerate=SAMPLE_RATE, channels=1, dtype="int16",
                blocksize=BLOCK, device=self.device, callback=self._on_block)
            self._stream.start()
        except Exception as e:                            # noqa: BLE001
            # A stream constructed but not started still HOLDS the device;
            # leaking it per failed press would pin a stalled RDP channel.
            self.close()
            raise MicrophoneError(
                f"the desk microphone would not open at {SAMPLE_RATE} Hz "
                f"mono int16: {e}") from e
        # The clock starts at OPEN so a stream that never delivers a block is
        # silent for a growing interval, not for ever-zero seconds.
        self._last_block = time.monotonic()
        if self.holds_open:
            # Per press, `info` keeps the arming description: re-describing
            # every capture would flip the status line twice per dictation.
            self.info = self._describe(sd)

    def _describe(self, sd) -> str:
        """Device, host API and rate; the default may be an RDP endpoint."""
        try:
            info = sd.query_devices(self._stream.device)
            api = sd.query_hostapis(info["hostapi"])["name"]
            return (f"{info['name']!r} via {api} at "
                    f"{int(self._stream.samplerate)} Hz")
        except Exception as e:                            # noqa: BLE001
            return f"device {self.device!r} (could not be described: {e!r})"

    def reopen(self) -> None:
        """Close and open again. A deaf stream never recovers on its own
        (Butler, measured) while a fresh one delivers immediately. The ring is
        dropped with the stream: it came from a device that stopped, and
        seeding from it made a dead mic produce a plausible 0.4 s clip.
        """
        self.close()
        with self._lock:
            self._ring.clear()
            self._capture = []
            self._capturing = False
        self.open()

    def close(self) -> None:
        stream, self._stream = self._stream, None
        if stream is None:
            return
        # close() even when stop() fails: a lost device raises on stop, and
        # the unclosed stream would keep holding it.
        try:
            stream.stop()
        except Exception:                                 # noqa: BLE001
            pass
        finally:
            try:
                stream.close()
            except Exception:                             # noqa: BLE001
                pass

    @property
    def live(self) -> bool:
        return self._stream is not None

    def _on_block(self, indata, _frames, _time, status) -> None:
        """PortAudio's thread. Least possible work, never raises, never prints
        (a status flag is COUNTED; an exception here kills the stream)."""
        if status:
            self._dropped += 1
        block = bytes(indata)
        self._last_block = time.monotonic()
        with self._lock:
            self._ring.append(block)
            if self._capturing:
                self._live_blocks += 1
                self._capture.append(block)
                # ~0.1 ms of arithmetic per 32 ms block, only while capturing.
                self._detector.feed(block)
                if sum(map(len, self._capture)) > self.max_bytes:
                    # A key held and never released stops HERE rather than
                    # growing without bound.
                    self._capturing = False
                    self._overflow = True

    def begin(self) -> None:
        """Start accumulating, SEEDED with the ring (the pre-key-down audio)."""
        with self._lock:
            self._capture = list(self._ring)
            self._capturing = True
            self._overflow = False
            self._live_blocks = 0
            self._taken = 0
            # The lookback is part of the utterance: it seeds the floor and is
            # judged like any other block (the first word may be in it).
            self._detector = PauseDetector()
            self._detector.seed(self._capture)
            for block in self._capture:
                self._detector.feed(block)
        if self.holds_open:
            return
        # Per press: the stream opens AFTER the capture state is set, so its
        # first block is captured rather than dropped into a zero-length ring.
        try:
            self._start()
        except MicrophoneError:
            with self._lock:
                self._capturing = False
            raise

    def end(self) -> tuple[bytes, bool]:
        """Stop and answer `(pcm, hit_the_ceiling)`. Per press, release the
        device too -- outside the lock, because stopping the stream waits for
        the PortAudio callback, which takes it."""
        with self._lock:
            self._capturing = False
            pcm = b"".join(self._capture)
            self._capture = []
            self._taken = 0
            overflow = self._overflow
        if not self.holds_open:
            self.close()
        return pcm, overflow

    def take_new_blocks(self) -> bytes:
        """The capture blocks appended since the last call (the lookback on the
        first), for the server's end-of-turn tail. Each block is handed out once."""
        with self._lock:
            new = self._capture[self._taken:]
            self._taken = len(self._capture)
            return b"".join(new)

    @property
    def speech_heard(self) -> bool:
        return self._detector.speech_heard

    @property
    def silent_ms(self) -> int:
        return self._detector.silent_ms

    @property
    def speech_ms(self) -> int:
        return self._detector.speech_ms

    @property
    def live_blocks(self) -> int:
        """Blocks that arrived DURING the last capture. Zero after a long
        enough hold means the device delivered nothing (silence is still data)."""
        return self._live_blocks

    def silent_for(self) -> float:
        """Seconds since the last block (or open). 0.0 when closed, because a
        closed microphone is not a deaf one."""
        if self._stream is None:
            return 0.0
        return max(0.0, time.monotonic() - self._last_block)

    @property
    def dropped_blocks(self) -> int:
        return self._dropped
