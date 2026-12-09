import { describe, it, expect } from 'vitest';
import { sceneSignature } from './scene-signature';

describe('sceneSignature (CODE-22)', () => {
  it('is the same for an empty scene however it arrives', () => {
    expect(sceneSignature([])).toBe(sceneSignature(undefined));
  });

  it('changes when an element is added, edited or deleted', () => {
    const a = [{ id: 'r1', version: 1, isDeleted: false }];
    expect(sceneSignature(a)).not.toBe(sceneSignature([]));
    expect(sceneSignature([{ id: 'r1', version: 2, isDeleted: false }])).not.toBe(sceneSignature(a));
    expect(sceneSignature([{ id: 'r1', version: 2, isDeleted: true }])).toBe(sceneSignature([]));
  });

  it('ignores order, so a re-sort is not an edit', () => {
    const x = { id: 'a', version: 1 };
    const y = { id: 'b', version: 3 };
    expect(sceneSignature([x, y])).toBe(sceneSignature([y, x]));
  });
});
