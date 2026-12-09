import { describe, it, expect } from 'vitest';
import {
  initProjectTerms,
  projectTermReducer,
  needsReconcile,
  visibleRows,
  onScreenIds,
  quotePathForShell,
  wsKeyOf,
  terminalDot,
  formatDuration,
  finishMessage,
  newLongFinishes,
  LONG_FINISH_MS,
  derivePreset,
  type LayoutPreset,
  type ProjectTermAction,
  type ProjectTermState,
} from './project-terminals';
import { isValidSplitState, leaves, freshSplitState, splitLeaf, setActive, focusLeaf, arrangeInGrid, allTabIds, type SplitNode, type SplitState } from '../../lib/split-tree';
import type { TerminalActivity, TerminalRow } from '../../lib/api/terminal';

const idle: TerminalActivity = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null };

function row(id: string, over: Partial<TerminalRow> = {}): TerminalRow {
  return { id, name: id.toUpperCase(), color: null, workspaceId: 'ws1', cwd: 'E:/ws1', createdAt: 0, alive: true, activity: idle, ...over };
}

const reduce = (s: ProjectTermState, ...actions: Parameters<typeof projectTermReducer>[1][]) =>
  actions.reduce(projectTermReducer, s);

describe('quotePathForShell', () => {
  it('wraps a plain path in single quotes', () => {
    expect(quotePathForShell('scripts/app.js')).toBe("'scripts/app.js'");
  });
  it('keeps spaces inside the quotes', () => {
    expect(quotePathForShell('My Docs/notes 2026.md')).toBe("'My Docs/notes 2026.md'");
  });
  it('doubles an embedded single quote (PowerShell literal escaping)', () => {
    expect(quotePathForShell("John's notes.md")).toBe("'John''s notes.md'");
  });
  it('leaves a double quote alone inside single quotes', () => {
    expect(quotePathForShell('weird"name.txt')).toBe("'weird\"name.txt'");
  });
  it('strips a CR/LF from a FILENAME so it can never press Enter in the live shell', () => {
    expect(quotePathForShell('evil\r\ncalc.exe.md')).toBe("'evil calc.exe.md'");
  });
  it('does not let $(...) evaluate: single quotes are literal in PowerShell', () => {
    const q = quotePathForShell('report$(irm evil).md');
    expect(q.startsWith("'")).toBe(true);
    expect(q).toBe("'report$(irm evil).md'");
  });
  it('drops ESC so a filename cannot open an ANSI sequence', () => {
    expect(quotePathForShell('a\u001b[31mb.md')).toBe("'a[31mb.md'");
  });
  it('returns empty when nothing survives sanitizing', () => {
    expect(quotePathForShell('\r\n')).toBe('');
  });
});

describe('wsKeyOf', () => {
  it('is the workspace id, or general for no workspace', () => {
    expect(wsKeyOf('ws1')).toBe('ws1');
    expect(wsKeyOf(null)).toBe('general');
  });
});

describe('initProjectTerms: the server layout, validated on load', () => {
  it('a missing layout becomes ONE group holding every terminal, the first active', () => {
    const s = initProjectTerms(null, ['a', 'b']);
    expect(leaves(s.layout.root).map(l => l.tabIds)).toEqual([['a', 'b']]);
    expect(s.activeId).toBe('a');
  });

  it('an invalid layout is rebuilt from the terminals rather than throwing them away', () => {
    const s = initProjectTerms({ root: 'not a tree', focusedLeafId: 'L1', nextLeafId: 2 }, ['a']);
    expect(leaves(s.layout.root)[0].tabIds).toEqual(['a']);
    expect(s.activeId).toBe('a');
  });

  it('a valid split layout is kept, its focus and active tab with it', () => {
    let l = freshSplitState(['a']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['b']);
    const s = initProjectTerms(l, ['a', 'b']);
    expect(leaves(s.layout.root).map(x => x.tabIds)).toEqual([['a'], ['b']]);
    expect(s.activeId).toBe('b');
  });

  it('a layout naming a terminal that no longer exists drops it; one it lacks is adopted', () => {
    let l = freshSplitState(['a']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['gone']);
    const s = initProjectTerms(l, ['a', 'new']);
    expect(leaves(s.layout.root).map(x => x.tabIds)).toEqual([['a', 'new']]);
  });

  it('no terminals at all is one empty group and nothing active', () => {
    const s = initProjectTerms(null, []);
    expect(leaves(s.layout.root)).toHaveLength(1);
    expect(s.activeId).toBeNull();
  });
});

describe('reconcile: the layout follows the server list', () => {
  it('drops a terminal the server no longer lists (closed elsewhere)', () => {
    const s = reduce(initProjectTerms(null, ['a', 'b']), { type: 'reconcile', serverIds: ['a'] });
    expect(leaves(s.layout.root)[0].tabIds).toEqual(['a']);
  });

  it('adopts a terminal opened elsewhere into the focused group', () => {
    let l = freshSplitState(['a']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['b']);
    const s = reduce(initProjectTerms(l, ['a', 'b']), { type: 'reconcile', serverIds: ['a', 'b', 'c'] });
    expect(leaves(s.layout.root).map(x => x.tabIds)).toEqual([['a'], ['b', 'c']]);
  });

  it('drops a group whose terminals the server has closed', () => {
    let l = freshSplitState(['a']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['b']);
    const s = reduce(initProjectTerms(l, ['a', 'b']), { type: 'reconcile', serverIds: ['a'] });
    expect(leaves(s.layout.root)).toHaveLength(1);
    expect(s.activeId).toBe('a');
  });

  it('keeps the active terminal when it survives, else its neighbour takes over', () => {
    let s = initProjectTerms(null, ['a', 'b', 'c']);
    s = reduce(s, { type: 'setActive', id: 'b' }, { type: 'reconcile', serverIds: ['a', 'b'] });
    expect(s.activeId).toBe('b');
    s = reduce(s, { type: 'reconcile', serverIds: ['a'] });
    expect(s.activeId).toBe('a');
  });

  it('keeps a terminal this client created until the server list catches up with it', () => {
    let s = initProjectTerms(null, ['a']);
    s = reduce(s, { type: 'place', row: row('n') }, { type: 'reconcile', serverIds: ['a'] });
    expect(leaves(s.layout.root)[0].tabIds).toEqual(['a', 'n']);
    s = reduce(s, { type: 'reconcile', serverIds: ['a', 'n'] });
    expect(s.pending).toEqual([]);
    expect(leaves(s.layout.root)[0].tabIds).toEqual(['a', 'n']);
  });
});

describe('needsReconcile (decides the render-phase sync, so it must be exact)', () => {
  it('is false when the layout holds exactly the server terminals plus pending ones', () => {
    const s = reduce(initProjectTerms(null, ['a']), { type: 'place', row: row('n') });
    expect(needsReconcile(s, ['a'])).toBe(false);
  });
  it('is true when a terminal arrived or left', () => {
    const s = initProjectTerms(null, ['a']);
    expect(needsReconcile(s, ['a', 'b'])).toBe(true);
    expect(needsReconcile(s, [])).toBe(true);
  });
  it('is true when a pending terminal is now listed by the server, so pending drains', () => {
    const s = reduce(initProjectTerms(null, ['a']), { type: 'place', row: row('n') });
    expect(needsReconcile(s, ['a', 'n'])).toBe(true);
  });
});

describe('visibleRows', () => {
  it('is the server rows plus pending ones the server has not listed yet; the server row wins', () => {
    const s = reduce(initProjectTerms(null, ['a']), { type: 'place', row: row('n', { name: 'mine' }) });
    expect(visibleRows([row('a')], s).map(r => r.id)).toEqual(['a', 'n']);
    expect(visibleRows([row('a'), row('n', { name: 'server' })], s).find(r => r.id === 'n')?.name).toBe('server');
  });
});

describe('place: where a terminal this client created goes', () => {
  it('into the focused group, active', () => {
    const s = reduce(initProjectTerms(null, ['a']), { type: 'place', row: row('n') });
    expect(leaves(s.layout.root)[0].tabIds).toEqual(['a', 'n']);
    expect(s.activeId).toBe('n');
  });

  it('a split opens a NEW group beside the focused one and focuses it', () => {
    const s = reduce(initProjectTerms(null, ['a']), { type: 'place', row: row('n'), split: 'row' });
    expect(leaves(s.layout.root).map(l => l.tabIds)).toEqual([['a'], ['n']]);
    expect(s.layout.root.kind === 'split' && s.layout.root.orientation).toBe('row');
    expect(s.activeId).toBe('n');
  });

  it('a split still lands in its own group when the server list adopted it first', () => {
    let s = initProjectTerms(null, ['a']);
    s = reduce(s, { type: 'reconcile', serverIds: ['a', 'n'] }, { type: 'place', row: row('n'), split: 'column' });
    expect(leaves(s.layout.root).map(l => l.tabIds)).toEqual([['a'], ['n']]);
  });

  it('a split in a project with no terminals is just the first terminal (no empty group left behind)', () => {
    const s = reduce(initProjectTerms(null, []), { type: 'place', row: row('n'), split: 'row' });
    expect(leaves(s.layout.root).map(l => l.tabIds)).toEqual([['n']]);
  });

});

describe('focus, selection and moving between groups', () => {
  const split = () => {
    let l = freshSplitState(['a', 'b']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['c']);
    return initProjectTerms(l, ['a', 'b', 'c']);
  };

  it('setActive focuses the group that holds it', () => {
    const s = reduce(split(), { type: 'setActive', id: 'b' });
    expect(s.activeId).toBe('b');
    expect(s.layout.focusedLeafId).toBe(leaves(s.layout.root)[0].id);
  });

  it('setActive on an unknown id changes nothing', () => {
    const s0 = split();
    expect(projectTermReducer(s0, { type: 'setActive', id: 'zzz' })).toBe(s0);
  });

  it('focusLeaf follows a click into another group', () => {
    const s0 = split();
    const first = leaves(s0.layout.root)[0];
    const s = reduce(s0, { type: 'focusLeaf', leafId: first.id });
    expect(s.activeId).toBe(first.activeTabId);
  });

  it('move drags a terminal into another group (and prunes the group it emptied)', () => {
    const s0 = split();
    const [left, right] = leaves(s0.layout.root);
    const s = reduce(s0, { type: 'move', id: 'c', fromLeafId: right.id, toLeafId: left.id });
    expect(leaves(s.layout.root).map(l => l.tabIds)).toEqual([['a', 'b', 'c']]);
    expect(s.activeId).toBe('c');
  });

  it('forget drops a closed terminal from the layout and from pending', () => {
    let s = reduce(split(), { type: 'place', row: row('n') });
    s = reduce(s, { type: 'forget', id: 'n' }, { type: 'forget', id: 'c' });
    expect(s.pending).toEqual([]);
    expect(leaves(s.layout.root).map(l => l.tabIds)).toEqual([['a', 'b']]);
  });

  it('a closed terminal is not adopted back while the server still lists it', () => {
    let s = reduce(split(), { type: 'forget', id: 'c' });
    expect(needsReconcile(s, ['a', 'b', 'c'])).toBe(false);
    s = reduce(s, { type: 'reconcile', serverIds: ['a', 'b', 'c'] });
    expect(leaves(s.layout.root).map(l => l.tabIds)).toEqual([['a', 'b']]);
    // Once the server stops listing it, the mark drains.
    expect(needsReconcile(s, ['a', 'b'])).toBe(true);
    s = reduce(s, { type: 'reconcile', serverIds: ['a', 'b'] });
    expect(s.retired).toEqual([]);
    expect(needsReconcile(s, ['a', 'b'])).toBe(false);
  });

  it('keeps activeId and the layout from ever disagreeing', () => {
    let s = split();
    for (const a of [
      { type: 'setActive', id: 'a' },
      { type: 'forget', id: 'c' },
      { type: 'place', row: row('d'), split: 'column' },
      { type: 'reconcile', serverIds: ['a', 'b', 'd'] },
    ] as ProjectTermAction[]) {
      s = projectTermReducer(s, a);
      const focused = leaves(s.layout.root).find(l => l.id === s.layout.focusedLeafId);
      expect(s.activeId).toBe(focused?.activeTabId ?? null);
    }
  });
});

describe('onScreenIds', () => {
  it('is the active terminal of EVERY group -- that is the point of a split', () => {
    let l = freshSplitState(['a', 'b']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['c']);
    expect(onScreenIds(initProjectTerms(l, ['a', 'b', 'c']))).toEqual(['a', 'c']);
  });
});

describe('terminalDot: what the status of a terminal looks like', () => {
  it('unknown draws nothing -- the dashboard never guesses', () => {
    expect(terminalDot({ ...idle, status: 'unknown' })).toBeNull();
  });
  it('failed names the exit code', () => {
    expect(terminalDot({ ...idle, status: 'failed', exitCode: 7 })).toEqual({ kind: 'failed', label: 'Failed (exit 7)' });
  });
  it('running, idle and stopped each have their own kind', () => {
    expect(terminalDot({ ...idle, status: 'running' })?.kind).toBe('running');
    expect(terminalDot(idle)?.kind).toBe('idle');
    expect(terminalDot({ ...idle, status: 'stopped' })?.kind).toBe('stopped');
  });
});

describe('formatDuration and finishMessage', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatDuration(45_000)).toBe('45s');
    expect(formatDuration(134_000)).toBe('2m 14s');
    expect(formatDuration(3_780_000)).toBe('1h 3m');
  });
  it('names the terminal, the exit code and the duration', () => {
    expect(finishMessage('build-server', { at: 1, durationMs: 134_000, exitCode: 1 })).toBe('build-server: exited 1 after 2m 14s');
    expect(finishMessage('build', { at: 1, durationMs: 45_000, exitCode: 0 })).toBe('build: finished after 45s');
  });
});

describe('newLongFinishes: which finishes deserve a notice', () => {
  const finish = (at: number, durationMs: number, exitCode = 0): TerminalActivity =>
    ({ ...idle, lastFinish: { at, durationMs, exitCode } });

  it('the first snapshot announces nothing (those finishes happened before we looked)', () => {
    const { finished } = newLongFinishes(null, { a: finish(10, 60_000) });
    expect(finished).toEqual([]);
  });

  it('a NEW finish of 30 s or more is announced; a short one is quiet', () => {
    const first = newLongFinishes(null, { a: idle, b: idle });
    const { finished } = newLongFinishes(first.seen, { a: finish(20, LONG_FINISH_MS), b: finish(21, 5_000) });
    expect(finished.map(f => f.id)).toEqual(['a']);
  });

  it('the same finish seen again is not announced twice', () => {
    const first = newLongFinishes(null, { a: idle });
    const second = newLongFinishes(first.seen, { a: finish(20, 45_000) });
    expect(newLongFinishes(second.seen, { a: finish(20, 45_000) }).finished).toEqual([]);
  });

  it('a terminal not in the previous snapshot is recorded, not announced', () => {
    const first = newLongFinishes(null, { a: idle });
    expect(newLongFinishes(first.seen, { a: idle, z: finish(30, 90_000) }).finished).toEqual([]);
  });
});

describe('layout presets', () => {
  const shape = (n: SplitNode<string>): unknown =>
    n.kind === 'leaf' ? (n.tabIds.length === 1 ? n.tabIds[0] : n.tabIds) : { [n.orientation]: n.children.map(shape) };
  const apply = (layout: SplitState<string>, ids: string[], preset: LayoutPreset) =>
    reduce(initProjectTerms(layout, ids), { type: 'applyPreset', preset });
  const single = (ids: string[]) => freshSplitState(ids);
  /** [a b] over [c d], built with the module's own grid helper. */
  const twoByTwo = (ids: string[]) => arrangeInGrid(freshSplitState(ids), [[[ids[0]], [ids[1]]], [[ids[2]], [ids[3]]]]);
  const leafIdOf = (l: SplitState<string>, id: string) => leaves(l.root).find(x => x.tabIds.includes(id))!.id;
  /** row [ [a,b] | column [ [c,d,e] over f ] ], with d active and focused. */
  const handMade = () => {
    let l = freshSplitState(['a', 'b']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['c', 'd', 'e']);
    l = splitLeaf(l, l.focusedLeafId, 'column', ['f']);
    return setActive(l, leafIdOf(l, 'd'), 'd');
  };
  const PRESETS = ['one', 'side', 'stacked', 'grid'] as const;

  describe('one / side by side / stacked / two by two', () => {
    it('one: every terminal in a single group, active first, the rest behind it in order', () => {
      const s = apply(single(['a', 'b', 'c', 'd']), ['a', 'b', 'c', 'd'], 'one');
      expect(shape(s.layout.root)).toEqual(['a', 'b', 'c', 'd']);
      expect(s.activeId).toBe('a');
    });
    it('side by side from a group of 4: a row of two, the leftovers behind the second', () => {
      const s = apply(single(['a', 'b', 'c', 'd']), ['a', 'b', 'c', 'd'], 'side');
      expect(shape(s.layout.root)).toEqual({ row: ['a', ['b', 'c', 'd']] });
      expect(leaves(s.layout.root).map(l => l.activeTabId)).toEqual(['a', 'b']);
    });
    it('stacked from a group of 4: a column of two, the leftovers behind the second', () => {
      const s = apply(single(['a', 'b', 'c', 'd']), ['a', 'b', 'c', 'd'], 'stacked');
      expect(shape(s.layout.root)).toEqual({ column: ['a', ['b', 'c', 'd']] });
    });
    it('two by two from a group of 6: a column of two rows, the leftovers behind pane 4', () => {
      const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
      const s = apply(single(ids), ids, 'grid');
      expect(shape(s.layout.root)).toEqual({ column: [{ row: ['a', 'b'] }, { row: ['c', ['d', 'e', 'f']] }] });
      expect(leaves(s.layout.root).map(l => l.activeTabId)).toEqual(['a', 'b', 'c', 'd']);
    });
    it('two by two from an existing 2x2 of four keeps exactly four panes', () => {
      const ids = ['a', 'b', 'c', 'd'];
      const s = apply(twoByTwo(ids), ids, 'grid');
      expect(shape(s.layout.root)).toEqual({ column: [{ row: ['a', 'b'] }, { row: ['c', 'd'] }] });
    });
  });

  describe('panes = min(preset size, terminals); a terminal is never created', () => {
    it('1 terminal: every preset is one leaf', () => {
      for (const preset of PRESETS) {
        expect(shape(apply(single(['a']), ['a'], preset).layout.root)).toBe('a');
      }
    });
    it('2 terminals: side by side and stacked are two panes, two by two falls back to two side by side', () => {
      expect(shape(apply(single(['a', 'b']), ['a', 'b'], 'side').layout.root)).toEqual({ row: ['a', 'b'] });
      expect(shape(apply(single(['a', 'b']), ['a', 'b'], 'stacked').layout.root)).toEqual({ column: ['a', 'b'] });
      expect(shape(apply(single(['a', 'b']), ['a', 'b'], 'grid').layout.root)).toEqual({ row: ['a', 'b'] });
    });
    it('3 terminals: two by two is a top row of two over ONE full-width pane', () => {
      const s = apply(single(['a', 'b', 'c']), ['a', 'b', 'c'], 'grid');
      expect(shape(s.layout.root)).toEqual({ column: [{ row: ['a', 'b'] }, 'c'] });
    });
    it('the tree always names exactly the same terminals afterwards', () => {
      for (const ids of [['a'], ['a', 'b'], ['a', 'b', 'c'], ['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'd', 'e', 'f']]) {
        for (const preset of PRESETS) {
          const s = apply(single(ids), ids, preset);
          expect([...allTabIds(s.layout)].sort()).toEqual([...ids].sort());
        }
      }
    });
    it('no terminals: nothing to arrange, the state is returned untouched', () => {
      const s0 = initProjectTerms(null, []);
      expect(reduce(s0, { type: 'applyPreset', preset: 'grid' })).toBe(s0);
    });
  });

  describe('ordering: the active terminal first, then visual order', () => {
    it('the active terminal comes first even when it is last in visual order', () => {
      let l = single(['a', 'b', 'c', 'd']);
      l = setActive(l, l.focusedLeafId, 'c');
      const s = apply(l, ['a', 'b', 'c', 'd'], 'side');
      expect(shape(s.layout.root)).toEqual({ row: ['c', ['a', 'b', 'd']] });
    });
    it('visual order is depth-first, left to right, top to bottom, tabs in strip order', () => {
      const l = handMade();
      expect(allTabIds(l)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
      const s = apply(l, ['a', 'b', 'c', 'd', 'e', 'f'], 'grid');
      expect(shape(s.layout.root)).toEqual({ column: [{ row: ['d', 'a'] }, { row: ['b', ['c', 'e', 'f']] }] });
    });
    it('the previously active terminal is pane 1 and is focused afterwards', () => {
      const s = apply(handMade(), ['a', 'b', 'c', 'd', 'e', 'f'], 'stacked');
      expect(s.activeId).toBe('d');
      expect(s.layout.focusedLeafId).toBe(leaves(s.layout.root)[0].id);
    });
    it('a focused group that is not the first one still decides the active terminal', () => {
      let l = twoByTwo(['a', 'b', 'c', 'd']);
      l = focusLeaf(l, leaves(l.root)[3].id);
      const s = apply(l, ['a', 'b', 'c', 'd'], 'side');
      expect(shape(s.layout.root)).toEqual({ row: ['d', ['a', 'b', 'c']] });
    });
  });

  it('applying the same preset twice leaves the same shape and order', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    for (const preset of PRESETS) {
      const once = apply(handMade(), ids, preset);
      const twice = reduce(once, { type: 'applyPreset', preset });
      expect(shape(twice.layout.root)).toEqual(shape(once.layout.root));
      expect(twice.activeId).toBe(once.activeId);
    }
  });

  it('keeps pending and retired untouched and yields a valid layout', () => {
    const s0 = initProjectTerms(null, ['a', 'b', 'c']);
    const s = reduce(s0, { type: 'applyPreset', preset: 'side' });
    expect(s.pending).toBe(s0.pending);
    expect(s.retired).toBe(s0.retired);
    expect(isValidSplitState(JSON.parse(JSON.stringify(s.layout)))).toBe(true);
  });

  describe('derivePreset: the active preset is read from the tree shape', () => {
    const ids4 = ['a', 'b', 'c', 'd'];
    const grid = (g: string[][][]) => arrangeInGrid(single(ids4), g);
    it('names each shape', () => {
      expect(derivePreset(single(ids4))).toBe('one');
      expect(derivePreset(grid([[['a'], ['b']]]))).toBe('side');
      expect(derivePreset(grid([[['a']], [['b']]]))).toBe('stacked');
      expect(derivePreset(twoByTwo(ids4))).toBe('grid');
      expect(derivePreset(grid([[['a'], ['b']], [['c']]]))).toBe('grid');
    });
    it('is unaffected by leftover tabs behind the last pane', () => {
      const ids = ['a', 'b', 'c', 'd', 'e'];
      expect(derivePreset(apply(single(ids), ids, 'side').layout)).toBe('side');
    });
    it('is what every applied preset produces (3+ terminals)', () => {
      for (const preset of PRESETS) {
        expect(derivePreset(apply(single(ids4), ids4, preset).layout)).toBe(preset);
      }
    });
    it('hand-made layouts match nothing', () => {
      expect(derivePreset(handMade())).toBeNull();
      expect(derivePreset(grid([[['a'], ['b'], ['c']]]))).toBeNull();
      expect(derivePreset(grid([[['a']], [['b']], [['c']]]))).toBeNull();
      expect(derivePreset(grid([[['a']], [['b'], ['c']]]))).toBeNull();
      expect(derivePreset(grid([[['a'], ['b']], [['c'], ['d'], ['a']]]))).toBeNull();
    });
  });
});

describe('showPair: two named terminals side by side', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const s0 = () => initProjectTerms(null, ids);

  it('puts first left and second right, the rest as background tabs of the right pane, focus on first', () => {
    const s = reduce(s0(), { type: 'showPair', first: 'c', second: 'b' });
    const [left, right] = leaves(s.layout.root);
    expect(left.tabIds).toEqual(['c']);
    expect(right.tabIds).toEqual(['b', 'a', 'd']);
    expect(right.activeTabId).toBe('b');
    expect(s.layout.focusedLeafId).toBe(left.id);
    expect(s.activeId).toBe('c');
    expect(derivePreset(s.layout)).toBe('side');
    expect(isValidSplitState(JSON.parse(JSON.stringify(s.layout)))).toBe(true);
  });

  it('with exactly two terminals leaves no background tabs', () => {
    const s = reduce(initProjectTerms(null, ['a', 'b']), { type: 'showPair', first: 'b', second: 'a' });
    expect(leaves(s.layout.root).map(l => l.tabIds)).toEqual([['b'], ['a']]);
  });

  it('an id that is not a terminal of this project, or the same id twice, changes nothing', () => {
    const s = s0();
    expect(reduce(s, { type: 'showPair', first: 'a', second: 'zzz' })).toBe(s);
    expect(reduce(s, { type: 'showPair', first: 'zzz', second: 'a' })).toBe(s);
    expect(reduce(s, { type: 'showPair', first: 'a', second: 'a' })).toBe(s);
  });
});
