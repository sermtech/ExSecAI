import { describe, it, expect } from 'vitest';
import {
  SCOPES, plural, chipLabel, scopePreview,
  type Selection,
} from './logic';

const base: Selection = {
  id: 'x', kind: 'paragraph', label: 'Intro paragraph', scope: 'element', classCount: 4,
};

describe('SCOPES', () => {
  it('lists the five scopes in order with labels and hints', () => {
    expect(SCOPES.map((s) => s[0])).toEqual(['element', 'class', 'block', 'lesson', 'course']);
    expect(SCOPES[1]).toEqual(['class', 'Class', 'all like this']);
  });
});

describe('plural', () => {
  it('uses the curated map where present', () => {
    expect(plural('quiz')).toBe('quizzes');
    expect(plural('keyterms')).toBe('key-term blocks');
  });
  it('falls back to +s for unknown kinds', () => {
    expect(plural('gizmo')).toBe('gizmos');
  });
});

describe('chipLabel', () => {
  it('element scope shows the element label', () => {
    expect(chipLabel(base)).toBe('Intro paragraph');
  });
  it('class scope aggregates with a count', () => {
    expect(chipLabel({ ...base, scope: 'class', classCount: 4 })).toBe('All paragraphs (4)');
  });
  it('block scope names the section, else falls back to the label', () => {
    expect(chipLabel({ ...base, scope: 'block', blockTitle: 'How it works' })).toBe('Section: How it works');
    expect(chipLabel({ ...base, scope: 'block' })).toBe('Intro paragraph');
  });
  it('lesson and course scopes are whole-unit labels', () => {
    expect(chipLabel({ ...base, scope: 'lesson' })).toBe('Whole lesson');
    expect(chipLabel({ ...base, scope: 'course' })).toBe('Whole course');
  });
});

describe('scopePreview', () => {
  it('describes the blast radius per scope', () => {
    expect(scopePreview({ ...base, scope: 'element' })).toBe('1 element');
    expect(scopePreview({ ...base, scope: 'class', classCount: 4 })).toBe('4 matching elements');
    expect(scopePreview({ ...base, scope: 'block', blockTitle: 'The payoff' })).toBe('"The payoff" section');
    expect(scopePreview({ ...base, scope: 'block' })).toBe('1 element');
    expect(scopePreview({ ...base, scope: 'lesson' })).toBe('Entire lesson');
    expect(scopePreview({ ...base, scope: 'course' })).toBe('All lessons in course');
  });
});

