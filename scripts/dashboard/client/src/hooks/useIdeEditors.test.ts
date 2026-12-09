// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useIdeEditors, MAX_EDITOR_GROUPS } from './useIdeEditors';
import { leaves } from '../lib/split-tree';
import type { OpenFile } from '../lib/types';

const file = (name: string): OpenFile => ({ path: `src/${name}`, name });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('useIdeEditors', () => {
  it('opens files into the focused group', () => {
    const { result } = renderHook(() => useIdeEditors('ws1'));
    act(() => result.current.openFile(file('a.ts')));
    act(() => result.current.openFile(file('b.ts')));
    expect(leaves(result.current.layout.root)).toHaveLength(1);
    expect(leaves(result.current.layout.root)[0].tabIds).toEqual(['src/a.ts', 'src/b.ts']);
    expect(result.current.activeFilePath).toBe('src/b.ts');
  });

  it('splits by putting the active file in a new group beside it', () => {
    const { result } = renderHook(() => useIdeEditors('ws1'));
    act(() => result.current.openFile(file('a.ts')));
    act(() => result.current.split('row'));
    const groups = leaves(result.current.layout.root);
    expect(groups).toHaveLength(2);
    expect(groups[0].tabIds).toEqual(['src/a.ts']);
    expect(groups[1].tabIds).toEqual(['src/a.ts']);
    // ONE buffer, two views of it.
    expect(result.current.openFiles).toHaveLength(1);
  });

  it('will not split with nothing open, and not past the group cap', () => {
    const { result } = renderHook(() => useIdeEditors('ws1'));
    expect(result.current.canSplit).toBe(false);
    act(() => result.current.split('row'));
    expect(leaves(result.current.layout.root)).toHaveLength(1);

    act(() => result.current.openFile(file('a.ts')));
    for (let i = 0; i < MAX_EDITOR_GROUPS + 2; i++) act(() => result.current.split('row'));
    expect(leaves(result.current.layout.root)).toHaveLength(MAX_EDITOR_GROUPS);
    expect(result.current.canSplit).toBe(false);
  });

  it('closing in one group leaves the file open in the other, buffer intact', () => {
    const { result } = renderHook(() => useIdeEditors('ws1'));
    act(() => result.current.openFile(file('a.ts')));
    act(() => result.current.split('row'));
    const [first, second] = leaves(result.current.layout.root).map(l => l.id);

    act(() => result.current.closeInGroup(second, 'src/a.ts'));
    expect(leaves(result.current.layout.root)).toHaveLength(1);
    expect(leaves(result.current.layout.root)[0].id).toBe(first);
    expect(result.current.openFiles.map(f => f.path)).toEqual(['src/a.ts']);
  });

  it('closing the LAST view of a file drops its buffer too', () => {
    const { result } = renderHook(() => useIdeEditors('ws1'));
    act(() => result.current.openFile(file('a.ts')));
    act(() => result.current.openFile(file('b.ts')));
    const leaf = result.current.layout.focusedLeafId;

    act(() => result.current.closeInGroup(leaf, 'src/a.ts'));
    expect(result.current.openFiles.map(f => f.path)).toEqual(['src/b.ts']);
  });

  it('edits made in one group are seen by the other -- one buffer, two views', () => {
    const { result } = renderHook(() => useIdeEditors('ws1'));
    act(() => result.current.openFile(file('a.ts')));
    act(() => result.current.split('row'));
    act(() => result.current.updateFile('src/a.ts', { content: 'edited', isDirty: true }));

    const groups = leaves(result.current.layout.root);
    for (const g of groups) {
      const seen = result.current.filesFor(g);
      expect(seen[0].content).toBe('edited');
      expect(seen[0].isDirty).toBe(true);
    }
  });

  it('reports the focused group active file, which is what the status bar shows', () => {
    const { result } = renderHook(() => useIdeEditors('ws1'));
    act(() => result.current.openFile(file('a.ts')));
    act(() => result.current.split('row'));
    act(() => result.current.openFile(file('b.ts')));       // into the new group
    expect(result.current.activeFilePath).toBe('src/b.ts');

    const [first] = leaves(result.current.layout.root).map(l => l.id);
    act(() => result.current.focusGroup(first));
    expect(result.current.activeFilePath).toBe('src/a.ts');
  });

  it('revealing a file activates it where it already is, rather than opening a copy', () => {
    const { result } = renderHook(() => useIdeEditors('ws1'));
    act(() => result.current.openFile(file('a.ts')));
    act(() => result.current.split('row'));
    act(() => result.current.openFile(file('b.ts')));
    const [first] = leaves(result.current.layout.root).map(l => l.id);

    act(() => result.current.revealPath('src/a.ts'));
    expect(result.current.layout.focusedLeafId).toBe(first);
    expect(result.current.activeFilePath).toBe('src/a.ts');
    expect(leaves(result.current.layout.root).map(l => l.tabIds)).toEqual([['src/a.ts'], ['src/a.ts', 'src/b.ts']]);
  });

  it('closing from the OPEN EDITORS list removes the file from every group', () => {
    const { result } = renderHook(() => useIdeEditors('ws1'));
    act(() => result.current.openFile(file('a.ts')));
    act(() => result.current.split('row'));
    expect(leaves(result.current.layout.root)).toHaveLength(2);

    act(() => result.current.closeEverywhere('src/a.ts'));
    // No group may keep a tab for a file that no longer exists.
    expect(leaves(result.current.layout.root)).toHaveLength(1);
    expect(leaves(result.current.layout.root)[0].tabIds).toEqual([]);
    expect(result.current.openFiles).toHaveLength(0);
  });

  it('remembers the arrangement across a reload, per workspace', () => {
    const first = renderHook(() => useIdeEditors('ws1'));
    act(() => first.result.current.openFile(file('a.ts')));
    act(() => first.result.current.split('column'));
    first.unmount();

    const second = renderHook(() => useIdeEditors('ws1'));
    expect(leaves(second.result.current.layout.root)).toHaveLength(2);
    expect(second.result.current.layout.root.kind === 'split'
      && second.result.current.layout.root.orientation).toBe('column');

    const other = renderHook(() => useIdeEditors('ws2'));
    expect(leaves(other.result.current.layout.root)).toHaveLength(1);
  });

  it('drops a stored arrangement that names files no longer open', () => {
    localStorage.setItem('files.openTabs.ws:ws1', JSON.stringify({
      tabs: [{ path: 'src/a.ts', name: 'a.ts', viewType: 'text' }], activePath: 'src/a.ts', version: 1,
    }));
    localStorage.setItem('ide.editors.ws1', JSON.stringify({
      root: {
        kind: 'split', id: 'S1', orientation: 'row', children: [
          { kind: 'leaf', id: 'L1', tabIds: ['src/a.ts'], activeTabId: 'src/a.ts' },
          { kind: 'leaf', id: 'L2', tabIds: ['src/gone.ts'], activeTabId: 'src/gone.ts' },
        ],
      },
      focusedLeafId: 'L2',
      nextLeafId: 3,
    }));
    const { result } = renderHook(() => useIdeEditors('ws1'));
    expect(leaves(result.current.layout.root)).toHaveLength(1);
    expect(leaves(result.current.layout.root)[0].tabIds).toEqual(['src/a.ts']);
    expect(result.current.activeFilePath).toBe('src/a.ts');
  });

  it('adopts restored tabs that the stored arrangement never mentioned', () => {
    localStorage.setItem('files.openTabs.ws:ws1', JSON.stringify({
      tabs: [
        { path: 'src/a.ts', name: 'a.ts', viewType: 'text' },
        { path: 'src/b.ts', name: 'b.ts', viewType: 'text' },
      ],
      activePath: 'src/b.ts',
      version: 1,
    }));
    const { result } = renderHook(() => useIdeEditors('ws1'));
    expect(leaves(result.current.layout.root)[0].tabIds).toEqual(['src/a.ts', 'src/b.ts']);
  });
});
