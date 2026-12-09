import { describe, it, expect } from 'vitest';

import { addAndConnect, addAgentStep, addMerge, addNote, duplicateNode, insertBetween, removeNodes } from './graph-edit';
import { carryPositions, graphToFlow, NODE_TILE, outHandlesOf, placeAfter, placeBeside } from './flow-graph';
import type { FlowGraph } from './types';

/** Canvas affordances (n8n pass, slice E): "+" wiring, Duplicate, Delete, and that none of it moves a node. */

const GRAPH: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'gate', kind: 'branch', label: 'gate', outputs: ['yes', 'no'], config: {} },
    { id: 'one', kind: 'step', type: 'write', label: 'One', config: { prompt: 'hello', n: 2 } },
  ],
  edges: [
    { from: 'wake', to: 'gate', kind: 'main', port: 0, inputPort: 0 },
    { from: 'gate', to: 'one', kind: 'main', port: 0, inputPort: 0 },
  ],
};

describe('addAndConnect: "+" wires the RIGHT port', () => {
  it('wires the port the "+" was on, not port 0 and not the first handle', () => {
    const r = addAndConnect(GRAPH, { nodeId: 'gate', sourceHandle: 'out-main-1' }, 'later', (g) => addMerge(g, 'later'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const added = r.graph.edges.filter((e) => !GRAPH.edges.includes(e));
    expect(added).toEqual([{ from: 'gate', to: 'later', kind: 'main', port: 1, inputPort: 0 }]);
    expect(r.graph.nodes.map((n) => n.id)).toContain('later');
  });

  it('an error port produces an ERROR edge', () => {
    const g: FlowGraph = { ...GRAPH, nodes: GRAPH.nodes.map((n) => (n.id === 'one' ? { ...n, canFail: true } : n)) };
    const r = addAndConnect(g, { nodeId: 'one', sourceHandle: 'out-error-1' }, 'fix', (x) => addMerge(x, 'fix'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.edges.at(-1)).toEqual({ from: 'one', to: 'fix', kind: 'error', port: 1, inputPort: 0 });
  });

  it('wires the STEP, not its model attachment, when the new node is an agent step', () => {
    const r = addAndConnect(GRAPH, { nodeId: 'one', sourceHandle: 'out-main-0' }, 'ask', (g) => addAgentStep(g, 'ask', { harness: 'pi', prompt: 'p' }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.edges).toContainEqual({ from: 'one', to: 'ask', kind: 'main', port: 0, inputPort: 0 });
    expect(r.graph.edges).toContainEqual({ from: 'ask-model', to: 'ask', kind: 'model', port: 0, inputPort: 0 });
  });

  it('is ONE outcome: a refused add leaves the graph untouched', () => {
    const r = addAndConnect(GRAPH, { nodeId: 'one', sourceHandle: 'out-main-0' }, 'one', (g) => addMerge(g, 'one'));
    expect(r.ok).toBe(false);
  });

  it('refuses a handle the node does not have, a note source, an unknown source and a note as the new node', () => {
    expect(addAndConnect(GRAPH, { nodeId: 'one', sourceHandle: 'out-main-7' }, 'm', (g) => addMerge(g, 'm')).ok).toBe(false);
    expect(addAndConnect(GRAPH, { nodeId: 'ghost', sourceHandle: 'out-main-0' }, 'm', (g) => addMerge(g, 'm')).ok).toBe(false);
    const withNote = addNote(GRAPH, 'memo');
    if (!withNote.ok) throw new Error('setup');
    expect(addAndConnect(withNote.graph, { nodeId: 'memo', sourceHandle: 'out-main-0' }, 'm', (g) => addMerge(g, 'm')).ok).toBe(false);
    const r = addAndConnect(GRAPH, { nodeId: 'one', sourceHandle: 'out-main-0' }, 'memo', (g) => addNote(g, 'memo'));
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('note') });
  });
});

describe('insertBetween: the "+" on an edge (canvas slice 4)', () => {
  const GATE_TO_ONE = { source: 'gate', target: 'one', sourceHandle: 'out-main-0', targetHandle: 'in-0' };

  it('replaces the edge with source -> new -> target, keeping both original ports, as ONE outcome', () => {
    const r = insertBetween(GRAPH, GATE_TO_ONE, 'mid', (g) => addMerge(g, 'mid'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.edges).not.toContainEqual({ from: 'gate', to: 'one', kind: 'main', port: 0, inputPort: 0 });
    expect(r.graph.edges).toContainEqual({ from: 'gate', to: 'mid', kind: 'main', port: 0, inputPort: 0 });
    expect(r.graph.edges).toContainEqual({ from: 'mid', to: 'one', kind: 'main', port: 0, inputPort: 0 });
    expect(r.graph.edges).toContainEqual(GRAPH.edges[0]);
    expect(r.graph.nodes.map((n) => n.id)).toContain('mid');
  });

  it('an error edge stays an error edge on the source side; the new node feeds the target from its main output', () => {
    const g: FlowGraph = {
      ...GRAPH,
      nodes: [...GRAPH.nodes.map((n) => (n.id === 'one' ? { ...n, canFail: true } : n)), { id: 'fix', kind: 'step', label: 'fix' }],
      edges: [...GRAPH.edges, { from: 'one', to: 'fix', kind: 'error', port: 1, inputPort: 0 }],
    };
    const r = insertBetween(g, { source: 'one', target: 'fix', sourceHandle: 'out-error-1', targetHandle: 'in-0' }, 'log', (x) => addMerge(x, 'log'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.edges).toContainEqual({ from: 'one', to: 'log', kind: 'error', port: 1, inputPort: 0 });
    expect(r.graph.edges).toContainEqual({ from: 'log', to: 'fix', kind: 'main', port: 0, inputPort: 0 });
  });

  it('wires the agent STEP into the chain, not its model attachment', () => {
    const r = insertBetween(GRAPH, GATE_TO_ONE, 'ask', (g) => addAgentStep(g, 'ask', { harness: 'pi', prompt: 'p' }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.edges).toContainEqual({ from: 'gate', to: 'ask', kind: 'main', port: 0, inputPort: 0 });
    expect(r.graph.edges).toContainEqual({ from: 'ask', to: 'one', kind: 'main', port: 0, inputPort: 0 });
  });

  it('refuses -- changing nothing -- an edge not in the graph, a refused add, and a note', () => {
    expect(insertBetween(GRAPH, { ...GATE_TO_ONE, sourceHandle: 'out-main-1' }, 'm', (g) => addMerge(g, 'm'))).toEqual({ ok: false, reason: expect.stringContaining('no longer') });
    expect(insertBetween(GRAPH, GATE_TO_ONE, 'one', (g) => addMerge(g, 'one')).ok).toBe(false);
    expect(insertBetween(GRAPH, GATE_TO_ONE, 'memo', (g) => addNote(g, 'memo'))).toEqual({ ok: false, reason: expect.stringContaining('note') });
  });
});

describe('outHandlesOf: which ports get a "+"', () => {
  it('marks a port wired only when an edge leaves it', () => {
    const handles = outHandlesOf(GRAPH.nodes[1], GRAPH.edges);
    expect(handles.find((h) => h.id === 'out-main-0')?.wired).toBe(true);
    expect(handles.find((h) => h.id === 'out-main-1')?.wired).toBe(false);
    expect(outHandlesOf(GRAPH.nodes[2], GRAPH.edges)).toEqual([expect.objectContaining({ id: 'out-main-0', wired: false })]);
  });
});

describe('duplicateNode', () => {
  it('copies kind, type and settings under a NEW id, and copies NO edge', () => {
    const r = duplicateNode(GRAPH, 'one');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.id).not.toBe('one');
    expect(r.graph.edges).toEqual(GRAPH.edges);
    const copy = r.graph.nodes.find((n) => n.id === r.id);
    expect(copy).toMatchObject({ kind: 'step', type: 'write', config: { prompt: 'hello', n: 2 } });
    expect(r.graph.nodes.filter((n) => n.id === 'one')).toHaveLength(1);
  });

  it('the copy owns its settings: editing one never edits the other', () => {
    const r = duplicateNode(GRAPH, 'one');
    if (!r.ok) throw new Error('setup');
    const copy = r.graph.nodes.find((n) => n.id === r.id)!;
    (copy.config as Record<string, unknown>)['n'] = 99;
    expect(GRAPH.nodes[2].config?.['n']).toBe(2);
  });

  it('picks a fresh id each time', () => {
    const first = duplicateNode(GRAPH, 'one');
    if (!first.ok) throw new Error('setup');
    const second = duplicateNode(first.graph, 'one');
    expect(second.ok && second.id).toBe('one-copy2');
  });

  it('refuses the trigger, an attachment, a code-body node and an unknown id', () => {
    expect(duplicateNode(GRAPH, 'wake').ok).toBe(false);
    expect(duplicateNode(GRAPH, 'nope').ok).toBe(false);
    expect(duplicateNode(GRAPH, 'one', { bodyIds: new Set(['one']) }).ok).toBe(false);
    const agent = addAgentStep(GRAPH, 'ask', { harness: 'pi', prompt: 'p' });
    if (!agent.ok) throw new Error('setup');
    expect(duplicateNode(agent.graph, 'ask-model').ok).toBe(false);
  });

  it('an agent step brings its OWN model attachment (configuration), and still no flow edge', () => {
    const agent = addAgentStep(GRAPH, 'ask', { harness: 'pi', prompt: 'p' });
    if (!agent.ok) throw new Error('setup');
    const wired = { ...agent.graph, edges: [...agent.graph.edges, { from: 'one', to: 'ask', kind: 'main' as const, port: 0, inputPort: 0 }] };
    const r = duplicateNode(wired, 'ask');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const added = r.graph.edges.filter((e) => !wired.edges.includes(e));
    expect(added).toEqual([{ from: `${r.id}-model`, to: r.id, kind: 'model', port: 0, inputPort: 0 }]);
    expect(r.graph.nodes.find((n) => n.id === `${r.id}-model`)?.config).toEqual({ harness: 'pi', model: null });
  });
});

describe('Delete refuses the trigger', () => {
  it('removeNodes on the trigger is a refusal, and any other node goes with its edges', () => {
    expect(removeNodes(GRAPH, ['wake'])).toEqual({ ok: false, reason: expect.stringContaining('trigger') });
    const r = removeNodes(GRAPH, ['gate']);
    expect(r.ok && r.graph.edges).toEqual([]);
  });
});

describe('none of this moves an existing node', () => {
  it('a hinted new node lands at its hint while every existing node keeps its position', () => {
    const before = graphToFlow(GRAPH);
    const prev = before.nodes.map((n, i) => ({ ...n, position: { x: 500 + i * 7, y: 300 + i * 11 } }));
    const dup = duplicateNode(GRAPH, 'one');
    if (!dup.ok) throw new Error('setup');
    const next = graphToFlow(dup.graph);
    const beside = placeBeside(prev[2].position, 'step');
    const laid = carryPositions(prev, next.nodes, next.edges, undefined, { [dup.id]: beside });
    for (const p of prev) expect(laid.find((n) => n.id === p.id)?.position).toEqual(p.position);
    expect(laid.find((n) => n.id === dup.id)?.position).toEqual(beside);
  });

  it('a hint for a node that is ALREADY drawn is ignored, so a stale hint cannot drag it', () => {
    const before = graphToFlow(GRAPH);
    const prev = before.nodes.map((n) => ({ ...n, position: { x: 10, y: 20 } }));
    const laid = carryPositions(prev, before.nodes, before.edges, undefined, { one: { x: 999, y: 999 } });
    expect(laid.find((n) => n.id === 'one')?.position).toEqual({ x: 10, y: 20 });
  });

  it('a hint that would land on a card is pushed clear of it, never placed on top', () => {
    const before = graphToFlow(GRAPH);
    const prev = before.nodes.map((n) => ({ ...n, position: { x: 0, y: 0 } }));
    const m = addMerge(GRAPH, 'm');
    if (!m.ok) throw new Error('setup');
    const next = graphToFlow(m.graph);
    const laid = carryPositions(prev, next.nodes, next.edges, undefined, { m: { x: 0, y: 0 } });
    expect(laid.find((n) => n.id === 'm')?.position).not.toEqual({ x: 0, y: 0 });
  });

  it('placeAfter (top to bottom) puts the node under its source, placeBeside to its right', () => {
    expect(placeAfter({ x: 100, y: 100 }, 'step', 'DOWN').x).toBe(100);
    expect(placeAfter({ x: 100, y: 100 }, 'step', 'DOWN').y).toBeGreaterThan(100 + NODE_TILE.height);
    expect(placeBeside({ x: 100, y: 100 }, 'step').y).toBe(100);
    expect(placeBeside({ x: 100, y: 100 }, 'step').x).toBeGreaterThan(100 + NODE_TILE.width);
  });
});
