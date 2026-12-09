import { describe, it, expect } from 'vitest';
import { listFrames } from './frames';

const frame = (over: Record<string, unknown>) => ({ type: 'frame', id: 'f', x: 0, y: 0, width: 100, height: 100, ...over });

describe('listFrames', () => {
  it('keeps only non-deleted frame elements', () => {
    const els = [
      frame({ id: 'a', name: 'A' }),
      { type: 'rectangle', id: 'r', x: 0, y: 0, width: 10, height: 10 },
      frame({ id: 'gone', name: 'Z', isDeleted: true }),
    ];
    expect(listFrames(els).map((f) => f.id)).toEqual(['a']);
  });

  it('orders named frames by natural name compare (numeric-aware)', () => {
    const els = [
      frame({ id: '3', name: '3-end', y: 5 }),
      frame({ id: '1', name: '1-intro', y: 900 }),
      frame({ id: '2', name: '2-body', y: 50 }),
      frame({ id: '10', name: '10-last', y: 1 }),
    ];
    expect(listFrames(els).map((f) => f.name)).toEqual(['1-intro', '2-body', '3-end', '10-last']);
  });

  it('sorts unnamed frames AFTER named ones, by y then x', () => {
    const els = [
      frame({ id: 'u2', name: '', y: 200, x: 0 }),
      frame({ id: 'named', name: 'Alpha', y: 999 }),
      frame({ id: 'u1', name: undefined, y: 100, x: 50 }),
      frame({ id: 'u3', name: '', y: 100, x: 10 }),
    ];
    expect(listFrames(els).map((f) => f.id)).toEqual(['named', 'u3', 'u1', 'u2']);
  });

  it('returns [] for undefined / empty / no-frame inputs', () => {
    expect(listFrames(undefined)).toEqual([]);
    expect(listFrames([])).toEqual([]);
    expect(listFrames([{ type: 'ellipse', id: 'e', x: 0, y: 0, width: 1, height: 1 }])).toEqual([]);
  });

  it('projects only the fields we rely on', () => {
    const [s] = listFrames([frame({ id: 'a', name: 'A', x: 5, y: 6, width: 7, height: 8, extra: 'ignored' })]);
    expect(s).toEqual({ id: 'a', name: 'A', x: 5, y: 6, width: 7, height: 8 });
  });
});
