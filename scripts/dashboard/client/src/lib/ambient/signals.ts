/**
 * Ambient mode -- the microphone as a signal, as a plain factory.
 *
 * It lives here rather than inside the hook for two reasons. The obvious one is
 * that a factory with no React import can be driven directly from a test:
 * `pump()` a thousand frames and assert on the level, with no renderer and no
 * jsdom. The other is that `react-hooks/immutability` correctly refuses a hook
 * that reassigns its own closure variables after render -- and a signal is
 * nothing BUT mutable state advanced by a clock.
 *
 * It takes READERS rather than values, so the caller owns how the data arrives
 * and the signal only ever samples the latest.
 *
 * THERE USED TO BE A SECOND ADAPTER, over the orchestrator's task census. It
 * was deleted on 2026-08-19: of the eight states it fed, `thinking` drew a
 * timer gesture and ignored it, `error` used fixed amplitudes, `idle` was zero
 * by definition, `off` was unreachable, and `answering` read it and was simply
 * wrong -- it measured background TASKS while claiming to be the reply. Ambient
 * mode is the face of the hands-free agent, and a microphone is the only thing
 * on this surface that is actually measured.
 */
import type { AmbientSignal } from './signal';
import { clamp, co, makeChain, makeHistory } from './signal';
import type { WaveformFrame } from './voice-bus';

const HIST_POINTS = 128;

/** 4 seconds across the band: long enough to read a phrase, short enough that
 *  the shape still tracks the syllable being spoken. */
export const VOICE_HIST_SPAN_MS = 4000;

/**
 * How much of the frame is searched for a trigger, leaving the rest to draw.
 * A quarter is enough to find a rising crossing at any speaking pitch, and it
 * leaves three quarters -- about 24 ms at 16 kHz, three or four pitch periods
 * -- on screen. Butler used 32 ms out of a 1024-sample ring for the same
 * reason: fewer than about two periods reads as noise rather than as a wave.
 */
const TRIG_SEARCH = 0.25;

export function makeVoiceSignal(
  readLevel: () => number,
  readWave?: () => WaveformFrame | null,
): AmbientSignal {
  const chain = makeChain({});
  const hist = makeHistory(HIST_POINTS, VOICE_HIST_SPAN_MS);
  let out = 0;
  let flash = 0;

  // --- the oscilloscope ---------------------------------------------------
  let haveWave = false;
  let lastSeq = -1;
  let frame: Float32Array | null = null;
  let trig = 0;
  let span = 0;
  // Two independent trackers on the PEAK, not the rms. Raw samples off a
  // far-field microphone are hundredths of full scale, so a trace drawn at
  // their literal height is a flat line whatever the room does.
  let floorPk = 0.004;
  let refPk = 0.1;

  function forgetWave() {
    haveWave = false;
    frame = null;
    lastSeq = -1;
  }

  return {
    /**
     * TRUE once real samples have arrived, and false until then.
     *
     * It is a getter rather than a constant because it is a CLAIM about what
     * is being drawn, and the answer changes: with the overlay closed nothing
     * asks the worklet for frames, so the band is an envelope of the level and
     * must say so. Reporting `true` before a frame exists would draw an
     * invented waveform through a scalar.
     */
    get signed() {
      return haveWave;
    },
    pump(dt: number, armed: boolean) {
      const raw = armed ? readLevel() : 0;
      out = chain.push(raw, dt);

      if (!armed || !readWave) {
        forgetWave();
      } else {
        // Null means no microphone is offering frames -- it unmounted mid-turn,
        // or nothing is reading. The claim has to fall back with it, or a dead
        // surface leaves its last frame on screen as a live-looking trace.
        const f = readWave();
        if (!f) {
          forgetWave();
        } else if (f.seq !== lastSeq && f.seq > 0) {
          lastSeq = f.seq;
          // Held by REFERENCE, not copied. The publisher rewrites this buffer
          // in place, but never during the animation frame that is reading it,
          // and a rewrite always arrives with a new sequence number.
          frame = f.data;
          haveWave = true;

          const n = f.data.length;
          const searchTo = Math.floor(n * TRIG_SEARCH);
          span = n - searchTo - 1;

          let pk = 0;
          for (let i = 0; i < n; i++) {
            const m = f.data[i] < 0 ? -f.data[i] : f.data[i];
            if (m > pk) pk = m;
          }
          // Fast down and very slow up on the floor; fast up and slow down on
          // the reference. The pair is what lets one set of numbers work at
          // arm's length and across a room.
          floorPk += (pk - floorPk) * co(dt, pk < floorPk ? 300 : 22000);
          refPk += (pk - refPk) * co(dt, pk > refPk ? 120 : 2600);
          refPk = Math.max(0.03, Math.min(1, refPk));

          // Trigger on the first RISING zero crossing. Every animation frame
          // lands at an arbitrary phase, so an untriggered trace slides about
          // however clean the audio is.
          trig = 0;
          for (let i = 1; i < searchTo; i++) {
            if (f.data[i - 1] < 0 && f.data[i] >= 0) {
              trig = i;
              break;
            }
          }
        }
      }
      flash = Math.max(
        flash * Math.exp(-dt / 150),
        Math.min(1, chain.transient() * 1.4),
      );
      hist.push(out, dt);
    },
    level: () => out,
    flash: () => flash,
    waveAt(p: number) {
      // No samples yet: fall back to the envelope of the level, which is
      // exactly what `signed` above is reporting.
      if (!haveWave || !frame) return hist.at(p);
      const x = trig + clamp(p, 0, 1) * span;
      const i = x | 0;
      const j = i + 1 < frame.length ? i + 1 : frame.length - 1;
      const v = frame[i] + (frame[j] - frame[i]) * (x - i);
      const a = v < 0 ? -v : v;
      const g = a - floorPk * 1.6;
      if (g <= 0) return 0;
      // The SIGN is preserved. This is a wave, not an envelope, and it has to
      // cross zero where the sound did. Amplitude under the same 0.72 curve,
      // limited rather than clipped.
      return (v < 0 ? -1 : 1) * Math.pow(Math.min(1, g / refPk), 0.72);
    },
  };
}
