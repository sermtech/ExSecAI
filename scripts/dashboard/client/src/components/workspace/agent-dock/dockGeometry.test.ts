import { describe, it, expect } from 'vitest';
import { isMobileSurface, clampDockWidth, clampFloatRect, DOCK_MOBILE_BREAKPOINT } from './dockGeometry';

describe('isMobileSurface', () => {
  it('is false at/above the breakpoint', () => {
    expect(isMobileSurface(DOCK_MOBILE_BREAKPOINT)).toBe(false);
    expect(isMobileSurface(1024)).toBe(false);
  });

  it('is true below the breakpoint', () => {
    expect(isMobileSurface(719)).toBe(true);
    expect(isMobileSurface(320)).toBe(true);
  });

  it('is false for an unmeasured (0) surface, not a false-positive mobile flash', () => {
    expect(isMobileSurface(0)).toBe(false);
  });
});

describe('clampDockWidth', () => {
  it('clamps to the absolute max when the surface is wide', () => {
    expect(clampDockWidth(9999, 4000, 320, 720)).toBe(720);
  });

  it('clamps to 40% of a narrower surface even under the absolute max', () => {
    // 40% of 1000 = 400, under the 720 absolute max.
    expect(clampDockWidth(600, 1000, 320, 720)).toBe(400);
  });

  it('clamps to minWidth on a very narrow surface', () => {
    // 40% of 500 = 200, below minWidth 320 -- minWidth wins.
    expect(clampDockWidth(250, 500, 320, 720)).toBe(320);
  });

  it('clamps below minWidth up to minWidth', () => {
    expect(clampDockWidth(10, 4000, 320, 720)).toBe(320);
  });

  it('falls back to the absolute max when surface width is unmeasured (0)', () => {
    expect(clampDockWidth(600, 0, 320, 720)).toBe(600);
    expect(clampDockWidth(9999, 0, 320, 720)).toBe(720);
  });

  it('passes through a value already within range', () => {
    expect(clampDockWidth(400, 4000, 320, 720)).toBe(400);
  });
});

describe('clampFloatRect', () => {
  const surface = { width: 1200, height: 800 };

  it('leaves an in-bounds rect untouched', () => {
    expect(clampFloatRect({ x: 100, y: 100, w: 420, h: 520 }, surface)).toEqual({ x: 100, y: 100, w: 420, h: 520 });
  });

  it('clamps position so the window cannot go off the left/top edge', () => {
    expect(clampFloatRect({ x: -50, y: -30, w: 420, h: 520 }, surface)).toEqual({ x: 0, y: 0, w: 420, h: 520 });
  });

  it('clamps position so the window cannot go off the right/bottom edge', () => {
    const result = clampFloatRect({ x: 5000, y: 5000, w: 420, h: 520 }, surface);
    expect(result.x).toBe(surface.width - 420);
    expect(result.y).toBe(surface.height - 520);
  });

  it('shrinks a window larger than the surface, respecting the minimum', () => {
    const result = clampFloatRect({ x: 0, y: 0, w: 5000, h: 5000 }, surface, 320, 240);
    expect(result.w).toBe(1200);
    expect(result.h).toBe(800);
  });

  it('never shrinks below the provided minimum even on a tiny surface', () => {
    const tiny = { width: 100, height: 100 };
    const result = clampFloatRect({ x: 0, y: 0, w: 50, h: 50 }, tiny, 320, 240);
    expect(result.w).toBe(320);
    expect(result.h).toBe(240);
  });
});
