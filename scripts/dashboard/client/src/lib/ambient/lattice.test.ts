import { describe, it, expect } from 'vitest';
import {
  LINK_MAX,
  LINK_MIN,
  linkDistance,
  makeLinker,
  rebuildPool,
  wantCount,
  type Particle,
} from './lattice';

/** A canvas stub that counts strokes instead of drawing them. */
function fakeCtx() {
  return {
    lineWidth: 0,
    strokeStyle: '',
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
  } as unknown as CanvasRenderingContext2D;
}

const tint = (c: string, a: number) => (a > 0 ? `${c}|${a.toFixed(3)}` : null);

function grid(n: number, spacing: number): Particle[] {
  const pts: Particle[] = [];
  const side = Math.ceil(Math.sqrt(n));
  for (let i = 0; i < n; i++) {
    pts.push({
      x: (i % side) * spacing + 10,
      y: Math.floor(i / side) * spacing + 10,
      vx: 0, vy: 0, s: 1, sp: 1, hp: 0, off: 0, side: 1, drift: 0,
      life: 0, lifeMax: 1, a: 1, fall: 1, lit: 0,
    });
  }
  return pts;
}

describe('wantCount', () => {
  it('scales as the SQUARE ROOT of area, not area', () => {
    // What reads as a field tracks the LINEAR size of the thing. A linear-by
    // -area scale would give a phone about half as many points as it needs.
    const big = wantCount(1440, 900, false);
    const quarterArea = wantCount(720, 450, false);
    expect(quarterArea).toBeGreaterThan(big / 4);
    expect(quarterArea).toBeCloseTo(big / 2, 0);
  });

  it('stays sparse: past ~140 the mesh closes into a sheet', () => {
    expect(wantCount(6000, 4000, false)).toBeLessThanOrEqual(150);
    expect(wantCount(200, 200, false)).toBeGreaterThanOrEqual(40);
  });

  it('thins out under reduced motion but never to nothing', () => {
    expect(wantCount(1440, 900, true)).toBeLessThan(wantCount(1440, 900, false));
    expect(wantCount(1440, 900, true)).toBeGreaterThan(0);
  });
});

describe('rebuildPool', () => {
  it('rescales in place when the count is unchanged, so a drag does not reset it', () => {
    const pts = rebuildPool([], 1000, 800, 40);
    const sample = pts[3];
    sample.x = 900;
    const again = rebuildPool(pts, 500, 400, 40);
    expect(again).toBe(pts);
    expect(again[3]).toBe(sample);
    expect(again[3].x).toBeLessThanOrEqual(500);
  });

  it('rebuilds when the count changes', () => {
    const pts = rebuildPool([], 1000, 800, 40);
    const next = rebuildPool(pts, 1000, 800, 60);
    expect(next).not.toBe(pts);
    expect(next).toHaveLength(60);
  });
});

describe('linkDistance -- the volume lever', () => {
  it('spans 22 to 140 px', () => {
    let d = LINK_MIN;
    for (let i = 0; i < 400; i++) d = linkDistance(d, 1, 16.7);
    expect(d).toBeCloseTo(LINK_MAX, 0);
    for (let i = 0; i < 800; i++) d = linkDistance(d, 0, 16.7);
    expect(d).toBeCloseTo(LINK_MIN, 0);
  });

  it('rises faster than it falls', () => {
    // 60 ms up so a syllable arrives at once; 260 ms down so the
    // constellation dissolves rather than blinking out between words.
    let up = LINK_MIN;
    for (let i = 0; i < 6; i++) up = linkDistance(up, 1, 16.7);
    let down = LINK_MAX;
    for (let i = 0; i < 6; i++) down = linkDistance(down, 0, 16.7);
    expect(up - LINK_MIN).toBeGreaterThan(LINK_MAX - down);
  });
});

describe('makeLinker -- the uniform grid pair loop', () => {
  it('counts every pair exactly once', () => {
    // Five points 10 px apart on a line, link limit 15 px: only ADJACENT
    // pairs are within range, so four links. Double-counting would give eight.
    const pts: Particle[] = [];
    for (let i = 0; i < 5; i++) {
      pts.push({
        x: 10 + i * 10, y: 50,
        vx: 0, vy: 0, s: 1, sp: 1, hp: 0, off: 0, side: 1, drift: 0,
        life: 0, lifeMax: 1, a: 1, fall: 1, lit: 0,
      });
    }
    const linker = makeLinker(16);
    linker.pass(fakeCtx(), pts, 200, 100, 15, ['a', 'b', 'c'], 1, tint, 1);
    expect(linker.stats.links).toBe(4);
  });

  it('tests far fewer pairs than all-pairs would', () => {
    const pts = grid(100, 60);
    const linker = makeLinker(160);
    linker.pass(fakeCtx(), pts, 800, 800, 30, ['a', 'b', 'c'], 1, tint, 1);
    const allPairs = (100 * 99) / 2;
    expect(linker.stats.tests).toBeLessThan(allPairs / 2);
  });

  it('draws an order of magnitude more links loud than quiet', () => {
    // The claim the whole design rests on, asserted on geometry alone.
    const pts = grid(120, 26);
    const linker = makeLinker(160);
    linker.pass(fakeCtx(), pts, 400, 400, LINK_MIN, ['a', 'b', 'c'], 1, tint, 1);
    const quiet = linker.stats.links;
    linker.pass(fakeCtx(), pts, 400, 400, LINK_MAX, ['a', 'b', 'c'], 1, tint, 1);
    const loud = linker.stats.links;
    expect(loud).toBeGreaterThan(quiet * 10);
  });

  it('skips points the text falloff has already dimmed away', () => {
    const pts = grid(40, 20);
    for (const p of pts) p.fall = 0;
    const linker = makeLinker(64);
    linker.pass(fakeCtx(), pts, 400, 400, LINK_MAX, ['a', 'b', 'c'], 1, tint, 1);
    expect(linker.stats.links).toBe(0);
    expect(linker.stats.tests).toBe(0);
  });

  it('zeroes its counters rather than reporting the previous pass', () => {
    // A diagnostic showing a stale figure is worse than one showing nothing.
    const pts = grid(60, 20);
    const linker = makeLinker(64);
    linker.pass(fakeCtx(), pts, 400, 400, LINK_MAX, ['a', 'b', 'c'], 1, tint, 1);
    expect(linker.stats.links).toBeGreaterThan(0);
    linker.pass(fakeCtx(), pts, 400, 400, 0, ['a', 'b', 'c'], 1, tint, 1);
    expect(linker.stats.links).toBe(0);
  });

  it('never exceeds the pool it was sized for', () => {
    const linker = makeLinker(8);
    const pts = grid(200, 10);
    expect(() =>
      linker.pass(fakeCtx(), pts, 400, 400, 40, ['a', 'b', 'c'], 1, tint, 1),
    ).not.toThrow();
  });
});
