import { describe, it, expect } from 'vitest';
import { toggleSelection, extendSelection, type MultiSelectRow } from './multi-select';

const rows: MultiSelectRow[] = [
  { path: 'd/sub', type: 'directory' },
  { path: 'd/a.txt', type: 'file' },
  { path: 'd/b.txt', type: 'file' },
  { path: 'd/c.txt', type: 'file' },
];

describe('toggleSelection', () => {
  it('starts a selection from nothing', () => {
    expect(toggleSelection(null, 'd', rows, 1)).toEqual({ dirPath: 'd', paths: ['d/a.txt'], anchor: 1 });
  });

  it('adds a second file and keeps list order', () => {
    const one = toggleSelection(null, 'd', rows, 3);
    expect(toggleSelection(one, 'd', rows, 1)?.paths).toEqual(['d/c.txt', 'd/a.txt']);
  });

  it('removes an already-selected file', () => {
    const a = toggleSelection(null, 'd', rows, 1);
    const ab = toggleSelection(a, 'd', rows, 2);
    expect(toggleSelection(ab, 'd', rows, 1)?.paths).toEqual(['d/b.txt']);
  });

  it('clears the selection entirely when the last file is toggled off', () => {
    const one = toggleSelection(null, 'd', rows, 1);
    expect(toggleSelection(one, 'd', rows, 1)).toBeNull();
  });

  it('ignores directory rows -- they are navigation, not selection', () => {
    expect(toggleSelection(null, 'd', rows, 0)).toBeNull();
    const one = toggleSelection(null, 'd', rows, 1);
    expect(toggleSelection(one, 'd', rows, 0)).toBe(one);
  });

  it('ignores an out-of-range index', () => {
    expect(toggleSelection(null, 'd', rows, 9)).toBeNull();
  });

  it('restarts when the click lands in a different column', () => {
    const one = toggleSelection(null, 'd', rows, 1);
    const other: MultiSelectRow[] = [{ path: 'e/z.txt', type: 'file' }];
    expect(toggleSelection(one, 'e', other, 0)).toEqual({ dirPath: 'e', paths: ['e/z.txt'], anchor: 0 });
  });
});

describe('extendSelection', () => {
  it('selects the range from the anchor downward, skipping directories', () => {
    const anchor = toggleSelection(null, 'd', rows, 1);
    expect(extendSelection(anchor, 'd', rows, 3)).toEqual({
      dirPath: 'd', paths: ['d/a.txt', 'd/b.txt', 'd/c.txt'], anchor: 1,
    });
  });

  it('selects the range upward too, keeping the anchor', () => {
    const anchor = toggleSelection(null, 'd', rows, 3);
    expect(extendSelection(anchor, 'd', rows, 1)).toEqual({
      dirPath: 'd', paths: ['d/a.txt', 'd/b.txt', 'd/c.txt'], anchor: 3,
    });
  });

  it('replaces rather than accumulates, so a second shift-click shrinks the range', () => {
    const anchor = toggleSelection(null, 'd', rows, 1);
    const wide = extendSelection(anchor, 'd', rows, 3);
    expect(extendSelection(wide, 'd', rows, 2)?.paths).toEqual(['d/a.txt', 'd/b.txt']);
  });

  it('selects just the clicked file when there is no anchor yet', () => {
    expect(extendSelection(null, 'd', rows, 2)).toEqual({ dirPath: 'd', paths: ['d/b.txt'], anchor: 2 });
  });

  it('drops a stale anchor from another column', () => {
    const elsewhere = toggleSelection(null, 'e', [{ path: 'e/z.txt', type: 'file' }], 0);
    expect(extendSelection(elsewhere, 'd', rows, 2)).toEqual({ dirPath: 'd', paths: ['d/b.txt'], anchor: 2 });
  });

  it('ignores directory rows', () => {
    const anchor = toggleSelection(null, 'd', rows, 1);
    expect(extendSelection(anchor, 'd', rows, 0)).toBe(anchor);
  });
});
