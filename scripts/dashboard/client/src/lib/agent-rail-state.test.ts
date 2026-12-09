import { describe, it, expect } from 'vitest';
import {
  RAIL_MIN_WIDTH,
  RAIL_MAX_WIDTH,
  RAIL_DEFAULT_WIDTH,
  clampRailWidth,
  loadRailOpen,
  saveRailOpen,
  loadRailWidth,
  saveRailWidth,
  type RailStore,
} from './agent-rail-state';

// In-memory Storage stand-in (the client test runner has no jsdom/localStorage).
function makeStore(seed: Record<string, string> = {}): RailStore & { _data: Record<string, string> } {
  const data: Record<string, string> = { ...seed };
  return {
    _data: data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => { data[k] = v; },
  };
}

describe('clampRailWidth', () => {
  it('keeps in-range widths unchanged (rounded)', () => {
    expect(clampRailWidth(264)).toBe(264);
    expect(clampRailWidth(300.6)).toBe(301);
  });
  it('clamps below the minimum and above the maximum', () => {
    expect(clampRailWidth(10)).toBe(RAIL_MIN_WIDTH);
    expect(clampRailWidth(9999)).toBe(RAIL_MAX_WIDTH);
  });
  it('falls back to the default for non-finite input', () => {
    expect(clampRailWidth(NaN)).toBe(RAIL_DEFAULT_WIDTH);
    expect(clampRailWidth(Infinity)).toBe(RAIL_DEFAULT_WIDTH);
  });
});

describe('loadRailOpen', () => {
  it('returns the fallback when nothing is persisted', () => {
    expect(loadRailOpen(makeStore(), true)).toBe(true);
    expect(loadRailOpen(makeStore(), false)).toBe(false);
  });
  it('reads a persisted boolean string', () => {
    expect(loadRailOpen(makeStore({ 'agent.rail.open': 'false' }), true)).toBe(false);
    expect(loadRailOpen(makeStore({ 'agent.rail.open': 'true' }), false)).toBe(true);
  });
  it('uses the fallback when the store is null (SSR/no localStorage)', () => {
    expect(loadRailOpen(null, true)).toBe(true);
  });
});

describe('saveRailOpen', () => {
  it('persists the boolean as a string', () => {
    const s = makeStore();
    saveRailOpen(s, false);
    expect(s._data['agent.rail.open']).toBe('false');
    saveRailOpen(s, true);
    expect(s._data['agent.rail.open']).toBe('true');
  });
  it('is a no-op when the store is null', () => {
    expect(() => saveRailOpen(null, true)).not.toThrow();
  });
});

describe('loadRailWidth', () => {
  it('returns the default when nothing is persisted', () => {
    expect(loadRailWidth(makeStore())).toBe(RAIL_DEFAULT_WIDTH);
  });
  it('reads and clamps a persisted width', () => {
    expect(loadRailWidth(makeStore({ 'agent.rail.width': '320' }))).toBe(320);
    expect(loadRailWidth(makeStore({ 'agent.rail.width': '99999' }))).toBe(RAIL_MAX_WIDTH);
  });
  it('returns the default for a garbage persisted value', () => {
    expect(loadRailWidth(makeStore({ 'agent.rail.width': 'banana' }))).toBe(RAIL_DEFAULT_WIDTH);
  });
});

describe('saveRailWidth', () => {
  it('persists the clamped width', () => {
    const s = makeStore();
    saveRailWidth(s, 5);
    expect(s._data['agent.rail.width']).toBe(String(RAIL_MIN_WIDTH));
    saveRailWidth(s, 333);
    expect(s._data['agent.rail.width']).toBe('333');
  });
});
