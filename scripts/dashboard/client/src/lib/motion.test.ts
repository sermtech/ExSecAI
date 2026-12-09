import { describe, it, expect } from 'vitest';
import { spring, SPRINGS, project, nearestSnapPoint, rubberband } from './motion';

/**
 * These lock down the NUMBERS, not the feel. Every value asserted here traces
 * back to Apple's Designing Fluid Interfaces talk and sample code, so if
 * someone later "tunes" a spring by eye these fail and say what was changed.
 */

describe('spring(): Apple damping+response -> Motion bounce+duration', () => {
  it('maps critical damping to zero bounce', () => {
    expect(spring(1.0, 0.4)).toEqual({ type: 'spring', bounce: 0, duration: 0.4 });
  });

  it('maps under-damping to proportional bounce', () => {
    // damping 0.8 is Apple's value for a drawer; 1 - 0.8 = 0.2 bounce.
    const s = spring(0.8, 0.3);
    expect(s.bounce).toBeCloseTo(0.2, 10);
    expect(s.duration).toBe(0.3);
  });

  it('never produces negative bounce for over-damped input', () => {
    // An over-damped spring settles slowly without overshoot. Motion has no
    // representation for "extra sluggish", and a negative bounce is not a
    // valid input, so it clamps to the no-overshoot end rather than passing
    // a number the animation library would reject at runtime.
    expect(spring(1.5, 0.4).bounce).toBe(0);
  });
});

describe('SPRINGS presets', () => {
  it('defaults the plain UI spring to no overshoot', () => {
    // The house rule: bounce is only honest when a gesture carried momentum.
    expect(SPRINGS.ui.bounce).toBe(0);
    expect(SPRINGS.move.bounce).toBe(0);
  });

  it('gives the sheet a little bounce, because a sheet is thrown', () => {
    expect(SPRINGS.sheet.bounce).toBeGreaterThan(0);
    expect(SPRINGS.sheet.duration).toBe(0.3);
  });
});

describe('project(): momentum, not position', () => {
  it('returns zero for a gesture that ended at rest', () => {
    expect(project(0)).toBe(0);
  });

  it('projects a flick far beyond where the finger stopped', () => {
    // 1000 px/sec at the default deceleration rate. This is the exponential
    // decay form Apple ships, NOT the textbook v^2/(2a): with d = 0.998 the
    // multiplier is d/(1-d) = 499, so 1 px/ms projects to 499px.
    expect(project(1000)).toBeCloseTo(499, 6);
  });

  it('is signed, so an upward flick projects upward', () => {
    expect(project(-1000)).toBeCloseTo(-499, 6);
  });

  it('a snappier deceleration rate travels less far', () => {
    expect(Math.abs(project(1000, 0.99))).toBeLessThan(Math.abs(project(1000, 0.998)));
  });
});

describe('nearestSnapPoint()', () => {
  it('picks the closest point to the PROJECTED endpoint', () => {
    expect(nearestSnapPoint(0.6, [0, 1])).toBe(1);
    expect(nearestSnapPoint(0.4, [0, 1])).toBe(0);
  });

  it('handles a projection past the last snap point', () => {
    expect(nearestSnapPoint(500, [0, 100, 200])).toBe(200);
  });
});

describe('rubberband(): resistance, never a wall', () => {
  it('returns zero at the boundary', () => {
    expect(rubberband(0, 800)).toBe(0);
  });

  it('always moves SOMETHING, so the surface never reads as frozen', () => {
    expect(Math.abs(rubberband(500, 800))).toBeGreaterThan(0);
  });

  it('follows the pointer less and less the further past the bound it goes', () => {
    const near = rubberband(10, 800) / 10;
    const far = rubberband(400, 800) / 400;
    // The ratio of movement-to-drag falls as the overshoot grows. That falling
    // ratio IS the resistance the finger feels.
    expect(far).toBeLessThan(near);
  });

  it('never exceeds the drag distance itself', () => {
    for (const overshoot of [1, 10, 100, 400, 1000]) {
      expect(Math.abs(rubberband(overshoot, 800))).toBeLessThan(overshoot + 1e-9);
    }
  });

  it('is symmetric about the boundary', () => {
    expect(rubberband(-250, 800)).toBeCloseTo(-rubberband(250, 800), 10);
  });
});
