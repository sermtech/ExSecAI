/**
 * Ambient mode -- how the machine's OWN VOICE joins the bus.
 *
 * WHY THIS IS NOT `useAmbientPublisher`. That hook is for a microphone, and it
 * takes the level as a NUMBER that React already re-renders on: `useAudioSession`
 * pushes it out of the worklet about twelve times a second and every consumer
 * re-renders with it. The output tap is the other shape -- an `AnalyserNode` is
 * PULLED, there is no push to hang an effect on, and turning one into React
 * state at frame rate would re-render whatever mounts this sixty times a second
 * to produce a number the renderer reads directly anyway. So the level is
 * published from an animation frame and never enters React at all. Same bus,
 * same keyed slot, same retract-on-unmount; only the level's provenance differs.
 *
 * The loop runs ONLY while audio is actually playing, which is already the most
 * expensive thing happening on the page at that moment.
 *
 * NOTHING HERE OPENS OR OWNS AUDIO. It reads a tap that `useTtsPlayback` created
 * beside a gain node it was creating regardless.
 */
import { useEffect, useId } from 'react';
import {
  publishVoice,
  registerWaveSource,
  retractVoice,
  type WaveformFrame,
} from '../../lib/ambient/voice-bus';

export interface AmbientOutputSource {
  /** True while the reply is audible -- either backend. */
  isPlaying: boolean;
  /** Newest frame off the tap. `seq` 0 means there is no tap to read. */
  readOutputFrame: () => WaveformFrame;
  /** RMS of the tap, 0..1. Zero when there is no tap. */
  readOutputLevel: () => number;
}

export function useOutputPublisher(source: AmbientOutputSource): void {
  const { isPlaying, readOutputFrame, readOutputLevel } = source;
  // Keyed per publisher: `useSpeechOutput` is mounted once per chat surface
  // (the chat panel and the workspace lane can both be alive), and a shared slot
  // would let a silent one blank the one that is talking.
  const id = useId();

  useEffect(
    () => registerWaveSource(id, {
      read: readOutputFrame,
      // Nothing to gate. The analyser is passive -- it costs a read when asked
      // and nothing when not, unlike the microphone worklet, whose frames are a
      // postMessage off the audio thread every ~32 ms and must be asked for.
      setCapture: () => {},
    }),
    [id, readOutputFrame],
  );

  useEffect(() => {
    if (!isPlaying) {
      // Publish the silence explicitly. Leaving the last loud value in the slot
      // would keep this publisher outranking an armed microphone forever.
      publishVoice(id, { level: 0, state: 'idle' });
      return;
    }
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      publishVoice(id, { level: readOutputLevel(), state: 'speaking' });
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      publishVoice(id, { level: 0, state: 'idle' });
    };
  }, [id, isPlaying, readOutputLevel]);

  // Or the last value of a dead surface wins forever.
  useEffect(() => () => retractVoice(id), [id]);
}
