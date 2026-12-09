import { describe, it, expect } from 'vitest';
import {
  freshSplitState, leaves, leafWithTab, splitLeaf, addTab, removeTab,
  removeTabEverywhere, setActive, focusLeaf, moveTab, allTabIds, syncTabs,
  isValidSplitState, arrangeInGrid, type SplitState,
} from './split-tree';

const ids = (s: SplitState<number>) => leaves(s.root).map(l => l.tabIds);

describe('freshSplitState', () => {
  it('is one leaf holding every tab, focused, with the first active', () => {
    const s = freshSplitState([1, 2, 3]);
    expect(leaves(s.root)).toHaveLength(1);
    expect(leaves(s.root)[0].tabIds).toEqual([1, 2, 3]);
    expect(s.focusedLeafId).toBe(leaves(s.root)[0].id);
    expect(leaves(s.root)[0].activeTabId).toBe(1);
  });

  it('tolerates starting empty', () => {
    const s = freshSplitState<number>([]);
    expect(leaves(s.root)).toHaveLength(1);
    expect(leaves(s.root)[0].activeTabId).toBeNull();
  });
});

describe('splitLeaf', () => {
  it('puts a new leaf beside the one it split, and focuses it', () => {
    const s0 = freshSplitState([1, 2]);
    const s1 = splitLeaf(s0, s0.focusedLeafId, 'row', [3]);
    expect(ids(s1)).toEqual([[1, 2], [3]]);
    expect(s1.root.kind).toBe('split');
    expect(s1.root.kind === 'split' && s1.root.orientation).toBe('row');
    expect(s1.focusedLeafId).toBe(leaves(s1.root)[1].id);
    expect(leaves(s1.root)[1].activeTabId).toBe(3);
  });

  it('keeps the tree flat when splitting the same way again', () => {
    let s = freshSplitState([1]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [2]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [3]);
    expect(ids(s)).toEqual([[1], [2], [3]]);
    expect(s.root.kind === 'split' && s.root.children).toHaveLength(3);
  });

  it('nests when splitting the other way', () => {
    let s = freshSplitState([1]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [2]);
    s = splitLeaf(s, s.focusedLeafId, 'column', [3]);
    expect(ids(s)).toEqual([[1], [2], [3]]);
    const root = s.root;
    expect(root.kind === 'split' && root.orientation).toBe('row');
    expect(root.kind === 'split' && root.children[1].kind).toBe('split');
  });

  it('gives every leaf its own id, even after leaves come and go', () => {
    let s = freshSplitState([1]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [2]);
    const secondId = s.focusedLeafId;
    s = removeTab(s, secondId, 2);
    s = splitLeaf(s, s.focusedLeafId, 'row', [3]);
    expect(s.focusedLeafId).not.toBe(secondId);
    const all = leaves(s.root).map(l => l.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it('refuses to split a leaf that does not exist', () => {
    const s = freshSplitState([1]);
    expect(splitLeaf(s, 'nope', 'row', [2])).toBe(s);
  });
});

describe('leafWithTab', () => {
  it('finds which group a tab is sitting in, and nothing for a stranger', () => {
    let s = freshSplitState([1, 2]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [3]);
    expect(leafWithTab(s, 3)?.id).toBe(leaves(s.root)[1].id);
    expect(leafWithTab(s, 1)?.id).toBe(leaves(s.root)[0].id);
    expect(leafWithTab(s, 99)).toBeNull();
  });
});

describe('addTab / setActive / focusLeaf', () => {
  it('adds to the named leaf and makes it active', () => {
    let s = freshSplitState([1]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [2]);
    const first = leaves(s.root)[0].id;
    s = addTab(s, first, 9);
    expect(ids(s)).toEqual([[1, 9], [2]]);
    expect(leaves(s.root)[0].activeTabId).toBe(9);
  });

  it('activating a tab also focuses its leaf', () => {
    let s = freshSplitState([1, 2]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [3]);
    const first = leaves(s.root)[0].id;
    s = setActive(s, first, 2);
    expect(s.focusedLeafId).toBe(first);
    expect(leaves(s.root)[0].activeTabId).toBe(2);
  });

  it('ignores a focus or activation that names something absent', () => {
    const s = freshSplitState([1]);
    expect(focusLeaf(s, 'nope')).toBe(s);
    expect(setActive(s, s.focusedLeafId, 42)).toBe(s);
  });
});

describe('removeTab', () => {
  it('hands active to the tab that takes its place', () => {
    let s = freshSplitState([1, 2, 3]);
    s = setActive(s, s.focusedLeafId, 2);
    s = removeTab(s, s.focusedLeafId, 2);
    expect(leaves(s.root)[0].tabIds).toEqual([1, 3]);
    expect(leaves(s.root)[0].activeTabId).toBe(3);
  });

  it('prunes a leaf that loses its last tab and collapses the branch', () => {
    let s = freshSplitState([1]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [2]);
    s = removeTab(s, s.focusedLeafId, 2);
    expect(ids(s)).toEqual([[1]]);
    expect(s.root.kind).toBe('leaf');
    expect(s.focusedLeafId).toBe(leaves(s.root)[0].id);
  });

  it('leaves a branch of three intact when one leaf goes', () => {
    let s = freshSplitState([1]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [2]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [3]);
    s = removeTab(s, leaves(s.root)[1].id, 2);
    expect(ids(s)).toEqual([[1], [3]]);
    expect(s.root.kind === 'split' && s.root.children).toHaveLength(2);
  });

  it('never leaves the tree with no leaf at all', () => {
    let s = freshSplitState([1]);
    s = removeTab(s, s.focusedLeafId, 1);
    expect(leaves(s.root)).toHaveLength(1);
    expect(leaves(s.root)[0].tabIds).toEqual([]);
    expect(leaves(s.root)[0].activeTabId).toBeNull();
  });

  it('only touches the leaf it was told to', () => {
    let s = freshSplitState([1]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [1]);   // same tab in two leaves
    s = removeTab(s, leaves(s.root)[1].id, 1);
    expect(ids(s)).toEqual([[1]]);
  });
});

describe('the same tab open in two leaves', () => {
  it('is allowed, and removeTabEverywhere is how a real close works', () => {
    let s = freshSplitState(['a', 'b']);
    s = splitLeaf(s, s.focusedLeafId, 'row', ['a']);
    expect(leaves(s.root).map(l => l.tabIds)).toEqual([['a', 'b'], ['a']]);
    s = removeTabEverywhere(s, 'a');
    expect(leaves(s.root).map(l => l.tabIds)).toEqual([['b']]);
  });

  it('removeTabEverywhere prunes every leaf it empties', () => {
    let s = freshSplitState([1]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [1]);
    s = removeTabEverywhere(s, 1);
    expect(leaves(s.root)).toHaveLength(1);
    expect(leaves(s.root)[0].tabIds).toEqual([]);
  });
});

describe('moveTab', () => {
  it('moves a tab between leaves and activates it where it lands', () => {
    let s = freshSplitState([1, 2]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [3]);
    const [a, b] = leaves(s.root).map(l => l.id);
    s = moveTab(s, 2, a, b);
    expect(ids(s)).toEqual([[1], [3, 2]]);
    expect(leaves(s.root)[1].activeTabId).toBe(2);
    expect(s.focusedLeafId).toBe(b);
  });

  it('prunes the source leaf when the last tab leaves it', () => {
    let s = freshSplitState([1]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [2]);
    const [a, b] = leaves(s.root).map(l => l.id);
    s = moveTab(s, 2, b, a);
    expect(ids(s)).toEqual([[1, 2]]);
    expect(s.root.kind).toBe('leaf');
  });

  it('is a no-op when the tab is not in the source leaf', () => {
    let s = freshSplitState([1]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [2]);
    const [a, b] = leaves(s.root).map(l => l.id);
    expect(moveTab(s, 99, a, b)).toBe(s);
  });
});

describe('syncTabs', () => {
  it('drops tabs that no longer exist and adopts ones it has never seen', () => {
    let s = freshSplitState([1, 2]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [3]);
    s = syncTabs(s, [1, 3, 4]);
    expect(allTabIds(s).sort()).toEqual([1, 3, 4]);
    // 4 is adopted by the focused leaf; 2 is gone.
    expect(leaves(s.root).find(l => l.id === s.focusedLeafId)?.tabIds).toContain(4);
  });

  it('prunes a leaf whose tabs all died', () => {
    let s = freshSplitState([1]);
    s = splitLeaf(s, s.focusedLeafId, 'row', [2]);
    s = syncTabs(s, [1]);
    expect(ids(s)).toEqual([[1]]);
  });

  it('changes nothing when the sets already agree', () => {
    const s = freshSplitState([1, 2]);
    expect(syncTabs(s, [1, 2])).toBe(s);
  });
});

describe('isValidSplitState', () => {
  it('accepts what the module itself produces, through a JSON round trip', () => {
    let s = freshSplitState([1, 2]);
    s = splitLeaf(s, s.focusedLeafId, 'column', [3]);
    expect(isValidSplitState(JSON.parse(JSON.stringify(s)))).toBe(true);
  });

  it('rejects junk, a missing focus, and a branch with one child', () => {
    expect(isValidSplitState(null)).toBe(false);
    expect(isValidSplitState({ root: { kind: 'leaf', id: 'L1', tabIds: [], activeTabId: null }, focusedLeafId: 'nope', nextLeafId: 2 })).toBe(false);
    expect(isValidSplitState({
      root: { kind: 'split', id: 'S1', orientation: 'row', children: [{ kind: 'leaf', id: 'L1', tabIds: [], activeTabId: null }] },
      focusedLeafId: 'L1',
      nextLeafId: 2,
    })).toBe(false);
    expect(isValidSplitState({ root: { kind: 'leaf', id: 'L1', tabIds: 'nope', activeTabId: null }, focusedLeafId: 'L1', nextLeafId: 2 })).toBe(false);
  });
});

describe('arrangeInGrid', () => {
  const shape = (n: SplitState<number>['root']): unknown =>
    n.kind === 'leaf' ? n.tabIds : { [n.orientation]: n.children.map(shape) };

  it('one row of one cell is a single leaf holding the cell, first tab active and focused', () => {
    const s = arrangeInGrid(freshSplitState([9]), [[[3, 1, 2]]]);
    expect(shape(s.root)).toEqual([3, 1, 2]);
    expect(leaves(s.root)[0].activeTabId).toBe(3);
    expect(s.focusedLeafId).toBe(leaves(s.root)[0].id);
  });

  it('one row of cells is a row split; several rows are a column split of them; a one-cell row is a bare leaf', () => {
    const base = freshSplitState([1, 2, 3, 4]);
    expect(shape(arrangeInGrid(base, [[[1], [2]]]).root)).toEqual({ row: [[1], [2]] });
    expect(shape(arrangeInGrid(base, [[[1]], [[2]]]).root)).toEqual({ column: [[1], [2]] });
    expect(shape(arrangeInGrid(base, [[[1], [2]], [[3], [4]]]).root))
      .toEqual({ column: [{ row: [[1], [2]] }, { row: [[3], [4]] }] });
    expect(shape(arrangeInGrid(base, [[[1], [2]], [[3]]]).root))
      .toEqual({ column: [{ row: [[1], [2]] }, [3]] });
  });

  it('result is valid, survives a JSON round trip, and every id is unique and new', () => {
    let base = freshSplitState([1, 2, 3, 4, 5]);
    base = splitLeaf(base, base.focusedLeafId, 'column', [6]);
    const oldIds = new Set<string>();
    const collect = (n: SplitState<number>['root']) => { oldIds.add(n.id); if (n.kind === 'split') n.children.forEach(collect); };
    collect(base.root);
    const s = arrangeInGrid(base, [[[1], [2]], [[3], [4, 5, 6]]]);
    expect(isValidSplitState(JSON.parse(JSON.stringify(s)))).toBe(true);
    const all: string[] = [];
    const walk = (n: SplitState<number>['root']) => { all.push(n.id); if (n.kind === 'split') n.children.forEach(walk); };
    walk(s.root);
    expect(new Set(all).size).toBe(all.length);
    expect(all.some(id => oldIds.has(id))).toBe(false);
    expect(s.nextLeafId).toBeGreaterThan(base.nextLeafId + all.length - 1);
    expect(allTabIds(s)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('focuses the first leaf', () => {
    const s = arrangeInGrid(freshSplitState([1, 2]), [[[2], [1]]]);
    expect(s.focusedLeafId).toBe(leaves(s.root)[0].id);
  });

  it('refuses an empty grid, an empty row and an empty cell (fail fast)', () => {
    const base = freshSplitState([1]);
    expect(() => arrangeInGrid(base, [])).toThrow();
    expect(() => arrangeInGrid(base, [[]])).toThrow();
    expect(() => arrangeInGrid(base, [[[]]])).toThrow();
  });
});
