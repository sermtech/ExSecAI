/**
 * Ambient mode -- the wave band.
 *
 * A front line over a phosphor stack of its recent past, plus a filled mirror
 * body. Ported from the approved mock.
 *
 * THE CANVAS IS CLEARED, NEVER ALPHA-FADED. The band canvas is transparent,
 * and alpha-fading a transparent canvas never reaches zero: each pass
 * multiplies what is there by (1 - a) and adds nothing, so the residue
 * converges on a permanent ghost of several percent instead of on nothing --
 * and `off`, the one state that must look dead, inherits it. The usual
 * "fill with a translucent background each frame" trick is therefore wrong
 * here, and it is wrong in a way that only shows up in the one state nobody
 * screenshots.
 */
import { att } from './signal';

export const WAVE_N = 128;
export const PHOS = 6;

export interface Trace {
  /** The current frame's shape, already scaled by amplitude. */
  front: Float32Array;
  /** Fill `front` from a signal, or from the thinking gesture. */
  build(waveAt: (p: number) => number, amp: number): void;
  /** Fill `front` with the travelling crest used when there is no reading. */
  buildSweep(amp: number, sweepP: number): void;
  /** Fill `front` with the travelling lobes used while the reply streams. */
  buildVoiced(amp: number, phase: number): void;
  /** Push `front` into the phosphor ring on its own jittered clock. */
  capture(dt: number): void;
  /** Oldest-first, so the newest ghost lands on top. */
  eachGhost(fn: (buf: Float32Array, fade: number, scale: number) => void): void;
  reset(): void;
}

export function makeTrace(): Trace {
  const phos: Float32Array[] = [];
  for (let i = 0; i < PHOS; i++) phos.push(new Float32Array(WAVE_N + 1));
  const front = new Float32Array(WAVE_N + 1);
  let phosN = 0;
  let phosHead = 0;
  let capLeft = 0;

  return {
    front,
    build(waveAt, amp) {
      for (let i = 0; i <= WAVE_N; i++) front[i] = waveAt(i / WAVE_N) * amp;
    },
    /**
     * `thinking` has no measurement at all, so amplitude can say nothing and a
     * trace would be a flat line. A single travelling gaussian crest says
     * "work is moving" without pretending anything was measured, and it is
     * deliberately A SHAPE NO SIGNAL PRODUCES, so it can never be mistaken for
     * a reading.
     */
    buildSweep(amp, sweepP) {
      for (let i = 0; i <= WAVE_N; i++) {
        const d = (i / WAVE_N - sweepP) / 0.085;
        front[i] = Math.exp(-d * d) * amp;
      }
    },
    /**
     * `answering` has no measurement either, and until 2026-08-20 it did not
     * admit that: it fell through to `build(waveAt, ...)` over a chain that
     * `micIsSubject` pumps with SILENCE, which draws a straight line that never
     * changes for the whole of every reply. The owner reported it as "no waves
     * moving when the agent is responding", and it is the same hole `thinking`
     * had before it was given a sweep.
     *
     * Several travelling lobes rather than one crest, so it is distinguishable
     * from `thinking` in a STILL frame and not only by hue -- and held to the
     * same honesty rule: windowed to the band, never negative, A SHAPE NO
     * MICROPHONE PRODUCES. The reply's own audio is not measured here (design
     * section 9), and this must not be mistaken for it.
     */
    buildVoiced(amp, phase) {
      for (let i = 0; i <= WAVE_N; i++) {
        const q = i / WAVE_N;
        // Squared so it leaves and reaches the edges flat instead of arriving
        // at an angle -- the band is clipped at both ends.
        const win = Math.sin(Math.PI * q);
        front[i] = Math.abs(Math.sin(q * 14 + phase)) * win * win * amp;
      }
    },
    capture(dt) {
      capLeft -= dt;
      if (capLeft > 0) return;
      // 45-70 ms, JITTERED. A fixed interval beats against the frame clock and
      // the stack breathes in and out at the difference frequency.
      capLeft = 45 + Math.random() * 25;
      phos[phosHead].set(front);
      phosHead = (phosHead + 1) % PHOS;
      if (phosN < PHOS) phosN++;
    },
    eachGhost(fn) {
      for (let k = phosN - 1; k >= 0; k--) {
        const i = (phosHead - 1 - k + PHOS * 2) % PHOS;
        const fade = Math.pow(1 - k / PHOS, 1.7);
        // amplitude drops 8.5% per step as well, so the stack reads as DEPTH
        // rather than as six copies of one line
        fn(phos[i], fade, 1 - 0.085 * (k + 1));
      }
    },
    reset() {
      phosN = 0;
      phosHead = 0;
      capLeft = 0;
      front.fill(0);
      for (const p of phos) p.fill(0);
    },
  };
}

/**
 * The line. `signed` false folds the shape to one side before mirroring, so a
 * positive-only history is drawn as an envelope and never as a wave.
 */
export function tracePath(
  ctx: CanvasRenderingContext2D,
  buf: Float32Array,
  w: number,
  mid: number,
  span: number,
  scale: number,
  signed: boolean,
): void {
  ctx.beginPath();
  for (let i = 0; i <= WAVE_N; i++) {
    const p = i / WAVE_N;
    const x = p * 4 - 2;
    const v = signed ? buf[i] : -Math.abs(buf[i]);
    const y = mid + v * scale * att(x, 4) * span;
    if (i === 0) ctx.moveTo(0, y);
    else ctx.lineTo(p * w, y);
  }
}

/**
 * The filled body. `open` is the half-height floor kept where the shape is
 * zero, so a silent band is a hairline rather than nothing at all.
 */
export function mirrorPath(
  ctx: CanvasRenderingContext2D,
  buf: Float32Array,
  w: number,
  mid: number,
  span: number,
  open: number,
): void {
  ctx.beginPath();
  for (let i = 0; i <= WAVE_N; i++) {
    const p = i / WAVE_N;
    const x = p * 4 - 2;
    const h = (Math.abs(buf[i]) + open) * att(x, 4) * span;
    if (i === 0) ctx.moveTo(0, mid - h);
    else ctx.lineTo(p * w, mid - h);
  }
  for (let i = WAVE_N; i >= 0; i--) {
    const p = i / WAVE_N;
    const x = p * 4 - 2;
    const h = (Math.abs(buf[i]) + open) * att(x, 4) * span;
    ctx.lineTo(p * w, mid + h);
  }
  ctx.closePath();
}

/**
 * A triangle wave, and not a sawtooth or a sine.
 *
 * A sawtooth spends a quarter of its cycle off the band, and a sine
 * decelerates at exactly the two ends where the edge envelope has already
 * made the crest invisible.
 */
export function sweepPosition(t: number, calm: boolean): number {
  const tri = (t / (calm ? 3400 : 2200)) % 2;
  return 0.14 + Math.abs(tri - 1) * 0.72;
}
