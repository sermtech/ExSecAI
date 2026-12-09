/**
 * Ambient mode -- the microphone as a signal.
 *
 * Reads `lib/ambient/voice-bus.ts` rather than owning a `useVoiceSession`: a
 * connection has exactly ONE server-side STT stream, arbitrated first-wins, so
 * a visualiser that opened a session could take the capture away from the
 * user's actual dictation.
 *
 * The bus is read INSIDE `pump()` rather than through `useSyncExternalStore`,
 * deliberately. The level changes about fifteen times a second and the whole
 * point of this object is to be sampled from an animation frame; routing that
 * through React state would re-render the overlay on every tick to produce a
 * number the renderer is about to read directly anyway.
 */
import { useEffect, useMemo } from 'react';
import type { AmbientSignal } from '../../lib/ambient/signal';
import { makeVoiceSignal } from '../../lib/ambient/signals';
import {
  getVoiceSnapshot,
  readWaveform,
  requestWaveform,
} from '../../lib/ambient/voice-bus';

export function useVoiceSignal(): AmbientSignal {
  // Frames cost a postMessage out of the audio thread every ~32 ms, so the
  // microphone only produces them while a reader has asked. Ref-counted and
  // released on unmount: with the surface closed the voice path does exactly
  // what it did before ambient mode existed.
  useEffect(() => requestWaveform(), []);

  return useMemo(
    () => makeVoiceSignal(() => getVoiceSnapshot().level, readWaveform),
    [],
  );
}
