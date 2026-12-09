// @vitest-environment jsdom
/**
 * The voice trace ring, and the DRAIN that gets it off a device with no console.
 *
 * `voiceLogDump()` / `window.__voiceLog()` are a copy-paste surface: they hand
 * back the whole ring, over and over, and are useless on a phone. The drain is
 * the shipping surface: it hands back what is NEW since the last drain, so a
 * caller can POST a trace every couple of seconds without re-sending the same
 * 200 lines each time.
 *
 * The one thing that must never happen quietly is a GAP. The ring is bounded and
 * overwrites, so lines really do get lost between drains -- and a trace with an
 * unmarked hole in it is worse than no trace, because it reads as "nothing
 * happened there". Twice now this investigation has gone the wrong way on a
 * silent gap, so a lost line is REPORTED in the returned data.
 *
 * The module keeps its state in module scope, so every test re-imports it fresh
 * (`vi.resetModules()`), rather than the module growing a reset export that only
 * tests would call.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

type VoiceLogModule = typeof import('./voiceLog');

/** The fresh module plus `drainVoiceLog`: take + commit in one step, the shape of
 *  a POST that succeeded. The two-phase surface itself is tested below. */
async function freshModule(): Promise<VoiceLogModule & { drainVoiceLog: (limit?: number) => string[] }> {
  vi.resetModules();
  const mod = await import('./voiceLog');
  const drainVoiceLog = (limit?: number): string[] => {
    const taken = mod.takeVoiceLog(limit);
    taken.commit();
    return taken.lines;
  };
  return { ...mod, drainVoiceLog };
}

/** The ring bound, duplicated here on purpose: a test that reads the constant it
 *  is checking cannot notice the constant changing. */
const RING_SIZE = 200;

beforeEach(() => {
  // Every voiceLog call console.info's; the trace of a 250-line test is noise.
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe('draining the voice trace', () => {
  it('returns the lines written since the last drain, and only those', async () => {
    const { voiceLog, drainVoiceLog } = await freshModule();

    voiceLog('first');
    voiceLog('second');
    const firstDrain = drainVoiceLog();
    expect(firstDrain).toHaveLength(2);
    expect(firstDrain[0]).toContain('first');
    expect(firstDrain[1]).toContain('second');

    voiceLog('third');
    const secondDrain = drainVoiceLog();
    expect(secondDrain).toHaveLength(1);
    expect(secondDrain[0]).toContain('third');
  });

  it('returns nothing at all when nothing has been written since', async () => {
    const { voiceLog, drainVoiceLog } = await freshModule();

    voiceLog('only line');
    expect(drainVoiceLog()).toHaveLength(1);
    // The caller uses this to decide whether to POST anything, so "empty" has to
    // mean empty -- not "the ring again".
    expect(drainVoiceLog()).toEqual([]);
    expect(drainVoiceLog()).toEqual([]);
  });

  it('returns nothing before anything has been logged', async () => {
    const { drainVoiceLog } = await freshModule();
    expect(drainVoiceLog()).toEqual([]);
  });

  it('SAYS SO when the ring overwrote lines between drains', async () => {
    // 250 lines into a 200-line ring: 50 are gone before anyone could ship them.
    // Silently returning the surviving 200 would present a trace that looks
    // continuous and is not.
    const { voiceLog, drainVoiceLog } = await freshModule();
    for (let i = 1; i <= 250; i++) voiceLog(`line-${i}`);

    const drained = drainVoiceLog();
    expect(drained[0]).toBe('[voice] --- 50 lines dropped ---');
    expect(drained).toHaveLength(RING_SIZE + 1);
    expect(drained[1]).toContain('line-51');
    expect(drained[drained.length - 1]).toContain('line-250');
  });

  it('does not cry drop when the ring merely filled exactly', async () => {
    const { voiceLog, drainVoiceLog } = await freshModule();
    for (let i = 1; i <= RING_SIZE; i++) voiceLog(`line-${i}`);

    const drained = drainVoiceLog();
    expect(drained).toHaveLength(RING_SIZE);
    expect(drained[0]).toContain('line-1');
    expect(drained.some((l) => l.includes('dropped'))).toBe(false);
  });

  it('counts the ring overwrite ONCE, not again on the next drain', async () => {
    const { voiceLog, drainVoiceLog } = await freshModule();
    for (let i = 1; i <= 250; i++) voiceLog(`line-${i}`);
    drainVoiceLog();

    voiceLog('after');
    const drained = drainVoiceLog();
    expect(drained).toHaveLength(1);
    expect(drained[0]).toContain('after');
  });

  it('reports lines it drops to honour a caller cap, in the same count', async () => {
    // The caller caps the payload so a burst cannot ship a megabyte. Truncating
    // is still losing lines, so it is reported through the same channel -- 250
    // written, 9 returned, 241 accounted for.
    const { voiceLog, drainVoiceLog } = await freshModule();
    for (let i = 1; i <= 250; i++) voiceLog(`line-${i}`);

    const drained = drainVoiceLog(10);
    expect(drained).toHaveLength(10);
    expect(drained[0]).toBe('[voice] --- 241 lines dropped ---');
    expect(drained[1]).toContain('line-242');
    expect(drained[drained.length - 1]).toContain('line-250');
  });

  it('keeps the NEWEST lines when the cap bites', async () => {
    const { voiceLog, drainVoiceLog } = await freshModule();
    for (let i = 1; i <= 5; i++) voiceLog(`line-${i}`);

    const drained = drainVoiceLog(3);
    expect(drained).toHaveLength(3);
    expect(drained[0]).toBe('[voice] --- 3 lines dropped ---');
    expect(drained[1]).toContain('line-4');
    expect(drained[2]).toContain('line-5');
  });
});

describe('the copy-paste surface is untouched by draining', () => {
  it('still dumps the whole ring after a drain has consumed it', async () => {
    const { voiceLog, voiceLogDump, drainVoiceLog } = await freshModule();
    voiceLog('alpha');
    voiceLog('beta');

    const before = voiceLogDump();
    drainVoiceLog();
    const after = voiceLogDump();

    expect(after).toBe(before);
    expect(after).toContain('alpha');
    expect(after).toContain('beta');
  });

  it('still answers on window.__voiceLog', async () => {
    const { voiceLog, drainVoiceLog } = await freshModule();
    voiceLog('gamma');
    drainVoiceLog();

    const dump = (window as unknown as { __voiceLog: () => string }).__voiceLog();
    expect(dump).toContain('gamma');
  });
});

describe('two-phase take: lines are consumed only on commit', () => {
  it('hands back the same lines again until commit() is called', async () => {
    const { voiceLog, takeVoiceLog } = await freshModule();
    voiceLog('one');
    voiceLog('two');

    const first = takeVoiceLog();
    expect(first.lines).toHaveLength(2);
    // The POST failed: nothing committed, so the next interval retries them.
    voiceLog('three');
    const retry = takeVoiceLog();
    expect(retry.lines).toHaveLength(3);
    expect(retry.lines[0]).toContain('one');
    expect(retry.lines[2]).toContain('three');
  });

  it('commit() consumes exactly what was taken, not lines written after', async () => {
    const { voiceLog, takeVoiceLog } = await freshModule();
    voiceLog('one');
    const taken = takeVoiceLog();
    voiceLog('two'); // written while the POST was in flight
    taken.commit();

    const next = takeVoiceLog();
    expect(next.lines).toHaveLength(1);
    expect(next.lines[0]).toContain('two');
  });

  it('returns nothing once committed', async () => {
    const { voiceLog, takeVoiceLog } = await freshModule();
    voiceLog('one');
    takeVoiceLog().commit();
    expect(takeVoiceLog().lines).toEqual([]);
  });

  it('counts lines overwritten while a POST kept failing in the drop marker', async () => {
    const { voiceLog, takeVoiceLog } = await freshModule();
    for (let i = 1; i <= 100; i++) voiceLog(`a-${i}`);
    takeVoiceLog(); // failed, never committed
    for (let i = 1; i <= 150; i++) voiceLog(`b-${i}`);
    // 250 written, 200 survive, 50 overwritten before any commit.
    const retry = takeVoiceLog();
    expect(retry.lines[0]).toBe('[voice] --- 50 lines dropped ---');
    expect(retry.lines).toHaveLength(RING_SIZE + 1);
    retry.commit();
    expect(takeVoiceLog().lines).toEqual([]);
  });

  it('a stale commit after a newer commit does not rewind the cursor', async () => {
    const { voiceLog, takeVoiceLog } = await freshModule();
    voiceLog('one');
    const old = takeVoiceLog();
    voiceLog('two');
    const newer = takeVoiceLog();
    newer.commit();
    old.commit();
    expect(takeVoiceLog().lines).toEqual([]);
  });
});
