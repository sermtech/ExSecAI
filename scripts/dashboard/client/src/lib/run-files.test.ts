import { describe, it, expect } from 'vitest';

import { classifyRunFile, MAX_INLINE_BYTES } from './run-files';

describe('classifyRunFile', () => {
  it('opens html in a tab, whatever its size', () => {
    expect(classifyRunFile('work/index.html', 10)).toBe('html');
    expect(classifyRunFile('work/games/a.HTM', MAX_INLINE_BYTES * 50)).toBe('html');
  });

  it('shows text inline up to the cap and no further', () => {
    expect(classifyRunFile('work/notes.md', MAX_INLINE_BYTES)).toBe('inline');
    expect(classifyRunFile('work/notes.md', MAX_INLINE_BYTES + 1)).toBe('too-large');
    expect(classifyRunFile('work/out.JSON', 0)).toBe('inline');
  });

  it('decides text by the one file-kind table, not a list of its own', () => {
    expect(classifyRunFile('work/main.go', 5)).toBe('inline');
    expect(classifyRunFile('work/clip.mp4', 5)).toBe('link');
  });

  it('offers a link only for binaries and for names with no real extension', () => {
    expect(classifyRunFile('work/shot.png', 5)).toBe('link');
    expect(classifyRunFile('work/Makefile', 5)).toBe('link');
    expect(classifyRunFile('work/.gitignore', 5)).toBe('link');
  });
});
