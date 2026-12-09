import { describe, it, expect } from 'vitest';
import { validateLessonEdit, blocksChanged } from './lessonEditSafety';
import type { Block } from '../../../lib/types/lesson';

const p = (id: string, text: string): Block => ({ id, kind: 'paragraph', text });

describe('validateLessonEdit', () => {
  it('accepts an in-place field edit (same ids, same order)', () => {
    const before = [p('b-1', 'a'), p('b-2', 'b')];
    const after = [p('b-1', 'A EDITED'), p('b-2', 'b')];
    expect(validateLessonEdit(before, after).ok).toBe(true);
  });

  it('accepts an appended block (new id at the end)', () => {
    const before = [p('b-1', 'a')];
    const after = [p('b-1', 'a'), p('b-9', 'new')];
    expect(validateLessonEdit(before, after).ok).toBe(true);
  });

  it('accepts a block inserted between existing ones (existing order preserved)', () => {
    const before = [p('b-1', 'a'), p('b-2', 'b')];
    const after = [p('b-1', 'a'), p('b-9', 'mid'), p('b-2', 'b')];
    expect(validateLessonEdit(before, after).ok).toBe(true);
  });

  it('rejects a deleted block', () => {
    const before = [p('b-1', 'a'), p('b-2', 'b')];
    const after = [p('b-1', 'a')];
    const v = validateLessonEdit(before, after);
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/b-2.*deleted/);
  });

  it('rejects reordered existing blocks', () => {
    const before = [p('b-1', 'a'), p('b-2', 'b')];
    const after = [p('b-2', 'b'), p('b-1', 'a')];
    const v = validateLessonEdit(before, after);
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/reorder/);
  });
});

describe('blocksChanged', () => {
  it('is false for identical blocks and true after an edit', () => {
    const before = [p('b-1', 'a')];
    expect(blocksChanged(before, [p('b-1', 'a')])).toBe(false);
    expect(blocksChanged(before, [p('b-1', 'a2')])).toBe(true);
  });
});
