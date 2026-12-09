/**
 * Ambient mode -- the proximity lattice.
 *
 * Sparse nodes drifting over the whole surface, linked to their near
 * neighbours with hairlines, where LINK DISTANCE is the level. Silence is
 * scattered dust; a loud moment snaps a constellation into being.
 *
 * Ported from the approved mock (docs/plans/2026-08-19-ambient-mocks) and
 * before that from butler. Measured x10.7 quiet-to-loud in the mock's browser
 * probe; butler measured x11 on its own field.
 */
import { clamp, co, textFall } from './signal';

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** node radius in px */
  s: number;
  /** per-point eagerness, so the field does not move as one object */
  sp: number;
  /** slot across the width; re-picked from the spectrum on arrival */
  hp: number;
  /** stratification: how far out along the envelope this one sits */
  off: number;
  /** which half of the field */
  side: number;
  drift: number;
  life: number;
  lifeMax: number;
  a: number;
  fall: number;
  lit: number;
}

/**
 * Count goes as the SQUARE ROOT of viewport area, not area.
 *
 * What reads as a field tracks the LINEAR size of the thing, so a 390x844
 * phone gets about 50 rather than the 25 a linear-by-area scale would give.
 * Sparse on purpose: past roughly 140 at this link distance the mesh closes
 * into a sheet and every frame looks like every other one.
 */
export function wantCount(w: number, h: number, calm: boolean): number {
  let n = Math.round(100 * Math.sqrt((w * h) / (1440 * 900)));
  if (calm) n = Math.round(n * 0.62);
  return clamp(n, 40, 150);
}

/**
 * Same count on a resize RESCALES in place, so a window drag does not reset
 * the field. A different count rebuilds.
 */
export function rebuildPool(
  prev: Particle[],
  w: number,
  h: number,
  n: number,
): Particle[] {
  if (n === prev.length) {
    for (const p of prev) {
      p.x = clamp(p.x, 0, w);
      p.y = clamp(p.y, 0, h);
    }
    return prev;
  }
  const pts: Particle[] = [];
  for (let i = 0; i < n; i++) {
    pts.push({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: 0,
      vy: 0,
      s: 1.0 + Math.random(),
      sp: 0.62 + Math.random() * 0.9,
      hp: (i + 0.5) / n,
      off: Math.random() * 2 - 1,
      side: i % 2 ? 1 : -1,
      drift: (Math.random() * 2 - 1) * 0.01,
      life: 0,
      lifeMax: 1,
      a: 0,
      fall: 1,
      lit: 0,
    });
  }
  return pts;
}

export const LINK_MIN = 22;
export const LINK_MAX = 140;

/**
 * 22 to 140 px is 6.4x, and neighbour count goes as disc AREA, so it is
 * roughly a 40x geometry change -- which is why quiet is dust and loud is a
 * constellation. Realised about 11x in practice, because a clustered field
 * cannot get much denser once a cluster saturates.
 *
 * Asymmetric: 60 ms up so a syllable arrives at once, 260 ms down so the
 * constellation dissolves rather than blinking out between words.
 */
export function linkDistance(prev: number, level: number, dt: number): number {
  const want = LINK_MIN + (LINK_MAX - LINK_MIN) * clamp(level, 0, 1);
  return prev + (want - prev) * co(dt, want > prev ? 60 : 260);
}

export interface LinkStats {
  links: number;
  tests: number;
}

export interface Linker {
  stats: LinkStats;
  pass(
    ctx: CanvasRenderingContext2D,
    pts: readonly Particle[],
    w: number,
    h: number,
    lim: number,
    stops: readonly [string, string, string],
    base: number,
    tint: (c: string, a: number) => string | null,
    lineWidth: number,
  ): void;
}

const GRID_MAX = 4096;

/**
 * A UNIFORM GRID, not all-pairs.
 *
 * Cell size IS the link distance, and each point tests its own cell plus FOUR
 * FORWARD neighbours, so every pair is visited exactly once. Squared distance
 * only -- no sqrt in the inner loop -- and no links array is ever built: they
 * are stroked as they are found.
 *
 * All-pairs at 100 points would be a flat 4950 tests per frame. butler
 * measured this at 105 quiet / 828 median / 1697 loud, whole pass median
 * 0.2 ms.
 */
export function makeLinker(maxPoints: number): Linker {
  const gridHead = new Int32Array(GRID_MAX);
  const gridNext = new Int32Array(maxPoints + 8);
  const stats: LinkStats = { links: 0, tests: 0 };

  return {
    stats,
    pass(ctx, pts, w, h, lim, stops, base, tint, lineWidth) {
      stats.links = 0;
      stats.tests = 0;
      const n = Math.min(pts.length, gridNext.length - 8);
      if (lim <= 0 || n <= 1) return;

      let cell = Math.max(24, lim);
      let cols = 1;
      let rows = 1;
      for (;;) {
        cols = Math.max(1, Math.ceil(w / cell));
        rows = Math.max(1, Math.ceil(h / cell));
        if (cols * rows <= GRID_MAX) break;
        cell *= 1.5;
      }
      gridHead.fill(-1, 0, cols * rows);

      for (let i = 0; i < n; i++) {
        const p = pts[i];
        gridNext[i] = -1;
        // the falloff prunes the grid: a point the copy has already dimmed to
        // nothing must not cost a cell walk
        if (p.fall < 0.03 || p.x < -cell || p.x > w + cell) continue;
        const cx = clamp(Math.floor(p.x / cell), 0, cols - 1);
        const cy = clamp(Math.floor(p.y / cell), 0, rows - 1);
        const ci = cy * cols + cx;
        gridNext[i] = gridHead[ci];
        gridHead[ci] = i;
      }

      const lim2 = lim * lim;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      let curCol: string | null = null;

      for (let i = 0; i < n; i++) {
        const a0 = pts[i];
        if (a0.fall < 0.03) continue;
        const cx2 = clamp(Math.floor(a0.x / cell), 0, cols - 1);
        const cy2 = clamp(Math.floor(a0.y / cell), 0, rows - 1);
        for (let k = 0; k < 5; k++) {
          const nx = cx2 + (k === 0 ? 0 : k === 1 ? 1 : k - 3);
          const ny = cy2 + (k < 2 ? 0 : 1);
          if (nx < 0 || nx >= cols || ny >= rows) continue;
          let j = k === 0 ? gridNext[i] : gridHead[ny * cols + nx];
          while (j >= 0) {
            const b0 = pts[j];
            j = gridNext[j];
            if (b0.fall < 0.03) continue;
            const dx = a0.x - b0.x;
            const dy = a0.y - b0.y;
            const d2 = dx * dx + dy * dy;
            stats.tests++;
            if (d2 >= lim2) continue;
            const fall = a0.fall < b0.fall ? a0.fall : b0.fall;
            const mx = (a0.x + b0.x) * 0.5;
            // colour by the link's MIDPOINT across the width, so the field
            // reproduces the band's own horizontal gradient
            const stop = stops[mx < w * 0.34 ? 0 : mx < w * 0.66 ? 1 : 2];
            // (1 - d2/lim2) is zero AT the limit. A link that pops in at half
            // brightness is a flicker.
            const col = tint(stop, (1 - d2 / lim2) * base * fall);
            if (!col) continue;
            if (col !== curCol) {
              if (curCol) {
                ctx.strokeStyle = curCol;
                ctx.stroke();
              }
              ctx.beginPath();
              curCol = col;
            }
            ctx.moveTo(a0.x, a0.y);
            ctx.lineTo(b0.x, b0.y);
            stats.links++;
          }
        }
      }
      if (curCol) {
        ctx.strokeStyle = curCol;
        ctx.stroke();
      }
    },
  };
}

export interface FieldUpdate {
  pts: Particle[];
  w: number;
  h: number;
  /** the wave band's centreline, in the field canvas's own coordinates */
  mid: number;
  reach: number;
  fallScale: number;
  dt: number;
  state: string;
  live: number;
  flash: number;
  breath: number;
  sweepX: number;
  errKick: number;
  motion: number;
  /** where across the width a point belongs, and how far out -- see
   *  `signal.ts#spread`. A CHOICE, not a measurement. */
  place: (p: number) => number;
  /** best-of-three weighted pick, for re-slotting */
  pick: () => number;
}

/**
 * Four distinct regimes. Each one has to be recognisable in a STILL frame --
 * butler recorded `thinking` failing exactly that test, drifting in a way that
 * was indistinguishable from `idle` in a screenshot.
 */
export function updateField(u: FieldUpdate): void {
  const {
    pts, w, h, mid, reach, fallScale, dt, state, live, flash, breath,
    sweepX, motion, place, pick,
  } = u;

  const errored = state === 'error';
  const listening = state === 'listening';
  const outbound = state === 'answering';
  const thinking = state === 'thinking';

  for (const p of pts) {
    if (errored) {
      p.vx *= Math.exp(-dt / 260);
      p.vy *= Math.exp(-dt / 260);
      p.a = 0.26 + 0.22 * u.errKick;
    } else if (thinking) {
      // a travelling column, and deliberately a shape no signal produces --
      // `thinking` has no measurement, so amplitude may say nothing
      const dxs = (p.x - sweepX) / (w * 0.1);
      const nearS = Math.exp(-dxs * dxs);
      p.vx += ((0.016 + nearS * 0.062) * p.sp * motion - p.vx) * co(dt, 320);
      p.vy += (p.drift * motion - p.vy) * co(dt, 520);
      p.a = 0.09 + nearS * 0.46;
    } else if (listening) {
      // drift INWARD onto a stratified envelope, then re-slot outside. The
      // re-slot is load-bearing: a pure spring arrives once and then the field
      // is a still image.
      const d = place(p.hp);
      const envY =
        mid +
        p.side * (0.08 + d * 0.8) * reach * (0.26 + 0.74 * Math.abs(p.off));
      const kv = co(dt, 90 + 90 * (1 - p.sp));
      p.vx += ((p.hp * w - p.x) * 0.0016 * motion - p.vx) * kv;
      p.vy += ((envY - p.y) * 0.003 * motion * (1 + flash * 0.6) - p.vy) * kv;
      p.vx += (Math.random() - 0.5) * flash * 0.26 * p.sp * motion;
      p.vy += (Math.random() - 0.5) * flash * 0.42 * p.sp * motion;
      if (Math.abs(p.y - envY) < 9) {
        p.hp = pick();
        p.y = mid + p.side * reach * (0.9 + Math.random() * 0.3);
      }
      p.a = (0.06 + d * 0.34) * (0.5 + live * 1.05);
    } else if (outbound) {
      // same geometry, OPPOSITE FLOW: emitted from the envelope
      const d2 = place(p.hp);
      p.life += dt;
      if (p.life > p.lifeMax) {
        p.life = 0;
        p.lifeMax = 1400 + Math.random() * 1800;
        p.hp = pick();
        p.x = p.hp * w;
        p.y = mid + p.side * (0.06 + d2 * 0.5) * reach * 0.4;
        p.vx = (Math.random() - 0.5) * 0.03;
        p.vy = 0;
      }
      p.vy +=
        p.side * (0.00003 + live * 0.00022) * p.sp * motion * dt * (1 + flash * 0.7);
      p.vx += (p.drift * motion - p.vx) * co(dt, 900);
      const frac = 1 - p.life / p.lifeMax;
      p.a = frac * frac * (0.34 + d2 * 1.05) * (0.2 + live * 0.66);
    } else {
      p.vx += (p.drift * motion - p.vx) * co(dt, 700);
      p.vy += (p.drift * 0.6 * motion - p.vy) * co(dt, 700);
      p.a = (0.18 + live * 0.44) * (0.72 + 0.28 * breath);
    }

    p.x += p.vx * dt;
    p.y += p.vy * dt;

    // A scattered field that wraps re-enters from the other edge and reads as
    // ALIVE, which is the opposite of what `error` is saying.
    if (!errored) {
      if (p.x < -40) p.x += w + 80;
      else if (p.x > w + 40) p.x -= w + 80;
      if (p.y < 0) {
        p.y = 0;
        p.vy = -p.vy * 0.3;
      } else if (p.y > h) {
        p.y = h;
        p.vy = -p.vy * 0.3;
      }
    }
    p.lit = flash;
    p.fall = textFall(p.y, mid, fallScale);
  }
}

/**
 * The one-shot radial impulse on the `error` EDGE. A state change is an EVENT,
 * not a value.
 *
 * 0.19 px/ms and not more: faster and the whole field clears the viewport
 * inside a second, which leaves the error state as an EMPTY page -- a crash
 * rather than a scatter.
 */
export function scatter(
  pts: Particle[],
  cx: number,
  cy: number,
  motion: number,
): void {
  for (const p of pts) {
    const ex = p.x - cx;
    const ey = p.y - cy;
    const el = Math.sqrt(ex * ex + ey * ey) || 1;
    p.vx = (ex / el) * 0.19 * p.sp * motion;
    p.vy = (ey / el) * 0.19 * p.sp * motion;
  }
}
