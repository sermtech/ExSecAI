/**
 * Ambient mode -- the seven states and their canvas palettes.
 *
 * A CANVAS CANNOT READ A CSS CUSTOM PROPERTY. So the `[data-ambient-state]`
 * rows in `index.css` and the tables below are ONE DECISION WRITTEN TWICE and
 * must change in one commit. `palette.drift.test.ts` fails if they diverge.
 *
 * THE COLOUR BUDGET SPLITS IN TWO, and that split is the whole argument of the
 * chosen mock: `link` is a three-stop set carrying the HUE, sampled by a
 * link's midpoint across the width; `node` is a single near-white (or, on a
 * pale ground, near-black) carrying the BRIGHTNESS. You are told apart by the
 * colour of the structure BETWEEN the points rather than by the points.
 */

/**
 * SEVEN, and there is no `off` and no `working`. The overlay is mounted only
 * while it is open, so nothing could ever ask for `off`; `working` was a task
 * census, and this surface is the face of the microphone rather than of the
 * supervisor. `speaking` was added 2026-08-20: the machine talking out loud is
 * the one thing this surface could not say, and it used to read "Standing by"
 * while the room could hear it.
 */
export const AMBIENT_STATES = [
  'idle',
  'armed',
  'listening',
  'thinking',
  'answering',
  'speaking',
  'error',
] as const;

export type AmbientState = (typeof AMBIENT_STATES)[number];

export interface StatePalette {
  /** Three stops across the width. Carries the hue. */
  link: [string, string, string];
  /** One near-white / near-black. Carries the brightness. */
  node: string;
}

export type AmbientPalette = Record<AmbientState, StatePalette>;

/**
 * The temperature arc, over ExSecAI's own tokens. Cold while it hears you, a
 * DIM AMBER pivot while it thinks, vibrant green while it answers. Red is kept
 * far from all three.
 *
 * DELIBERATE DEPARTURE FROM BUTLER: the warm end is green, not gold. butler's
 * own `web/AGENTS.md` records, with measurements, that gold does not survive a
 * light theme -- its light `thinking` (130,75,0) and light `speaking`
 * (160,96,0) are one lightness step apart at the same hue and read as one
 * state. Green separates the pivot from the answer by HUE as well as
 * lightness. That is the escape hatch butler documented and did not take.
 */
export const AMBIENT_DARK: AmbientPalette = {
  idle: {
    link: ['rgba(58,84,128,1)', 'rgba(90,116,160,1)', 'rgba(70,98,148,1)'],
    node: 'rgba(196,212,238,1)',
  },
  /**
   * ARMED: the microphone is open and waiting for the wake word. Cool like
   * `listening` but dimmer -- it is the same half of the turn, at rest. It must
   * not be subtle against `idle`, because an armed microphone in a silent room
   * looking like an unarmed one is the single difference here that may never
   * be missed.
   */
  armed: {
    link: ['rgba(34,164,200,1)', 'rgba(52,110,190,1)', 'rgba(62,96,190,1)'],
    node: 'rgba(220,238,252,1)',
  },
  listening: {
    link: ['rgba(34,211,238,1)', 'rgba(59,130,246,1)', 'rgba(70,106,232,1)'],
    node: 'rgba(236,248,255,1)',
  },
  thinking: {
    link: ['rgba(245,158,11,1)', 'rgba(202,132,22,1)', 'rgba(180,120,40,1)'],
    node: 'rgba(255,242,214,1)',
  },
  answering: {
    link: ['rgba(74,222,128,1)', 'rgba(34,197,94,1)', 'rgba(134,239,172,1)'],
    node: 'rgba(232,255,240,1)',
  },
  /**
   * SPEAKING: the machine's own voice, out loud in the room. VIOLET, and
   * deliberately off the temperature arc rather than a warmer green.
   *
   * The arc runs hear -> think -> answer, and all three are about the TURN.
   * This one is not: it is the only state whose subject is a sound the room can
   * hear, and it is the only state on this surface drawing a REAL measurement of
   * something other than the microphone. Putting it a lightness step from
   * `answering` at the same hue is precisely the mistake this file already
   * records butler making with gold -- two states that "read as one".
   */
  speaking: {
    link: ['rgba(167,139,250,1)', 'rgba(139,92,246,1)', 'rgba(196,181,253,1)'],
    node: 'rgba(243,240,255,1)',
  },
  error: {
    link: ['rgba(240,96,72,1)', 'rgba(239,68,68,1)', 'rgba(198,44,62,1)'],
    node: 'rgba(255,232,224,1)',
  },
};

/**
 * Light theme. Yellow-and-green on a pale ground is the trap in any
 * temperature ramp: the lightness that makes a hue vibrant on black is nearly
 * invisible on white, so the warm end drops to about half lightness rather
 * than being a tint of the dark value.
 *
 * The nodes go near-BLACK here, because brightness on a pale ground is ink
 * density. `isLightPalette` below depends on exactly that.
 */
export const AMBIENT_LIGHT: AmbientPalette = {
  idle: {
    link: ['rgba(120,146,184,1)', 'rgba(86,112,156,1)', 'rgba(128,152,188,1)'],
    node: 'rgba(46,62,92,1)',
  },
  armed: {
    link: ['rgba(20,100,145,1)', 'rgba(30,74,160,1)', 'rgba(40,60,150,1)'],
    node: 'rgba(28,42,64,1)',
  },
  listening: {
    link: ['rgba(14,120,170,1)', 'rgba(28,84,190,1)', 'rgba(44,62,180,1)'],
    node: 'rgba(18,32,52,1)',
  },
  thinking: {
    link: ['rgba(176,116,8,1)', 'rgba(150,96,20,1)', 'rgba(160,104,14,1)'],
    node: 'rgba(52,38,10,1)',
  },
  answering: {
    link: ['rgba(21,128,61,1)', 'rgba(22,101,52,1)', 'rgba(34,140,70,1)'],
    node: 'rgba(12,44,24,1)',
  },
  speaking: {
    link: ['rgba(109,40,217,1)', 'rgba(91,33,182,1)', 'rgba(124,58,237,1)'],
    node: 'rgba(35,14,72,1)',
  },
  error: {
    link: ['rgba(170,40,30,1)', 'rgba(186,58,34,1)', 'rgba(150,32,44,1)'],
    node: 'rgba(58,14,10,1)',
  },
};

/**
 * The CSS accent per state, mirrored into `index.css` as the
 * `[data-ambient-state]` rows. Kept here so the drift test has both halves in
 * one place to compare.
 */
export const AMBIENT_ACCENT_DARK: Record<AmbientState, string> = {
  idle: '#5a74a0',
  armed: '#3f8fc4',
  listening: '#22d3ee',
  thinking: '#f59e0b',
  answering: '#22c55e',
  speaking: '#a78bfa',
  error: '#ef4444',
};

/** Only the states whose dark accent would die on a pale ground. */
export const AMBIENT_ACCENT_LIGHT: Partial<Record<AmbientState, string>> = {
  armed: '#1f6f9c',
  listening: '#0e78aa',
  thinking: '#b07408',
  answering: '#15803d',
  speaking: '#6d28d9',
};

/**
 * Which theme is running is answered from the PALETTE, not from the document.
 *
 * The nodes are near-white on a dark ground and near-black on a pale one,
 * because brightness on a pale ground is ink density -- so the answer is in
 * the palette itself. A canvas that read `data-theme` off `<html>` would be
 * guessing at a page it is not supposed to know about, and would be wrong the
 * moment a caller assigned a palette without touching the attribute.
 *
 * Rec.601 luma, threshold 128.
 */
export function isLightPalette(nodeColor: string): boolean {
  const m = /(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(nodeColor);
  if (!m) return false;
  return +m[1] * 0.299 + +m[2] * 0.587 + +m[3] * 0.114 < 128;
}

/**
 * Alpha-quantised colour memo. Quantised to 1/60ths and keyed on the SOURCE
 * STRING, so a palette swap produces new entries by construction rather than
 * by anyone remembering to invalidate one.
 *
 * Returns null below 1/60 so a caller can skip the draw entirely. THAT NULL IS
 * A TRAP for gradient stops: `addColorStop` rejects it by throwing, which on
 * the mock killed the whole frame immediately after the canvas had been
 * cleared and produced a correctly-sized, completely blank canvas with no
 * console error. Use `fade0` for a transparent stop.
 */
export function makeTint(): (c: string, a: number) => string | null {
  let cache: Record<string, string> = Object.create(null);
  let n = 0;
  return function tint(c: string, a: number): string | null {
    const q = Math.round(Math.max(0, Math.min(1, a)) * 60);
    if (q <= 0) return null;
    const key = c + q;
    let v = cache[key];
    if (!v) {
      if (++n > 400) {
        cache = Object.create(null);
        n = 1;
      }
      v = cache[key] = withAlpha(c, q / 60);
    }
    return v;
  };
}

function withAlpha(c: string, a: number): string {
  const m = /rgba?\(([^)]+)\)/.exec(c);
  if (!m) return c;
  const p = m[1].split(',');
  if (p.length < 3) return c;
  return `rgba(${+p[0]},${+p[1]},${+p[2]},${a.toFixed(3)})`;
}

/**
 * The fully transparent end of a gradient, KEEPING the same rgb.
 *
 * Browsers interpolate gradients in non-premultiplied sRGB, so a transparent
 * BLACK stop drags the middle of the wash toward grey. Carrying the rgb is not
 * pedantry.
 */
export function fade0(c: string): string {
  return withAlpha(c, 0);
}
