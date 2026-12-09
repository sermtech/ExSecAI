import { describe, it, expect } from 'vitest';
import { pickPromptSuggestions } from './prompt-suggestions';
import type { Prompt } from './types';

const p = (id: string, variables: string[] = []): Prompt =>
  ({ id, title: `T${id}`, text: `body ${id}`, folder: '', tags: [], variables, createdAt: '', updatedAt: '' });

/** A seeded linear congruential rng, so a pick is reproducible. */
function seeded(seed: number) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
}

describe('pickPromptSuggestions', () => {
  it('never offers a prompt with {{variables}}', () => {
    const pool = [p('a', ['name']), p('b'), p('c', ['x', 'y']), p('d')];
    for (let i = 0; i < 20; i++) {
      const ids = pickPromptSuggestions(pool, 3, seeded(i)).map((x) => x.id);
      expect(ids.sort()).toEqual(['b', 'd']);
    }
  });

  it('returns min(n, eligible), with no duplicates', () => {
    const pool = Array.from({ length: 10 }, (_, i) => p(String(i)));
    const picked = pickPromptSuggestions(pool, 3, seeded(7));
    expect(picked).toHaveLength(3);
    expect(new Set(picked.map((x) => x.id)).size).toBe(3);
    expect(pickPromptSuggestions(pool.slice(0, 2), 3, seeded(7))).toHaveLength(2);
  });

  it('is deterministic for a given rng, and different seeds can differ', () => {
    const pool = Array.from({ length: 30 }, (_, i) => p(String(i)));
    const a = pickPromptSuggestions(pool, 3, seeded(1)).map((x) => x.id);
    expect(pickPromptSuggestions(pool, 3, seeded(1)).map((x) => x.id)).toEqual(a);
    const seen = new Set(Array.from({ length: 10 }, (_, i) => pickPromptSuggestions(pool, 3, seeded(i + 100)).map((x) => x.id).join()));
    expect(seen.size).toBeGreaterThan(1);
  });

  it('can pick every eligible prompt, not only the first few', () => {
    const pool = Array.from({ length: 12 }, (_, i) => p(String(i)));
    const hit = new Set<string>();
    for (let i = 0; i < 200; i++) pickPromptSuggestions(pool, 3, seeded(i)).forEach((x) => hit.add(x.id));
    expect(hit.size).toBe(12);
  });

  it('empty input gives []', () => {
    expect(pickPromptSuggestions([], 3)).toEqual([]);
  });

  it('does not reorder or mutate the caller array', () => {
    const pool = [p('a'), p('b'), p('c'), p('d')];
    const before = pool.map((x) => x.id);
    pickPromptSuggestions(pool, 2, seeded(3));
    expect(pool.map((x) => x.id)).toEqual(before);
  });
});
