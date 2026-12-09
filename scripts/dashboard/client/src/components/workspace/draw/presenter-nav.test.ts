import { describe, it, expect } from 'vitest';
import { clampIndex, nextIndex, prevIndex, atStart, atEnd, keyToAction } from './presenter-nav';

describe('presenter-nav index math', () => {
  it('clampIndex bounds within [0, total-1] and handles empty', () => {
    expect(clampIndex(-3, 5)).toBe(0);
    expect(clampIndex(9, 5)).toBe(4);
    expect(clampIndex(2, 5)).toBe(2);
    expect(clampIndex(3, 0)).toBe(0);
  });

  it('nextIndex / prevIndex clamp at the ends (no wrap)', () => {
    expect(nextIndex(0, 3)).toBe(1);
    expect(nextIndex(2, 3)).toBe(2);
    expect(prevIndex(2, 3)).toBe(1);
    expect(prevIndex(0, 3)).toBe(0);
  });

  it('atStart / atEnd', () => {
    expect(atStart(0)).toBe(true);
    expect(atStart(1)).toBe(false);
    expect(atEnd(2, 3)).toBe(true);
    expect(atEnd(1, 3)).toBe(false);
    expect(atEnd(0, 1)).toBe(true);
  });
});

describe('keyToAction', () => {
  it('maps forward keys to next', () => {
    for (const k of ['ArrowRight', ' ', 'Spacebar', 'PageDown']) expect(keyToAction(k)).toBe('next');
  });
  it('maps backward keys to prev', () => {
    for (const k of ['ArrowLeft', 'PageUp']) expect(keyToAction(k)).toBe('prev');
  });
  it('maps Escape to exit', () => {
    expect(keyToAction('Escape')).toBe('exit');
  });
  it('returns null for unrelated keys', () => {
    for (const k of ['a', 'Enter', 'Shift', 'ArrowUp']) expect(keyToAction(k)).toBeNull();
  });
});
