import { describe, it, expect } from 'vitest';

import { cellText, schemaOf, tableOf } from './value-schema';

const keys = (v: unknown) => schemaOf(v).rows.map((r) => `${r.segments.join('/')}:${r.type}`);

describe('schemaOf', () => {
  it('lists the root and each field with its type, depth first', () => {
    expect(keys({ from: 'a', n: 2, ok: true, none: null })).toEqual([
      ':object', 'from:string', 'n:number', 'ok:boolean', 'none:null',
    ]);
  });

  it('describes an array by its first element only and counts the rest', () => {
    const { rows } = schemaOf({ mails: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    const arr = rows.find((r) => r.key === 'mails')!;
    expect(arr.type).toBe('array');
    expect(arr.count).toBe(3);
    expect(rows.map((r) => r.segments)).toEqual([[], ['mails'], ['mails', 0], ['mails', 0, 'id']]);
    expect(rows.find((r) => r.key === '[0]')!.depth).toBe(2);
  });

  it('reads snapshot markers as what they stand for, and does not descend into them', () => {
    const { rows } = schemaOf({
      m: { $type: 'Map', entries: [['a', 1]] },
      s: { $type: 'Set', values: [1, 2] },
      e: { $type: 'Error', name: 'Error', message: 'boom', stack: 'x' },
      d: { $type: 'Date', iso: '2026-01-01' },
      cut: { $truncated: 7 },
      u: { $type: 'undefined' },
    });
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(by['m']).toMatchObject({ type: 'Map', count: 1 });
    expect(by['s']).toMatchObject({ type: 'Set', count: 2 });
    expect(by['e']).toMatchObject({ type: 'Error', sample: 'boom' });
    expect(by['d']).toMatchObject({ type: 'Date', sample: '2026-01-01' });
    expect(by['cut']).toMatchObject({ type: 'truncated', sample: '7 more dropped' });
    expect(by['u']!.type).toBe('undefined');
    // No row for a Map entry, an Error message or a marker key.
    expect(rows).toHaveLength(7);
  });

  it('ignores the $truncatedKeys marker as a key', () => {
    expect(keys({ a: 1, $truncatedKeys: 40 })).toEqual([':object', 'a:number']);
  });

  it('marks a key that cannot be written and does not descend under it', () => {
    const { rows } = schemaOf({ 'has space': { inner: 1 }, '2nd': 1, good: 1 });
    expect(rows.find((r) => r.key === 'has space')!.writable).toBe(false);
    expect(rows.find((r) => r.key === '2nd')!.writable).toBe(false);
    expect(rows.find((r) => r.key === 'good')!.writable).toBe(true);
    expect(rows.some((r) => r.key === 'inner')).toBe(false);
  });

  it('caps rows and depth and says it was cut', () => {
    const wide = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`k${i}`, i]));
    const r = schemaOf(wide);
    expect(r.rows).toHaveLength(300);
    expect(r.truncated).toBe(true);
    const deep = schemaOf({ a: { b: { c: { d: 1 } } } }, { maxDepth: 2 });
    expect(deep.truncated).toBe(true);
    expect(deep.rows.map((x) => x.key)).toEqual(['(value)', 'a', 'b']);
  });

  it('survives a 2 MB string without copying it into the row', () => {
    const { rows } = schemaOf({ body: 'x'.repeat(2 * 1024 * 1024) });
    expect(rows[1]!.sample!.length).toBeLessThan(80);
  });

  it('a scalar root is one row', () => {
    expect(keys('hi')).toEqual([':string']);
  });
});

describe('tableOf', () => {
  it('is null for anything but an array holding a record', () => {
    expect(tableOf({ a: 1 })).toBeNull();
    expect(tableOf([])).toBeNull();
    expect(tableOf([1, 2])).toBeNull();
    expect(tableOf([{ $type: 'Map', entries: [] }])).toBeNull();
  });

  it('takes the union of keys in first-seen order and keeps each element index', () => {
    const t = tableOf([{ a: 1 }, 'skip', { b: 2, a: 3 }])!;
    expect(t.columns).toEqual(['a', 'b']);
    expect(t.rows.map((r) => r.index)).toEqual([0, 2]);
    expect(t.total).toBe(3);
  });

  it('shows the first 50 rows and says how many there are', () => {
    const t = tableOf(Array.from({ length: 80 }, (_, i) => ({ i })))!;
    expect(t.rows).toHaveLength(50);
    expect(t.total).toBe(80);
  });

  it('caps columns and says so', () => {
    const t = tableOf([Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`c${i}`, i]))])!;
    expect(t.columns).toHaveLength(30);
    expect(t.columnsTruncated).toBe(true);
  });
});

describe('cellText', () => {
  it('is compact for containers and reads markers', () => {
    expect(cellText([1, 2])).toBe('[2 items]');
    expect(cellText({ a: 1 })).toBe('{1 key}');
    expect(cellText('a\nb')).toBe('a b');
    expect(cellText({ $type: 'Map', entries: [] })).toBe('Map (0)');
  });
});
