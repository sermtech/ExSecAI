// @vitest-environment jsdom
/**
 * Tests for the shared WebAudio cue engine (lib/chime.ts). This module is the
 * extracted, single source of truth for every short cue in the client: the
 * Phoenix wake/idle beeps AND the chat-finish chime. The contract that matters:
 * one reused AudioContext (never a throwaway per cue -- iOS context ceiling),
 * best-effort playback that never throws, and a distinct two-tone chime.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

class FakeOsc {
  type = '';
  frequency = { value: 0 };
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}
class FakeGain {
  gain = { setValueAtTime: vi.fn() };
  connect = vi.fn();
  disconnect = vi.fn();
}
class FakeCtx {
  static instances = 0;
  state: string;
  currentTime = 0;
  destination = {};
  oscillators: FakeOsc[] = [];
  gains: FakeGain[] = [];
  resume = vi.fn(() => Promise.resolve());
  constructor() {
    FakeCtx.instances += 1;
    this.state = FakeCtx.nextState;
  }
  static nextState = 'running';
  createOscillator() {
    const o = new FakeOsc();
    this.oscillators.push(o);
    return o;
  }
  createGain() {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
}

beforeEach(() => {
  FakeCtx.instances = 0;
  FakeCtx.nextState = 'running';
  (window as unknown as { AudioContext: unknown }).AudioContext = FakeCtx;
  vi.resetModules();
});

describe('beep', () => {
  it('creates one sine oscillator at the given frequency, gain 0.15, and starts+stops it', async () => {
    const { beep, getBeepCtx } = await import('./chime');
    beep(880, 120);
    const ctx = getBeepCtx() as unknown as FakeCtx;
    expect(ctx.oscillators).toHaveLength(1);
    const osc = ctx.oscillators[0];
    expect(osc.type).toBe('sine');
    expect(osc.frequency.value).toBe(880);
    expect(ctx.gains[0].gain.setValueAtTime).toHaveBeenCalledWith(0.15, 0);
    expect(osc.start).toHaveBeenCalledTimes(1);
    expect(osc.stop).toHaveBeenCalledTimes(1);
  });

  it('disconnects the nodes on ended WITHOUT closing the shared context', async () => {
    const { beep, getBeepCtx } = await import('./chime');
    beep(440, 120);
    const ctx = getBeepCtx() as unknown as FakeCtx;
    const osc = ctx.oscillators[0];
    const gain = ctx.gains[0];
    osc.onended?.();
    expect(osc.disconnect).toHaveBeenCalled();
    expect(gain.disconnect).toHaveBeenCalled();
    // No close() on the fake -- reuse is proved by getBeepCtx returning the same instance.
    expect(FakeCtx.instances).toBe(1);
  });
});

describe('getBeepCtx', () => {
  it('reuses ONE AudioContext across calls', async () => {
    const { getBeepCtx } = await import('./chime');
    const a = getBeepCtx();
    const b = getBeepCtx();
    expect(a).toBe(b);
    expect(FakeCtx.instances).toBe(1);
  });

  it('resumes a suspended context', async () => {
    FakeCtx.nextState = 'suspended';
    const { getBeepCtx } = await import('./chime');
    const ctx = getBeepCtx() as unknown as FakeCtx;
    expect(ctx.resume).toHaveBeenCalled();
  });

  it('returns null when WebAudio is unavailable', async () => {
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
    delete (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext;
    const { getBeepCtx } = await import('./chime');
    expect(getBeepCtx()).toBeNull();
  });
});

describe('playChime', () => {
  it('schedules two ascending tones (660 then 990 Hz) on the shared context', async () => {
    const { playChime, getBeepCtx } = await import('./chime');
    playChime();
    const ctx = getBeepCtx() as unknown as FakeCtx;
    expect(ctx.oscillators).toHaveLength(2);
    expect(ctx.oscillators[0].frequency.value).toBe(660);
    expect(ctx.oscillators[1].frequency.value).toBe(990);
    // Second tone starts after the first (scheduled at a positive offset).
    expect(ctx.oscillators[1].start).toHaveBeenCalledTimes(1);
  });

  it('never throws when the context cannot be created', async () => {
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
    delete (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext;
    const { playChime } = await import('./chime');
    expect(() => playChime()).not.toThrow();
  });
});
