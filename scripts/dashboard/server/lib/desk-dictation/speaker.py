"""The desk chat reply speaker: PCM16 mono pieces played in order, stoppable.

The server synthesises an agent's reply (the shared kokoro service, the voice,
speed and volume of voice.json `output`) and sends it here one sentence at a
time; this plays them back to back on the PC's default output device
(docs/plans/2026-10-21-desk-chat-hotkey.md).

One thread owns the output stream. It stays open while pieces keep arriving,
so consecutive sentences do not pay a device open each (a click and a gap), and
closes after IDLE_CLOSE_S of nothing. `stop()` bumps a generation number: the
thread drops every queued piece of an older generation and abandons the one it
is writing within one CHUNK_MS chunk. Nothing here prints; problems go through
the `log` callback (stdout is the protocol channel).
"""
from __future__ import annotations

import queue
import threading

CHUNK_MS = 50
IDLE_CLOSE_S = 0.5


class Player:
    def __init__(self, log):
        self._log = log
        self._queue: queue.Queue = queue.Queue()
        self._gen = 0
        self._busy = False
        threading.Thread(target=self._run, daemon=True, name="desk-speaker").start()

    def play(self, pcm: bytes, rate: int) -> None:
        self._queue.put((self._gen, pcm, rate))

    def stop(self) -> None:
        self._gen += 1

    def busy(self) -> bool:
        """Playing, or holding a piece of the current generation."""
        return self._busy or any(g == self._gen for g, _p, _r in list(self._queue.queue))

    def _next(self, timeout):
        """The next piece of the CURRENT generation, or None after `timeout`."""
        while True:
            try:
                gen, pcm, rate = self._queue.get(timeout=timeout)
            except queue.Empty:
                return None
            if gen == self._gen:
                return gen, pcm, rate

    def _run(self) -> None:
        import sounddevice as sd
        while True:
            first = self._next(None)
            gen, pcm, rate = first
            self._busy = True
            try:
                with sd.RawOutputStream(samplerate=rate, channels=1, dtype="int16") as out:
                    piece = first
                    while piece is not None:
                        gen, pcm, piece_rate = piece
                        if piece_rate != rate:
                            # A different rate needs a different stream: put
                            # it back for the outer loop and close this one.
                            self._queue.put(piece)
                            break
                        step = rate * 2 * CHUNK_MS // 1000
                        for at in range(0, len(pcm), step):
                            if gen != self._gen:
                                out.abort()
                                break
                            out.write(pcm[at:at + step])
                        if gen != self._gen:
                            break
                        piece = self._next(IDLE_CLOSE_S)
            except Exception as e:                        # noqa: BLE001
                self._log(f"the reply could not be played: {e!r}")
            finally:
                self._busy = False
