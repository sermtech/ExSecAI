/**
 * The reference picker's data. The ancestor rule is a MIRROR of
 * `scripts/automation/src/run/execute.ts#graphAncestry`, so the fixtures below are
 * the shapes `scripts/automation/test/execute-scope.test.ts` runs the engine on
 * (a chain, a diamond, and its scoped loop) with the engine's own asserted
 * answers written down as expectations. If the two rules drift, this is where it
 * shows.
 */
import { describe, it, expect } from 'vitest';

import {
  flattenPaths, graphAncestry, insertAtCursor, itemAllowed, referenceGroups, referenceText,
} from './references';
import type { AutomationRun, CatalogType, FlowEdge, FlowGraph, FlowNode } from './types';

const node = (id: string, kind: FlowNode['kind'] = 'step'): FlowNode => ({ id, kind, label: id });
const edge = (from: string, to: string, port = 0, kind: FlowEdge['kind'] = 'main'): FlowEdge => ({
  from, to, kind, port, inputPort: 0,
});
const graph = (nodes: FlowNode[], edges: FlowEdge[]): FlowGraph => ({ id: 'g', label: 'g', nodes, edges });

/** execute-scope.test.ts: t -> a -> b -> c */
const CHAIN = graph(
  [node('t', 'trigger'), node('a'), node('b'), node('c')],
  [edge('t', 'a'), edge('a', 'b'), edge('b', 'c')],
);

/** execute-scope.test.ts: t -> a -> {b, c} -> d */
const DIAMOND = graph(
  [node('t', 'trigger'), node('a'), node('b'), node('c'), node('d')],
  [edge('t', 'a'), edge('a', 'b'), edge('a', 'c'), edge('b', 'd'), edge('c', 'd')],
);

/**
 * execute-scope.test.ts `loopGraph()`: before -> each; each port 1 -> fetch ->
 * check (port 0 -> extra); probe after [fetch, extra] and back into each; after
 * hangs off each's port 0.
 */
const LOOP = graph(
  [
    node('t', 'trigger'), node('before'), node('each', 'loop'), node('fetch'), node('check', 'branch'),
    node('extra'), node('probe'), node('after'),
  ],
  [
    edge('t', 'before'), edge('before', 'each'), edge('probe', 'each'),
    edge('each', 'fetch', 1), edge('fetch', 'check'), edge('check', 'extra', 0),
    edge('fetch', 'probe'), edge('extra', 'probe'), edge('each', 'after', 0),
  ],
);

const anc = (g: FlowGraph, id: string) => [...(graphAncestry(g).ancestors.get(id) ?? [])].sort();

describe('graphAncestry: the engine rule', () => {
  it('a chain: every earlier node, never the node itself', () => {
    expect(anc(CHAIN, 'c')).toEqual(['a', 'b', 't']);
    expect(anc(CHAIN, 'a')).toEqual(['t']);
    expect(anc(CHAIN, 't')).toEqual([]);
  });

  it('a diamond join sees the fork and both arms, and an arm does not see its sibling', () => {
    expect(anc(DIAMOND, 'd')).toEqual(['a', 'b', 'c', 't']);
    expect(anc(DIAMOND, 'b')).toEqual(['a', 't']);
  });

  it('a loop body sees the loop and everything before it, through the back edge too', () => {
    expect(anc(LOOP, 'probe')).toEqual(['before', 'check', 'each', 'extra', 'fetch', 't']);
    expect(anc(LOOP, 'fetch')).toEqual(['before', 'each', 't']);
  });

  it('a node after the loop sees the loop but NOT a body node (the back edge is not an ancestry edge)', () => {
    expect(anc(LOOP, 'after')).toEqual(['before', 'each', 't']);
    expect(anc(LOOP, 'each')).toEqual(['before', 't']);
  });

  it('marks exactly the loop body as inside the loop', () => {
    const { loopOf } = graphAncestry(LOOP);
    expect([...loopOf.keys()].sort()).toEqual(['check', 'extra', 'fetch', 'probe']);
    expect(new Set(loopOf.values())).toEqual(new Set(['each']));
  });

  it('follows error edges as data, and ignores attachment edges', () => {
    const g = graph(
      [node('t', 'trigger'), node('risky'), node('recover'), node('m', 'attachment'), node('agent')],
      [edge('t', 'risky'), edge('risky', 'recover', 1, 'error'), edge('m', 'agent', 0, 'model'), edge('recover', 'agent')],
    );
    expect(anc(g, 'recover')).toEqual(['risky', 't']);
    expect(anc(g, 'agent')).toEqual(['recover', 'risky', 't']);
  });

  it('terminates on a cycle that is not a recognised loop', () => {
    const g = graph([node('a'), node('b')], [edge('a', 'b'), edge('b', 'a')]);
    expect(anc(g, 'a')).toEqual(['a', 'b']);
  });
});

const FILTER_TYPE = { itemSettings: ['conditions'] } as unknown as CatalogType;
const WRITE_TYPE = { itemSettings: [] } as unknown as CatalogType;

describe('itemAllowed', () => {
  it('is true inside a loop body whatever the setting', () => {
    expect(itemAllowed(LOOP, 'probe', 'prompt', WRITE_TYPE)).toBe(true);
  });
  it('is false outside a loop, for a type that supplies no item', () => {
    expect(itemAllowed(LOOP, 'after', 'prompt', WRITE_TYPE)).toBe(false);
    expect(itemAllowed(CHAIN, 'c', 'text', null)).toBe(false);
  });
  it('is true for a setting the type binds an item to, and only that setting', () => {
    expect(itemAllowed(CHAIN, 'b', 'conditions', FILTER_TYPE)).toBe(true);
    expect(itemAllowed(CHAIN, 'b', 'list', FILTER_TYPE)).toBe(false);
    expect(itemAllowed(CHAIN, 'b', null, FILTER_TYPE)).toBe(false);
  });
});

describe('flattenPaths', () => {
  it('lists nested keys and only the first element of an array, as [0]', () => {
    const { paths, truncated } = flattenPaths({ from: 'x', mails: [{ subject: 's', tags: ['a', 'b'] }, { subject: 'other' }] });
    expect(paths).toEqual(['from', 'mails', 'mails[0]', 'mails[0].subject', 'mails[0].tags', 'mails[0].tags[0]']);
    expect(truncated).toBe(false);
  });

  it('a root array is [0] and a scalar has no paths', () => {
    expect(flattenPaths([{ id: 1 }]).paths).toEqual(['[0]', '[0].id']);
    expect(flattenPaths('text').paths).toEqual([]);
    expect(flattenPaths(null).paths).toEqual([]);
    expect(flattenPaths([]).paths).toEqual([]);
  });

  it('skips keys a reference cannot name', () => {
    expect(flattenPaths({ 'has space': 1, '2nd': 2, ok_key: 3, 'dash-ed': 4 }).paths).toEqual(['ok_key', 'dash-ed']);
  });

  it('keeps the shallow fields when it must cut, and says it cut', () => {
    const wide = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`k${i}`, { inner: i }]));
    const { paths, truncated } = flattenPaths(wide, { maxPaths: 12 });
    expect(paths).toHaveLength(12);
    expect(paths.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => `k${i}`));
    expect(truncated).toBe(true);
  });

  it('cuts at the depth limit and says so, but does not claim a cut for a value that simply ended', () => {
    const deep = { a: { b: { c: { d: { e: 1 } } } } };
    const cut = flattenPaths(deep, { maxDepth: 2 });
    expect(cut.paths).toEqual(['a', 'a.b']);
    expect(cut.truncated).toBe(true);
    expect(flattenPaths({ a: { b: 1 } }, { maxDepth: 2 }).truncated).toBe(false);
  });
});

const ROOTS = ['trigger', 'item', 'previous', 'today', 'tomorrow', 'now', 'run', 'automation', 'file'];

const runWith = (nodes: Record<string, unknown>): AutomationRun => ({
  runId: 'r1',
  source: 'preview',
  task: null,
  record: { status: 'complete', startedAt: null, updatedAt: '2026-09-28T00:00:00Z', nodes: {} },
  outputs: {
    runId: 'r1',
    nodes: Object.fromEntries(Object.entries(nodes).map(([id, output]) => [id, { outcome: 'ok' as const, at: '', output }])),
  },
});

const groupTitles = (g: ReturnType<typeof referenceGroups>) => g.map((x) => x.title);
const exprs = (g: ReturnType<typeof referenceGroups>, title: string) => g.find((x) => x.title === title)?.entries.map((e) => e.expr);

describe('referenceGroups', () => {
  const base = { settingKey: 'prompt', type: WRITE_TYPE, run: null, files: [] as string[], roots: ROOTS, hasPreviousRun: true };

  it('offers only ancestors as node references, never a sibling or a descendant', () => {
    const groups = referenceGroups({ ...base, graph: DIAMOND, nodeId: 'b' });
    expect(groupTitles(groups)).toContain('a');
    expect(groupTitles(groups)).not.toContain('c');
    expect(groupTitles(groups)).not.toContain('d');
    expect(groupTitles(groups)).not.toContain('b');
  });

  it('offers item only inside a loop body, or for an item setting', () => {
    const inside = referenceGroups({ ...base, graph: LOOP, nodeId: 'probe' });
    const outside = referenceGroups({ ...base, graph: LOOP, nodeId: 'after' });
    const filterCond = referenceGroups({ ...base, graph: CHAIN, nodeId: 'b', settingKey: 'conditions', type: FILTER_TYPE });
    expect(exprs(inside, 'Current item')).toEqual(['item']);
    expect(exprs(outside, 'Current item')).toBeUndefined();
    expect(exprs(filterCond, 'Current item')).toEqual(['item']);
  });

  it('lists the field paths seen in the selected run, [0] for arrays, under the trigger and each ancestor', () => {
    const run = runWith({ t: { mails: [{ from: 'a@x' }] }, a: { summary: 'hi', tags: [] } });
    const groups = referenceGroups({ ...base, graph: CHAIN, nodeId: 'c', run });
    expect(exprs(groups, 'Trigger event')).toEqual(['trigger', 'trigger.mails', 'trigger.mails[0]', 'trigger.mails[0].from']);
    expect(exprs(groups, 'a')).toEqual(['a', 'a.summary', 'a.tags']);
    // no output recorded for b: the bare node is still offered.
    expect(exprs(groups, 'b')).toEqual(['b']);
  });

  it('a root array output joins as node[0], not node.[0]', () => {
    const run = runWith({ a: [{ id: 1 }] });
    const groups = referenceGroups({ ...base, graph: CHAIN, nodeId: 'b', run });
    expect(exprs(groups, 'a')).toEqual(['a', 'a[0]', 'a[0].id']);
  });

  it('does not offer an id the grammar cannot name, or one that shadows a reserved word', () => {
    const g = graph(
      [node('t', 'trigger'), node('2nd'), node('has.dot'), node('now'), node('fine'), node('me')],
      [edge('t', '2nd'), edge('2nd', 'has.dot'), edge('has.dot', 'now'), edge('now', 'fine'), edge('fine', 'me')],
    );
    const groups = referenceGroups({ ...base, graph: g, nodeId: 'me' });
    expect(groupTitles(groups).filter((t) => ['2nd', 'has.dot', 'now', 'fine'].includes(t))).toEqual(['fine']);
  });

  it('offers dates, previous.<node> for every real node, and only rules/ and templates/ files', () => {
    const groups = referenceGroups({
      ...base, graph: CHAIN, nodeId: 'c',
      files: ['rules/voice.md', 'templates/reply.md', 'data/members.csv', 'notes.txt'],
    });
    expect(exprs(groups, 'Dates')).toEqual(['today', 'tomorrow', 'now']);
    expect(exprs(groups, 'Last successful run')).toEqual(['previous.t', 'previous.a', 'previous.b', 'previous.c']);
    expect(exprs(groups, 'File text')).toEqual(['file "rules/voice.md"', 'file "templates/reply.md"']);
    expect(exprs(groups, 'Folders')).toEqual(['run.folder', 'automation.folder']);
  });

  it('offers previous.<node> ONLY when a successful run exists -- otherwise the reference could not resolve', () => {
    // scope.previous is absent until a run finished ok, and then `{{ previous.x }}` throws by name.
    const none = referenceGroups({ ...base, hasPreviousRun: false, graph: CHAIN, nodeId: 'c' });
    expect(groupTitles(none)).not.toContain('Last successful run');
    expect(groupTitles(referenceGroups({ ...base, graph: CHAIN, nodeId: 'c' }))).toContain('Last successful run');
  });

  it('says the File group is EMPTY, and where to fill it, rather than leaving it out', () => {
    // A picker with no file entries and no explanation reads as "files are not supported here".
    const groups = referenceGroups({ ...base, graph: CHAIN, nodeId: 'c', files: [] });
    const g = groups.find((x) => x.title === 'File text');
    expect(g?.entries).toEqual([]);
    expect(g?.note).toMatch(/No files in rules\/ or templates\/ yet.*Files tab/);
    // Only data/ and other folders present: still nothing referable, still said.
    const other = referenceGroups({ ...base, graph: CHAIN, nodeId: 'c', files: ['data/members.csv'] });
    expect(other.find((x) => x.title === 'File text')?.entries).toEqual([]);
  });

  it('omits a group whose root the catalog does not list', () => {
    const groups = referenceGroups({ ...base, graph: CHAIN, nodeId: 'c', roots: ['trigger'], files: ['rules/x.md'] });
    expect(groupTitles(groups)).toEqual(['Trigger event', 'a', 'b']);
  });

  it('does not offer notes or attachments, which produce no output', () => {
    const g = graph(
      [node('t', 'trigger'), node('memo', 'note'), node('mdl', 'attachment'), node('s')],
      [edge('t', 's'), edge('mdl', 's', 0, 'model')],
    );
    expect(groupTitles(referenceGroups({ ...base, graph: g, nodeId: 's' }))).not.toContain('memo');
    expect(exprs(referenceGroups({ ...base, graph: g, nodeId: 's' }), 'Last successful run')).toEqual(['previous.t', 'previous.s']);
  });

  it('marks a cut list', () => {
    const run = runWith({ a: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}`, i])) });
    const groups = referenceGroups({ ...base, graph: CHAIN, nodeId: 'b', run });
    expect(groups.find((x) => x.title === 'a')?.note).toMatch(/Cut short/);
  });
});

describe('insertAtCursor and referenceText', () => {
  it('wraps an expression in braces with single spaces', () => {
    expect(referenceText('a.b')).toBe('{{ a.b }}');
  });
  it('inserts at a collapsed cursor and puts the cursor after the text', () => {
    expect(insertAtCursor('Hello  world', 6, 6, '{{ x }}')).toEqual({ value: 'Hello {{ x }} world', cursor: 13 });
  });
  it('replaces a selection', () => {
    expect(insertAtCursor('say NAME now', 4, 8, '{{ n }}')).toEqual({ value: 'say {{ n }} now', cursor: 11 });
  });
  it('clamps a selection outside the value, and a reversed one, instead of corrupting the text', () => {
    expect(insertAtCursor('abc', 99, 120, 'X')).toEqual({ value: 'abcX', cursor: 4 });
    expect(insertAtCursor('abc', -5, -1, 'X')).toEqual({ value: 'Xabc', cursor: 1 });
    expect(insertAtCursor('abc', 2, 1, 'X')).toEqual({ value: 'abXc', cursor: 3 });
  });
});
