import { describe, it, expect } from 'vitest';
import { makeTrace, sweepPosition } from './trace';

/**
 * THE BAND HAS TO MOVE IN THE STATES THAT HAVE NO MEASUREMENT.
 *
 * `drawWave` picks the band's shape by state. `thinking` gets `buildSweep`, a
 * travelling crest, and moves. Every other non-error state fell through to
 * `build((q) => signal.waveAt(q), 0.16 + live * 0.92)` -- and `answering` is
 * fed SILENCE on purpose (`micIsSubject`, design section 3: otherwise the band
 * draws the room under a headline about the reply). A history of silence traced
 * at a fixed amplitude is a STRAIGHT LINE THAT NEVER CHANGES, which is what the
 * owner reported on 2026-08-20: no waves moving while the agent replies.
 *
 * The first test pins the defect; the second pins the gesture that fixes it.
 */

const frame = (t: ReturnType<typeof makeTrace>) => Array.from(t.front);

describe('a band with no signal behind it', () => {
  it('is motionless when it traces silence -- the 2026-08-20 answering bug', () => {
    const t = makeTrace();
    // What `answering` did every frame: trace the history of a level that is
    // being pumped with zero, at the fixed floor amplitude.
    t.build(() => 0, 0.16);
    const first = frame(t);
    t.build(() => 0, 0.16);
    expect(frame(t)).toEqual(first);
    // ...and it is flat, not merely still.
    expect(new Set(first).size).toBe(1);
  });

  it('moves between frames once it has a gesture of its own', () => {
    const t = makeTrace();
    t.buildVoiced(0.5, 0);
    const first = frame(t);
    t.buildVoiced(0.5, 1.3);
    expect(frame(t)).not.toEqual(first);
  });

  it('draws a shape no microphone could produce, so it cannot read as a reading', () => {
    // Same honesty rule buildSweep is held to: several lobes, windowed to the
    // band, never negative -- the mirrored path draws it exactly like the
    // thinking sweep, and no room ever produced it.
    const t = makeTrace();
    t.buildVoiced(0.8, 0.4);
    const f = frame(t);
    expect(Math.min(...f)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...f)).toBeLessThanOrEqual(0.8 + 1e-6);
    // Tapered at both ends rather than cut off at the edge of the canvas.
    expect(f[0]).toBeCloseTo(0, 5);
    expect(f[f.length - 1]).toBeCloseTo(0, 5);
    // Genuinely multi-lobed: a single crest is what `thinking` already owns.
    let rises = 0;
    for (let i = 2; i < f.length; i++) {
      if (f[i - 1] > f[i - 2] && f[i - 1] >= f[i]) rises++;
    }
    expect(rises).toBeGreaterThan(2);
  });

  it('keeps the thinking sweep travelling, unchanged', () => {
    const t = makeTrace();
    t.buildSweep(0.5, sweepPosition(0, false));
    const a = frame(t);
    t.buildSweep(0.5, sweepPosition(1800, false));
    expect(frame(t)).not.toEqual(a);
  });
});
