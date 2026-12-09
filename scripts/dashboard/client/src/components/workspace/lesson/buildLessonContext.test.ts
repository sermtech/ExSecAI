import { describe, it, expect } from 'vitest';
import { buildLessonGrounding, groundLessonPrompt } from './buildLessonContext';
import type { Lesson } from '../../../lib/types/lesson';

const mk = (id = 'ls-1'): Lesson => ({
  schemaVersion: 'lesson/v1', id, courseId: 'lc-1', title: 'Neuro', status: 'in_progress',
  blocks: [], createdAt: '', updatedAt: '',
});

describe('buildLessonGrounding', () => {
  it('names the JSON lesson file (relative to the workspace) and warns off HTML', () => {
    const g = buildLessonGrounding(mk('ls-abc'));
    expect(g).toContain('.exsecai/lessons/lessons/ls-abc.json');
    expect(g).toMatch(/do not edit html/i);
  });
});

describe('groundLessonPrompt', () => {
  const g = 'GROUNDING for .exsecai/lessons/lessons/ls-1.json';

  it('prepends the grounding to a plain message', () => {
    expect(groundLessonPrompt('add a quiz', g)).toBe(`${g}\n\nadd a quiz`);
  });

  it('does not double-ground a message that already carries the lesson path (Ask agent)', () => {
    const t = 'Edit .exsecai/lessons/lessons/ls-1.json ... My change: add a quiz';
    expect(groundLessonPrompt(t, g)).toBe(t);
  });

  it('is a no-op when there is no grounding', () => {
    expect(groundLessonPrompt('hi', undefined)).toBe('hi');
  });
});
