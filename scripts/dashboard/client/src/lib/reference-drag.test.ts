import { describe, it, expect } from 'vitest';

import { carriesReference, dropAllowed, pathToExpr, readDraggedRef, REF_MIME } from './reference-drag';
import { referenceGroups, referenceRootFor } from './references';
import { CATALOG } from './node-catalog.fixture';
import { schemaOf } from './value-schema';
import type { AutomationRun, FlowGraph } from './types';

const ROOTS = CATALOG.referenceRoots;

describe('pathToExpr', () => {
  it('joins keys with dots and indexes as [n]', () => {
    expect(pathToExpr('inbox', ['mails', 0, 'from'])).toBe('inbox.mails[0].from');
    expect(pathToExpr('inbox', [0])).toBe('inbox[0]');
    expect(pathToExpr('inbox', [])).toBe('inbox');
  });

  it('accepts a hyphenated id and key, which the grammar allows', () => {
    expect(pathToExpr('pick-one', ['x-y'])).toBe('pick-one.x-y');
  });

  it('refuses any part the grammar cannot write', () => {
    expect(pathToExpr('inbox', ['has space'])).toBeNull();
    expect(pathToExpr('inbox', ['2nd'])).toBeNull();
    expect(pathToExpr('inbox', ['a.b'])).toBeNull();
    expect(pathToExpr('2nd-pass', ['x'])).toBeNull();
    expect(pathToExpr('review.model', [])).toBeNull();
    expect(pathToExpr('inbox', [-1])).toBeNull();
    expect(pathToExpr('inbox', [1.5])).toBeNull();
  });
});

describe('the drag payload', () => {
  const dt = (data: Record<string, string>) => ({
    types: Object.keys(data), getData: (t: string) => data[t] ?? '',
  });

  it('is read only when it is a plain reference path', () => {
    expect(readDraggedRef(dt({ [REF_MIME]: 'inbox.mails[0].from' }))).toBe('inbox.mails[0].from');
    expect(readDraggedRef(dt({}))).toBeNull();
    expect(readDraggedRef(dt({ [REF_MIME]: 'a }} {{ b' }))).toBeNull();
    expect(readDraggedRef(dt({ [REF_MIME]: 'file "x.md"' }))).toBeNull();
    expect(readDraggedRef(dt({ 'text/plain': 'inbox' }))).toBeNull();
  });

  it('is recognised by type alone while the drag is in flight', () => {
    expect(carriesReference(dt({ [REF_MIME]: 'x' }))).toBe(true);
    expect(carriesReference(dt({ 'text/plain': 'x' }))).toBe(false);
  });
});

/** wake -> inbox -> draft -> reply, `aside` off wake (not upstream of draft), and a loop with a body. */
const G: FlowGraph = {
  id: 'g', label: 'g',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'inbox', kind: 'step', label: 'Inbox' },
    { id: 'aside', kind: 'step', label: 'Aside' },
    { id: 'draft', kind: 'step', label: 'Draft' },
    { id: 'reply', kind: 'step', label: 'Reply' },
    { id: '2nd-pass', kind: 'step', label: 'Second' },
    { id: 'memo', kind: 'note', label: 'Memo' },
    { id: 'each', kind: 'loop', label: 'each', outputs: ['done', 'each'] },
    { id: 'body', kind: 'step', label: 'body' },
  ],
  edges: [
    { from: 'wake', to: 'inbox', kind: 'main', port: 0, inputPort: 0 },
    { from: 'wake', to: 'aside', kind: 'main', port: 0, inputPort: 0 },
    { from: 'inbox', to: 'draft', kind: 'main', port: 0, inputPort: 0 },
    { from: 'draft', to: 'reply', kind: 'main', port: 0, inputPort: 0 },
    { from: 'wake', to: 'each', kind: 'main', port: 0, inputPort: 0 },
    { from: 'each', to: 'body', kind: 'main', port: 1, inputPort: 0 },
    { from: 'body', to: 'each', kind: 'main', port: 0, inputPort: 0 },
  ],
};

describe('referenceRootFor -- who a node may name', () => {
  it('names an ancestor by its id and the trigger as `trigger`', () => {
    expect(referenceRootFor(G, 'draft', 'inbox', ROOTS)).toEqual({ root: 'inbox' });
    expect(referenceRootFor(G, 'draft', 'wake', ROOTS)).toEqual({ root: 'trigger' });
  });

  it('refuses a node that is not upstream, with the reason', () => {
    const r = referenceRootFor(G, 'draft', 'aside', ROOTS);
    expect('reason' in r && r.reason).toMatch(/aside does not run before draft/);
    expect('root' in referenceRootFor(G, 'inbox', 'draft', ROOTS)).toBe(false);
  });

  it('refuses the node itself and a loop back edge (the loop is fed by its own body)', () => {
    expect('root' in referenceRootFor(G, 'draft', 'draft', ROOTS)).toBe(false);
    const r = referenceRootFor(G, 'each', 'body', ROOTS);
    expect('reason' in r && r.reason).toMatch(/back edge/);
  });

  it('refuses an id the grammar cannot write, and a note', () => {
    const g: FlowGraph = { ...G, edges: [...G.edges, { from: '2nd-pass', to: 'reply', kind: 'main', port: 0, inputPort: 0 }] };
    expect('reason' in referenceRootFor(g, 'reply', '2nd-pass', ROOTS)).toBe(true);
    expect('reason' in referenceRootFor(G, 'reply', 'memo', ROOTS)).toBe(true);
  });

  it('agrees with the picker on WHO is offered (one rule)', () => {
    const groups = referenceGroups({
      graph: G, nodeId: 'draft', settingKey: null, type: null, run: null, files: [], roots: ROOTS, hasPreviousRun: false,
    });
    const offered = new Set(groups.flatMap((g) => g.entries.map((e) => e.expr)));
    for (const n of G.nodes) {
      if (n.kind === 'trigger') continue;
      const r = referenceRootFor(G, 'draft', n.id, ROOTS);
      if ('root' in r) expect(offered.has(r.root)).toBe(true);
      else expect(offered.has(n.id)).toBe(false);
    }
  });
});

describe('a dragged path is the SAME text the picker inserts', () => {
  it('every path the picker lists is what schema segments + pathToExpr produce', () => {
    const out = { mails: [{ from: 'a@x.com', tags: ['x'] }], count: 2, meta: { deep: { deeper: 1 } }, 'bad key': 1 };
    const run = {
      runId: 'r', source: 'preview', task: null,
      record: { status: 'complete', startedAt: null, updatedAt: '', nodes: {} },
      outputs: { runId: 'r', nodes: { inbox: { outcome: 'ok', at: '', output: out } } },
    } as unknown as AutomationRun;
    const groups = referenceGroups({
      graph: G, nodeId: 'draft', settingKey: null, type: null, run, files: [], roots: ROOTS, hasPreviousRun: false,
    });
    const picker = groups.find((g) => g.title.startsWith('Inbox'))!.entries.map((e) => e.expr);
    const dragged = schemaOf(out).rows
      .map((r) => (r.writable ? pathToExpr('inbox', r.segments) : null))
      .filter((e): e is string => e !== null);
    expect(picker.length).toBeGreaterThan(4);
    for (const expr of picker) expect(dragged).toContain(expr);
    // And nothing the picker refuses to write is draggable.
    expect(dragged.some((e) => e.includes('bad key'))).toBe(false);
  });
});

describe('dropAllowed -- the second gate at the setting', () => {
  const groups = referenceGroups({
    graph: G, nodeId: 'draft', settingKey: 'prompt', type: null, run: null, files: [], roots: ROOTS, hasPreviousRun: false,
  });

  it('accepts an ancestor path and refuses a forged non-ancestor one', () => {
    expect(dropAllowed('inbox.mails[0].from', groups)).toBe(true);
    expect(dropAllowed('trigger.x', groups)).toBe(true);
    expect(dropAllowed('aside.x', groups)).toBe(false);
    expect(dropAllowed('draft.x', groups)).toBe(false);
  });

  it('accepts `item` only where the setting may name it', () => {
    expect(dropAllowed('item.x', groups)).toBe(false);
    const inLoop = referenceGroups({
      graph: G, nodeId: 'body', settingKey: 'prompt', type: null, run: null, files: [], roots: ROOTS, hasPreviousRun: false,
    });
    expect(dropAllowed('item.x', inLoop)).toBe(true);
  });
});
