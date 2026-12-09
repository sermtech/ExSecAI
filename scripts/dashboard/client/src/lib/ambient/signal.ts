/**
 * Ambient mode -- the signal seam and the level chain.
 *
 * Design: docs/plans/2026-08-19-ambient-mode-design.md
 * Visual reference: docs/plans/2026-08-19-ambient-mocks/lattice.html
 *
 * THE ONE IDEA: the surface draws a MEASUREMENT. One microphone answers every
 * question the renderer is allowed to ask, and the states that have no
 * measurement (`thinking`, `error`) draw a declared gesture instead of a made-up
 * number. There is no analyser anywhere in this path and nothing here knows
 * which frequencies are present.
 *
 * The numbers here are butler's, measured rather than chosen
 * (E:/PROJECTS/butler/web/visualiser.js, docs/lattice-wave.md). Where this
 * departs from butler it says so at the departure.
 */

export const TAU = Math.PI * 2;

export function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

/**
 * Frame-rate independent smoothing, and EVERY smoothed value in ambient mode
 * goes through it.
 *
 * A fixed lerp factor is a coefficient per FRAME, so identical code settles
 * twice as fast on a 120 Hz tablet as on a 60 Hz laptop. `tau` is in
 * milliseconds and means the same thing on both.
 */
export function co(dt: number, tau: number): number {
  return 1 - Math.exp(-dt / tau);
}

/**
 * Super-Lorentzian edge pinch, k = 4. Nothing at the edges, everything in the
 * middle, so the band reads as one membrane rather than as a strip cut off at
 * both ends. The caller maps its 0..1 position to -2..+2.
 */
export function att(x: number, k: number): number {
  return Math.pow(k / (k + Math.pow(Math.abs(x), k)), k);
}

/**
 * The text falloff: SUPER-gaussian, exp(-u^4) and NOT exp(-u^2).
 *
 * butler measured the plain gaussian: tuned to dim the headline it was already
 * down to 0.57 at the edge of the band, so it dimmed the one place the field
 * is supposed to live. The fourth power is flat across the middle and then
 * falls off a cliff. Never a hard mask -- a mask edge is a second horizontal
 * line on a page that already has one, and the eye finds it instantly.
 *
 * `scale` must be a fraction of the BAND's height, never of the viewport's.
 */
export function textFall(y: number, mid: number, scale: number): number {
  const u = (y - mid) / scale;
  const u2 = u * u;
  return Math.exp(-u2 * u2);
}

/**
 * What the renderer is allowed to ask of a signal. `useVoiceSignal` (the
 * microphone) is the only implementation.
 */
export interface AmbientSignal {
  /** Advance by `dt` ms. `armed` false means "the microphone is not the
   *  subject right now", and feeds the chain silence rather than freezing it. */
  pump(dt: number, armed: boolean): void;
  /** 0..1, smoothed through the chain below. */
  level(): number;
  /** 0..1 onset emphasis, decaying over ~150 ms. */
  flash(): number;
  /** The band. `p` runs 0..1 across the width. */
  waveAt(p: number): number;
  /**
   * Does `waveAt` oscillate about zero?
   *
   * THIS IS LOAD-BEARING, not metadata. It is true only once real samples have
   * arrived from the worklet; until then `waveAt` traces the scrolling history
   * of the scalar level, and a false value tells the renderer to draw that as a
   * mirrored ENVELOPE. A line may trace any history; it may not claim the
   * history is a waveform.
   */
  readonly signed: boolean;
}

export interface LevelChain {
  push(x: number, dt: number): number;
  level(): number;
  transient(): number;
}

export interface ChainOptions {
  attack?: number;
  release?: number;
  curve?: number;
  gate?: number;
  floorFall?: number;
  floorRise?: number;
  refUp?: number;
  refDown?: number;
  refMin?: number;
}

/**
 * The level chain. Four parts, and dropping any one of them puts the shape
 * straight back to reading as liquid rather than as speech.
 *
 *   1. an ASYMMETRIC follower, about 4 ms up and 90 ms down
 *   2. the floor tracked and SUBTRACTED -- that subtraction IS the gate, and
 *      it is what stops makeup gain lifting the room's hiss to half height
 *   3. a slow loud reference, FROZEN while nothing is being said, so one set
 *      of numbers works at arm's length and across a room
 *   4. height as AMPLITUDE under a power curve, never in decibels: a dB axis
 *      is right for a meter and wrong for a shape, because it squashes a
 *      ten-to-one range into a third of the canvas
 */
export function makeChain(opt: ChainOptions = {}): LevelChain {
  const atk = opt.attack ?? 4;
  const rel = opt.release ?? 90;
  const curve = opt.curve ?? 0.72;
  const gateMul = opt.gate ?? 2.2;
  const floorFall = opt.floorFall ?? 220;
  const floorRise = opt.floorRise ?? 18000;
  const refUp = opt.refUp ?? 2600;
  const refDown = opt.refDown ?? 20000;
  const refMin = opt.refMin ?? 0.06;

  let env = 0;
  let floorEst = 0.004;
  let refEst = 0.1;
  let out = 0;
  let prev = 0;
  let tr = 0;

  return {
    push(x: number, dt: number): number {
      if (dt <= 0) return out;
      env += (x - env) * co(dt, x > env ? atk : rel);
      floorEst += (x - floorEst) * co(dt, x < floorEst ? floorFall : floorRise);
      floorEst = Math.max(floorEst, 5e-5);
      const lin = Math.max(0, env - floorEst * gateMul);
      // FROZEN in silence. Left running it chases the hiss down through a
      // pause and the shape then pumps between words.
      if (lin > floorEst * 4) {
        refEst += (lin - refEst) * co(dt, lin > refEst ? refUp : refDown);
      }
      refEst = clamp(refEst, refMin, 1);
      const xr = lin / refEst;
      out = xr <= 1 ? Math.pow(xr, curve) : 1;
      // The RISE is what a person actually sees, so it is carried separately
      // rather than smoothed away. Normalised per 60 Hz frame.
      tr = Math.max(0, (out - prev) / (dt / 16.7));
      prev = out;
      return out;
    },
    level() {
      return out;
    },
    transient() {
      return tr;
    },
  };
}


/**
 * WHERE across the width the field puts a point, and how far out along the
 * envelope it sits. `p` runs 0..1 across the width; `level` is the measured
 * one, so a silent room spreads its dust evenly and a loud one gathers.
 *
 * THIS IS A CHOICE, NOT A MEASUREMENT, and saying so is the point. There used
 * to be a sixteen-band spectrum here -- edges in hertz, a 2.6 multiplicative
 * display tilt, a smoothed envelope per band, two interpolators -- and nothing
 * ever measured a spectrum to put in it: `grep -rn createAnalyser` over this
 * path returns nothing, and both adapters filled those bands with an invented
 * shape. The apparatus made a placement rule look like an instrument, which is
 * worse than having no instrument. A centred hump reads well and claims
 * nothing.
 */
export function spread(p: number, level: number): number {
  const x = clamp(p, 0, 1) * 2 - 1;
  return level * Math.exp(-x * x * 1.6);
}

/**
 * A scrolling history, sampled on a real clock rather than per frame, so the
 * band means the same number of seconds on every machine.
 */
export function makeHistory(points: number, spanMs: number) {
  const buf = new Float32Array(points);
  const step = spanMs / points;
  let acc = 0;
  return {
    push(value: number, dt: number) {
      acc += dt;
      let guard = points;
      while (acc >= step && guard-- > 0) {
        acc -= step;
        buf.copyWithin(0, 1);
        buf[points - 1] = value;
      }
      // A tab that was hidden for a minute must not spin here; the guard above
      // bounds the catch-up at one full sweep and this drops the remainder.
      if (acc >= step) acc = 0;
    },
    at(p: number): number {
      const x = clamp(p, 0, 1) * (points - 1);
      const i = x | 0;
      const j = i + 1 < points ? i + 1 : points - 1;
      return buf[i] + (buf[j] - buf[i]) * (x - i);
    },
  };
}
