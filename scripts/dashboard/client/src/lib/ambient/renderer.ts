/**
 * Ambient mode -- the renderer.
 *
 * Framework-free on purpose: it owns two canvases, a particle pool, a trace
 * and a colour memo, and it is driven by one `frame()` call. Nothing in here
 * imports React, so the whole draw path can be exercised from a plain harness.
 */
import type { AmbientSignal } from './signal';
import { TAU, clamp, co, spread } from './signal';
import type { AmbientPalette, AmbientState } from './palette';
import { fade0, isLightPalette, makeTint } from './palette';
import { stateLevel } from './state';
import {
  type Particle,
  linkDistance,
  LINK_MIN,
  makeLinker,
  rebuildPool,
  scatter,
  updateField,
  wantCount,
} from './lattice';
import { makeTrace, mirrorPath, sweepPosition, tracePath, WAVE_N } from './trace';

/**
 * The three media queries are held as LIVE MediaQueryList objects and read
 * every frame.
 *
 * A boolean captured at construction is the defect: the reader can turn
 * reduced motion on from system settings with this surface already open, and a
 * surface that only honours it on reload has not honoured it. This also cannot
 * be delegated to CSS -- `index.css` has a reduced-motion block, and a canvas
 * bypasses all of it.
 */
function mq(query: string): () => boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return () => false;
  const list = window.matchMedia(query);
  return () => list.matches;
}

/** Device pixel ratio capped at 2: past that a phone renders four times the
 *  pixels for a difference nobody can see at arm's length. */
export function fitCanvas(c: HTMLCanvasElement) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const r = c.getBoundingClientRect();
  const w = Math.max(1, Math.round(r.width * dpr));
  const h = Math.max(1, Math.round(r.height * dpr));
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return { dpr, w: r.width, h: r.height, top: r.top, left: r.left };
}

export interface FrameParams {
  dt: number;
  now: number;
  state: AmbientState;
  palette: AmbientPalette;
  signal: AmbientSignal;
}

export interface AmbientRenderer {
  frame(p: FrameParams): void;
  /** The two counters the surface actually PRINTS, so the volume-lever claim
   *  is measured rather than asserted. Nothing else is kept: a figure computed
   *  every frame and shown to nobody is a cost with no reader. */
  readonly stats: { links: number; dist: number };
  destroy(): void;
}

export function createAmbientRenderer(
  fieldCanvas: HTMLCanvasElement,
  waveCanvas: HTMLCanvasElement,
): AmbientRenderer {
  const fctx = fieldCanvas.getContext('2d');
  const wctx = waveCanvas.getContext('2d');
  const tint = makeTint();
  const trace = makeTrace();
  const linker = makeLinker(160);
  const lut = new Float32Array(129);

  const calm = mq('(prefers-reduced-motion: reduce)');
  const flat = mq('(prefers-reduced-transparency: reduce)');
  const bold = mq('(prefers-contrast: more)');

  let pts: Particle[] = [];
  let linkD = LINK_MIN;
  let errKick = 0;
  let lastState: AmbientState | null = null;
  const stats = { links: 0, dist: 0 };

  /**
   * The band's stroke is a HORIZONTAL GRADIENT that reaches ZERO ALPHA at both
   * ends, and both halves of that matter.
   *
   * The alpha is what stops the band reading as a rule drawn across the page.
   * At rest the trace is a dead-flat line -- butler's is too, measured -- and a
   * flat line at uniform opacity terminating at the viewport edge is a
   * divider, not a wave. Fading over the first and last 16% is what makes it
   * sit IN the page. This is a separate envelope from `att()`, which scales
   * vertical displacement only and therefore does nothing at all when the
   * signal is silent.
   *
   * The three colour stops are the same ones the links sample by midpoint, so
   * the band and the field agree about which hue belongs where across the
   * width. Cached on the colour strings and the width, like every other cache
   * here, so a palette swap makes new entries by construction.
   */
  let gradKey = '';
  let grad: CanvasGradient | null = null;
  function gradFor(
    ctx: CanvasRenderingContext2D,
    w: number,
    stops: readonly [string, string, string],
    alpha: number,
  ): CanvasGradient | string {
    const q = Math.round(clamp(alpha, 0, 1) * 60);
    if (q <= 0) return 'transparent';
    const key = `${Math.round(w)}|${stops.join()}|${q}`;
    if (key !== gradKey || !grad) {
      const g = ctx.createLinearGradient(0, 0, w, 0);
      const a = q / 60;
      g.addColorStop(0, fade0(stops[0]));
      g.addColorStop(0.16, tint(stops[0], a) ?? fade0(stops[0]));
      g.addColorStop(0.5, tint(stops[1], a) ?? fade0(stops[1]));
      g.addColorStop(0.84, tint(stops[2], a) ?? fade0(stops[2]));
      g.addColorStop(1, fade0(stops[2]));
      grad = g;
      gradKey = key;
    }
    return grad;
  }

  function buildLut(live: number) {
    for (let i = 0; i <= 128; i++) lut[i] = spread(i / 128, live);
  }

  /**
   * Best-of-three weighted pick, never rejection sampling: in silence every
   * candidate is equally bad and a reject-until-accepted loop would spin.
   */
  function pick(): number {
    let best = Math.random();
    let bv = lut[(best * 128) | 0];
    for (let k = 0; k < 2; k++) {
      const c = Math.random();
      const v = lut[(c * 128) | 0];
      if (v > bv) {
        bv = v;
        best = c;
      }
    }
    return best;
  }

  function drawWave(p: FrameParams, bandMid: number, bandSpan: number, w: number) {
    if (!wctx) return;
    const { state, palette, signal } = p;
    const stops = palette[state].link;
    const live = signal.level();
    const flash = signal.flash();
    const breath = 0.5 + 0.5 * Math.sin(p.now / 2600);

    // A STATE THAT IS FED SILENCE MUST NOT COMPUTE ITS AMPLITUDE FROM `live`.
    // `thinking` already knew that; `answering` did not, and fell through to
    // the measured branch with `live` pinned at 0 by `micIsSubject` -- a
    // straight line at 0.16 for the whole of every reply (owner report,
    // 2026-08-20). Both declared states now sit above the branch that reads a
    // measurement, so the next state added cannot repeat it by omission.
    // `speaking` MEASURES the reply on the kokoro backend and has nothing to
    // measure on the browser one (`speechSynthesis` exposes no audio node), so
    // it takes the declared gesture whenever no real frames have arrived.
    // `signed` is exactly that question, already answered.
    const voiced = state === 'answering' || (state === 'speaking' && !signal.signed);

    const amp =
      state === 'thinking'
        ? 0.46 + breath * 0.06
        : voiced
          ? 0.5 + breath * 0.14
          : state === 'error'
            ? 0.1
            : 0.16 + live * 0.92;

    if (state === 'thinking') trace.buildSweep(amp, sweepPosition(p.now, calm()));
    // Same slowdown ratio reduced motion already applies to the sweep.
    else if (voiced) trace.buildVoiced(amp, p.now / (calm() ? 290 : 190));
    else trace.build((q) => signal.waveAt(q), amp);
    trace.capture(p.dt);

    const add = !isLightPalette(palette[state].node) && !flat();
    const amul = (add ? 1 : 1.5) * (bold() ? 1.25 : 1);
    wctx.globalCompositeOperation = add ? 'lighter' : 'source-over';
    wctx.lineJoin = 'round';
    wctx.lineCap = 'round';

    const signed = signal.signed;

    trace.eachGhost((buf, fade, scale) => {
      tracePath(wctx, buf, w, bandMid, bandSpan, scale, signed);
      wctx.strokeStyle = gradFor(wctx, w, stops, (0.05 + fade * 0.3) * amul);
      wctx.lineWidth = 0.7 + fade * 0.8;
      wctx.stroke();
    });

    mirrorPath(wctx, trace.front, w, bandMid, bandSpan, signed ? 0.012 : 0.006);
    wctx.fillStyle = gradFor(wctx, w, stops, (0.06 + live * 0.1) * amul);
    wctx.fill();

    tracePath(wctx, trace.front, w, bandMid, bandSpan, 1, signed);
    // The ONLY shadowBlur on this canvas. A blur pass per particle is what
    // drops a tablet to single-figure frame rates, so the budget is one here
    // and one cached wash on the field.
    if (!calm()) {
      wctx.shadowBlur = 14 + flash * 24;
      wctx.shadowColor = tint(stops[1], 0.55) ?? 'transparent';
    }
    wctx.strokeStyle = gradFor(wctx, w, stops, (0.55 + live * 0.42) * amul);
    wctx.lineWidth = 1.2 + flash * 1.9 + (bold() ? 0.6 : 0);
    wctx.stroke();
    wctx.shadowBlur = 0;
    wctx.globalCompositeOperation = 'source-over';
  }

  return {
    stats,
    frame(p: FrameParams) {
      if (!fctx || !wctx) return;
      const { state, palette, signal } = p;

      const f = fitCanvas(fieldCanvas);
      const wv = fitCanvas(waveCanvas);

      // CLEARED, never alpha-faded. Alpha-fading a TRANSPARENT canvas never
      // reaches zero -- each pass multiplies by (1 - a) and adds nothing, so
      // the residue settles into a permanent ghost of whatever was last drawn.
      fctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
      fctx.clearRect(0, 0, f.w, f.h);
      wctx.setTransform(wv.dpr, 0, 0, wv.dpr, 0, 0);
      wctx.clearRect(0, 0, wv.w, wv.h);

      const n = wantCount(f.w, f.h, calm());
      if (n !== pts.length) pts = rebuildPool(pts, f.w, f.h, n);

      // The band's centreline in the FIELD's own coordinates. Asking the
      // canvas rather than the markup keeps this renderer ignorant of the
      // page, and it follows the band's height for free.
      const bandMid = wv.top - f.top + wv.h / 2;
      const bandSpan = wv.h * 0.42;
      const reach = clamp(wv.h * 0.55, 70, f.h * 0.22);
      const fallScale = Math.max(80, wv.h * 0.52);

      drawWave(p, wv.h * 0.5, bandSpan, wv.w);

      const live = signal.level();
      const flash = signal.flash();
      const breath = 0.5 + 0.5 * Math.sin(p.now / 2600);
      const motion = calm() ? 0.55 : 1;

      // A state change is an EVENT, not a value.
      if (state === 'error' && lastState !== 'error') {
        scatter(pts, f.w / 2, bandMid, motion);
        errKick = 1;
      }
      lastState = state;
      errKick *= Math.exp(-p.dt / 420);

      buildLut(live);

      updateField({
        pts,
        w: f.w,
        h: f.h,
        mid: bandMid,
        reach,
        fallScale,
        dt: p.dt,
        state,
        live,
        flash,
        breath,
        sweepX: sweepPosition(p.now, calm()) * f.w,
        errKick,
        motion,
        place: (q) => spread(q, live),
        pick,
      });

      const stops = palette[state].link;
      const nodeCol = palette[state].node;
      const add = !isLightPalette(nodeCol) && !flat();
      const amul = (add ? 1 : 1.7) * (bold() ? 1.3 : 1);
      fctx.globalCompositeOperation = add ? 'lighter' : 'source-over';

      // ONE cached radial wash, tinted per state, hard-capped at 0.22. This is
      // the whole reason there is no shadowBlur in the loops below.
      const washAmt = flat()
        ? 0
        : state === 'error'
          ? 0.05 * errKick
          : state === 'listening' || state === 'answering'
            ? 0.035 + live * 0.1
            : state === 'thinking'
              ? 0.035
              : 0.018 + live * 0.05;
      if (washAmt > 0.002) {
        const g = fctx.createRadialGradient(
          f.w / 2, bandMid, 0,
          f.w / 2, bandMid, Math.max(f.w, f.h) * 0.46,
        );
        const c0 = tint(stops[1], 1);
        const c1 = tint(stops[1], 0.34);
        if (c0 && c1) {
          g.addColorStop(0, c0);
          g.addColorStop(0.42, c1);
          // NOT tint(_, 0.001): that returns null below 1/60 and addColorStop
          // throws on null, which kills the frame right after the clear and
          // leaves a correctly-sized blank canvas with no console error.
          g.addColorStop(1, fade0(stops[1]));
          fctx.globalAlpha = Math.min(0.22, washAmt * amul);
          fctx.fillStyle = g;
          fctx.fillRect(0, 0, f.w, f.h);
          fctx.globalAlpha = 1;
        }
      }

      // The links carry the HUE.
      const lvl = stateLevel(state, live, flash, breath);
      linkD = linkDistance(linkD, lvl, p.dt);
      const linkBase = (state === 'error' ? 0.1 : 0.3) * (bold() ? 1.35 : 1) * amul;
      linker.pass(fctx, pts, f.w, f.h, linkD, stops, linkBase, tint, bold() ? 1.6 : 1);
      stats.links = linker.stats.links;
      stats.dist = Math.round(linkD);

      // The nodes carry the BRIGHTNESS, and stay near-white in every state.
      for (const q of pts) {
        let na = q.a * q.fall * amul * (1 + q.lit * 1.15);
        if (bold()) na = Math.max(na, 0.22);
        const col = tint(nodeCol, na);
        if (!col) continue;
        const r = q.s * (1 + q.lit * 0.6);
        if (!calm() && !flat() && na > 0.1) {
          const halo = tint(nodeCol, na * 0.16);
          if (halo) {
            fctx.fillStyle = halo;
            fctx.beginPath();
            fctx.arc(q.x, q.y, r * 3.2, 0, TAU);
            fctx.fill();
          }
        }
        fctx.fillStyle = col;
        fctx.beginPath();
        fctx.arc(q.x, q.y, r, 0, TAU);
        fctx.fill();
      }
      fctx.globalCompositeOperation = 'source-over';
    },
    destroy() {
      pts = [];
      trace.reset();
      linkD = LINK_MIN;
      errKick = 0;
      lastState = null;
      // Zeroed explicitly: a diagnostic reporting a stale figure after the
      // path stopped running is worse than one reporting nothing.
      stats.links = 0;
      stats.dist = 0;
    },
  };
}

/** Re-exported so the overlay does not need to know the trace's internals. */
export { WAVE_N, co };
