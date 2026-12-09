import { describe, it, expect } from 'vitest';
import { att, co, makeChain, makeHistory, textFall } from './signal';

describe('co -- frame-rate independent smoothing', () => {
  it('reaches the same place in the same WALL TIME at two frame rates', () => {
    // This is the whole reason `co` exists. A fixed lerp factor is a
    // coefficient per FRAME, so the identical code settles twice as fast on a
    // 120 Hz tablet as on a 60 Hz laptop.
    const run = (dt: number, steps: number) => {
      let v = 0;
      for (let i = 0; i < steps; i++) v += (1 - v) * co(dt, 100);
      return v;
    };
    const at60 = run(16.7, 60); // ~1002 ms
    const at120 = run(8.35, 120); // the same ~1002 ms
    expect(Math.abs(at60 - at120)).toBeLessThan(0.002);
  });

  it('is bounded and monotonic in dt', () => {
    expect(co(0, 100)).toBe(0);
    expect(co(1e9, 100)).toBeCloseTo(1, 6);
    expect(co(10, 100)).toBeLessThan(co(20, 100));
  });
});

describe('makeChain -- the level chain', () => {
  const pump = (chain: ReturnType<typeof makeChain>, x: number, ms: number) => {
    for (let t = 0; t < ms; t += 16.7) chain.push(x, 16.7);
    return chain.level();
  };

  it('rises far faster than it falls', () => {
    // 4 ms attack against 90 ms release. A symmetric factor is what makes a
    // visualiser look like liquid rather than like speech.
    const up = makeChain({});
    pump(up, 0.5, 2000); // settle a reference first
    const settled = up.level();

    const rise = makeChain({});
    // one 50 ms burst
    for (let t = 0; t < 50; t += 16.7) rise.push(0.5, 16.7);
    const after50Up = rise.level();

    // now 50 ms of silence from the settled state
    const fall = makeChain({});
    pump(fall, 0.5, 2000);
    for (let t = 0; t < 50; t += 16.7) fall.push(0, 16.7);
    const after50Down = settled - fall.level();

    expect(after50Up).toBeGreaterThan(0);
    // it should have given up much LESS in 50ms of silence than it gained in
    // 50ms of sound, relative to the same settled level
    expect(after50Down).toBeLessThan(after50Up);
  });

  it('gates: a steady floor produces no level at all', () => {
    // The floor is tracked and SUBTRACTED, and that subtraction is the gate.
    // Without it, makeup gain lifts a room's hiss to half height and the shape
    // rests at 50% with nowhere to go when somebody speaks.
    const chain = makeChain({});
    const level = pump(chain, 0.004, 30_000);
    expect(level).toBeLessThan(0.05);
  });

  it('reaches full scale on a loud signal', () => {
    const chain = makeChain({});
    expect(pump(chain, 0.9, 6000)).toBeGreaterThan(0.6);
  });

  it('reports a transient on the rising edge only', () => {
    const chain = makeChain({});
    pump(chain, 0.02, 4000);
    chain.push(0.9, 16.7);
    expect(chain.transient()).toBeGreaterThan(0);
    // decaying back down must not report a transient -- the flash is an ONSET
    for (let i = 0; i < 30; i++) chain.push(0, 16.7);
    expect(chain.transient()).toBe(0);
  });

  it('ignores a zero or negative dt rather than dividing by it', () => {
    const chain = makeChain({});
    chain.push(0.5, 16.7);
    const before = chain.level();
    expect(() => chain.push(0.5, 0)).not.toThrow();
    expect(chain.level()).toBe(before);
    expect(Number.isFinite(chain.transient())).toBe(true);
  });
});

describe('makeHistory', () => {
  it('scrolls one full span in the span time', () => {
    const h = makeHistory(64, 6400); // 100 ms per point
    for (let i = 0; i < 64; i++) h.push(1, 100);
    expect(h.at(1)).toBeCloseTo(1, 5);
    expect(h.at(0)).toBeCloseTo(1, 5);
  });

  it('puts newer values at the right-hand edge', () => {
    const h = makeHistory(64, 6400);
    for (let i = 0; i < 64; i++) h.push(0, 100);
    for (let i = 0; i < 8; i++) h.push(1, 100);
    expect(h.at(1)).toBeGreaterThan(h.at(0));
  });

  it('does not spin after a long stall', () => {
    // A tab hidden for a minute delivers one enormous dt on return. The catch
    // -up is bounded at one full sweep rather than looping a million times.
    const h = makeHistory(128, 60_000);
    const start = Date.now();
    h.push(1, 60 * 60 * 1000);
    expect(Date.now() - start).toBeLessThan(200);
  });
});

describe('geometry helpers', () => {
  it('att pinches to nothing at the edges and is flat in the middle', () => {
    expect(att(0, 4)).toBeCloseTo(1, 6);
    expect(att(2, 4)).toBeLessThan(0.1);
    expect(att(-2, 4)).toBeCloseTo(att(2, 4), 9);
  });

  it('textFall is a SUPER-gaussian: flat across the band, then a cliff', () => {
    // The measured reason: a plain exp(-u^2) tuned to dim the headline was
    // already down to 0.57 at the edge of the band, dimming the one place the
    // field is supposed to live.
    const scale = 100;
    const plain = (u: number) => Math.exp(-u * u);
    expect(textFall(60, 0, scale)).toBeGreaterThan(plain(0.6));
    expect(textFall(160, 0, scale)).toBeLessThan(plain(1.6));
    expect(textFall(0, 0, scale)).toBeCloseTo(1, 6);
    expect(textFall(-60, 0, scale)).toBeCloseTo(textFall(60, 0, scale), 9);
  });
});
