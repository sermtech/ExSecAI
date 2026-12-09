/**
 * Ambient mode -- how a microphone makes itself visible to the surface.
 *
 * ONE DEFINITION SITE, and that is the whole point of the file. There are two
 * `useVoiceSession`s in this app -- the composer's (`VoiceInput`) and the
 * hands-free agent's (`useWakeAgent`, mounted in `Layout`) -- and each of them
 * used to wire itself to the bus by hand. The wake agent wired the LEVEL and
 * not the WAVEFORM, so with the wake word armed the microphone was open, the
 * room was being heard, and the band drew a mirrored envelope for the whole
 * session: the exact mode the surface exists for was the one it could not draw.
 * A second copy of a rule is how the two copies start disagreeing.
 *
 * It only ever READS a session somebody else owns. Nothing here opens a
 * microphone: a connection has exactly one server-side STT stream, arbitrated
 * first-wins, so a visualiser that opened a session could take the capture away
 * from the user's actual dictation.
 */
import { useEffect, useId } from 'react';
import {
  publishVoice,
  registerWaveSource,
  retractVoice,
  type VoiceBusState,
  type WaveformFrame,
} from '../../lib/ambient/voice-bus';

export interface AmbientPublisherSession {
  /** 0..1 smoothed RMS, straight off the worklet. */
  audioLevel: number;
  voiceState: VoiceBusState;
  getWaveform: () => WaveformFrame;
  setWaveCapture: (on: boolean) => void;
  /** 'stalled' while the microphone delivers nothing and is being rebuilt. */
  micState?: 'ok' | 'stalled';
}

export function useAmbientPublisher(session: AmbientPublisherSession): void {
  const { audioLevel, voiceState, getWaveform, setWaveCapture, micState } = session;
  // Keyed per publisher, because several can be mounted at once (the composer,
  // the terminal, the workspace lane, the lesson dock, the wake agent) and a
  // single shared slot would let an idle one blank the one that is recording.
  const id = useId();
  const micStalled = micState === 'stalled';

  useEffect(() => {
    publishVoice(id, { level: audioLevel, state: voiceState, micStalled });
  }, [id, audioLevel, voiceState, micStalled]);

  // Re-registered on every voice-state change, deliberately: the worklet's
  // frames are off by default and do not survive a session, and in wake mode a
  // pause DESTROYS the microphone, so the next turn builds a fresh worklet that
  // has never been asked. Registering is the ask.
  useEffect(
    () => registerWaveSource(id, { read: getWaveform, setCapture: setWaveCapture }),
    [id, voiceState, getWaveform, setWaveCapture],
  );

  // Or the last value of a dead surface wins forever.
  useEffect(() => () => retractVoice(id), [id]);
}
