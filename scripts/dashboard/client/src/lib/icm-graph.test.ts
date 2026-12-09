import { describe, expect, it } from 'vitest';

import { icmDropIndex, indexAfter, toIcmCanvas, type IcmInspect, type IcmStep } from './icm-graph';

const step = (id: string, over: Partial<IcmStep> = {}): IcmStep => ({
  id, use: `story/${id}`, gate: null, module: null, piece: null, skipped: false, segment: 1,
  outputs: [], checks: [], flow_section: '', project_section: null, ticks: null, check_log: null, ...over,
});

const inspect = (steps: IcmStep[], run: IcmInspect['run'] = null): IcmInspect => ({
  ok: true, errors: [], flow: { id: 'flow/lecture', version: 1, path: 'E:/k/FLOW.md', sha256: 'h', notes: '' }, steps, run,
  insert_max: steps.length,
});

describe('toIcmCanvas', () => {
  it('chains the steps left to right in list order', () => {
    const { doc } = toIcmCanvas(inspect([step('a'), step('b'), step('c')]));
    expect(doc.graph.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c']);
    expect(doc.graph.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['a>b', 'b>c']);
    expect(doc.direction).toBe('RIGHT');
    expect(doc.editable).toBe(false);
  });

  it('draws a gate as a wait node closing its segment, named by its kind', () => {
    const { doc } = toIcmCanvas(inspect([step('a', { gate: 'approve' }), step('b')]));
    const gate = doc.graph.nodes.find((n) => n.kind === 'wait');
    expect(gate).toMatchObject({ id: 'gate:a', label: 'Gate: approve' });
    expect(doc.graph.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['a>gate:a', 'gate:a>b']);
  });

  it('marks an optional module in the label and dims a skipped step', () => {
    const { doc, overlay } = toIcmCanvas(inspect([step('deck', { module: 'presentations', skipped: true })]));
    expect(doc.graph.nodes[0].label).toBe('deck (optional: presentations)');
    expect(overlay.nodes['deck']?.status).toBe('skipped');
  });

  it('shows a run step\'s tick progress, ok only when every tick is done', () => {
    const run = { path: 'E:/r', cursor: 0, drift: {} };
    const { overlay } = toIcmCanvas(inspect([
      step('a', { ticks: { done: 10, total: 10 } }),
      step('b', { ticks: { done: 3, total: 9 } }),
      step('c'),
    ], run));
    expect(overlay.nodes['a']).toMatchObject({ status: 'ok', progress: { done: 10, total: 10 } });
    expect(overlay.nodes['b']).toMatchObject({ status: 'pending', progress: { done: 3, total: 9 } });
    expect(overlay.nodes['c']).toBeUndefined();
  });

  it('lists the drifted files of a run', () => {
    const run = { path: 'E:/r', cursor: 0, drift: { 'PROJECT.md': { run: 'aa', now: 'bb' } } };
    expect(toIcmCanvas(inspect([step('a')], run)).drift).toEqual(['PROJECT.md']);
    expect(toIcmCanvas(inspect([step('a')])).drift).toEqual([]);
  });
});

describe('icmLayoutKey (re-lay from list order after any structural edit)', () => {
  it('changes when a gate is removed or steps reorder, not when only text changes', () => {
    const gated = toIcmCanvas(inspect([step('a', { gate: 'approve' }), step('b')])).layoutKey;
    const plain = toIcmCanvas(inspect([step('a'), step('b')])).layoutKey;
    const swapped = toIcmCanvas(inspect([step('b'), step('a')])).layoutKey;
    const edited = toIcmCanvas(inspect([step('a', { flow_section: 'new text' }), step('b')])).layoutKey;
    expect(gated).not.toBe(plain);
    expect(swapped).not.toBe(plain);
    expect(edited).toBe(plain);
  });
});

describe('icmDropIndex (drag a step to reorder)', () => {
  const ids = ['a', 'b', 'c'];
  const at = (xs: Record<string, number>) => Object.fromEntries(Object.entries(xs).map(([id, x]) => [id, { x, y: 0 }]));
  it('is the dragged step new list index by x, ignoring gate nodes', () => {
    expect(icmDropIndex(ids, at({ a: 0, b: 300, c: 250, 'gate:a': 150 }), 'c')).toBe(1);
    expect(icmDropIndex(ids, at({ a: 700, b: 300, c: 600 }), 'a')).toBe(2);
    expect(icmDropIndex(ids, at({ a: -50, b: 300, c: 600, 'gate:b': 450 }), 'gate:b')).toBeNull();
  });
  it('is null when the drop keeps the order', () => {
    expect(icmDropIndex(ids, at({ a: 0, b: 330, c: 600 }), 'b')).toBeNull();
  });
});

describe('an invalid flow', () => {
  it('still draws the steps inspect resolved and lists every error', () => {
    const data = { ...inspect([step('a'), step('b')]), ok: false, errors: ['e1', 'e2'] };
    const { doc, errors } = toIcmCanvas(data);
    expect(doc.graph.nodes.map((n) => n.id)).toEqual(['a', 'b']);
    expect(errors).toEqual(['e1', 'e2']);
  });
  it('with no flow at all (broken YAML) draws nothing and keeps the errors', () => {
    const { doc, errors } = toIcmCanvas({ ok: false, errors: ['yaml broke'], flow: null, steps: [], run: null, insert_max: 0 });
    expect(doc.graph.nodes).toEqual([]);
    expect(errors).toEqual(['yaml broke']);
  });
});

describe('indexAfter (where a step placed after another goes, as the skill allows)', () => {
  const flow = { ...inspect([step('a'), step('b'), step('lift-lessons')]), insert_max: 2 };
  it('is the next index while the skill allows it', () => {
    expect(indexAfter(flow, 'a')).toBe(1);
    expect(indexAfter(flow, 'b')).toBe(2);
  });
  it('is null after the last place a step may take (the closing lessons step) and for an unknown step', () => {
    expect(indexAfter(flow, 'lift-lessons')).toBeNull();
    expect(indexAfter(flow, 'nope')).toBeNull();
  });
});
