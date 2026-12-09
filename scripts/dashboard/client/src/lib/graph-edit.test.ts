import { describe, it, expect } from 'vitest';

import {
  addAgentStep, addFromCode, addMerge, addNote, agentModelId, bodiesWithoutNodes,
  applyDraft, connect, declaredAgentHarnesses, defaultWireFrom, isDraftStale, isTopologyDirty, nodeRemovalRefusal, removeEdges, removeNodes, validateNewId,
} from './graph-edit';
import type { FlowGraph } from './types';

/**
 * `lib/graph-edit.ts` is the pure reducer behind the canvas's draft. Every
 * gesture -- drag a connection, press Delete, pick "Add node > Agent step" --
 * is one of these functions, so what matters here is exactly what the E2 plan
 * (`docs/plans/2026-09-26-automation-topology-editing.md`) calls out: refusals
 * carry a reason, an id collision or a bad character is caught before a save
 * ever sees it, and an agent step comes out in the shape
 * `test/automation-graph-topology.test.js` proves the server's loader accepts.
 */

const GRAPH: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'one', kind: 'step', label: 'one' },
    { id: 'two', kind: 'step', label: 'two', config: { n: 2 } },
  ],
  edges: [
    { from: 'wake', to: 'one', kind: 'main', port: 0, inputPort: 0 },
    { from: 'one', to: 'two', kind: 'main', port: 0, inputPort: 0 },
  ],
};

describe('connect', () => {
  it('adds an edge whose kind and port come from the SOURCE handle', () => {
    const r = connect(GRAPH, { source: 'wake', sourceHandle: 'out-main-0', target: 'two', targetHandle: 'in-0' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.edges).toContainEqual({ from: 'wake', to: 'two', kind: 'main', port: 0, inputPort: 0 });
    // Nothing else changed.
    expect(r.graph.nodes).toBe(GRAPH.nodes);
  });

  it('an edge off an ERROR port is an error edge, not a main one', () => {
    const r = connect(GRAPH, { source: 'one', sourceHandle: 'out-error-1', target: 'two', targetHandle: 'in-0' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.edges.at(-1)).toEqual({ from: 'one', to: 'two', kind: 'error', port: 1, inputPort: 0 });
  });

  it('refuses a self-loop', () => {
    const r = connect(GRAPH, { source: 'one', sourceHandle: 'out-main-0', target: 'one', targetHandle: 'in-0' });
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('cannot connect to itself') });
  });

  it('refuses a duplicate of an edge that already exists', () => {
    const r = connect(GRAPH, { source: 'wake', sourceHandle: 'out-main-0', target: 'one', targetHandle: 'in-0' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toContain('already connected');
  });

  it('refuses an endpoint that is not a node in this graph', () => {
    const r = connect(GRAPH, { source: 'ghost', sourceHandle: 'out-main-0', target: 'one', targetHandle: 'in-0' });
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('"ghost"') });
  });

  it('refuses an unparseable handle', () => {
    const r = connect(GRAPH, { source: 'wake', sourceHandle: null, target: 'two', targetHandle: 'in-0' });
    expect(r.ok).toBe(false);
  });
});

describe('removeEdges', () => {
  it('removes the edge matching the endpoint AND the handle pair', () => {
    const g = removeEdges(GRAPH, [{ source: 'wake', target: 'one', sourceHandle: 'out-main-0', targetHandle: 'in-0' }]);
    expect(g.edges).toEqual([{ from: 'one', to: 'two', kind: 'main', port: 0, inputPort: 0 }]);
  });

  it('leaves the graph untouched (same reference) when nothing parses', () => {
    const g = removeEdges(GRAPH, [{ source: 'wake', target: 'one' }]);
    expect(g).toBe(GRAPH);
  });

  it('does not remove an edge that merely shares an endpoint', () => {
    const g = removeEdges(GRAPH, [{ source: 'wake', target: 'one', sourceHandle: 'out-error-1', targetHandle: 'in-0' }]);
    expect(g.edges).toEqual(GRAPH.edges);
  });
});

describe('nodeRemovalRefusal', () => {
  it('names the trigger when it is in the batch, and is null otherwise', () => {
    expect(nodeRemovalRefusal(GRAPH, ['one', 'wake'])).toContain('"wake" is the trigger');
    expect(nodeRemovalRefusal(GRAPH, ['one', 'two'])).toBeNull();
  });
});

describe('removeNodes', () => {
  it('removes a node and every edge touching it', () => {
    const r = removeNodes(GRAPH, ['two']);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.nodes.map((n) => n.id)).toEqual(['wake', 'one']);
    expect(r.graph.edges).toEqual([{ from: 'wake', to: 'one', kind: 'main', port: 0, inputPort: 0 }]);
  });

  it('THE GUARD, BROKEN ON PURPOSE: refuses to remove the trigger', () => {
    const r = removeNodes(GRAPH, ['wake']);
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('trigger') });
  });

  it('refuses the WHOLE batch when the trigger is among several ids', () => {
    const r = removeNodes(GRAPH, ['one', 'wake']);
    expect(r.ok).toBe(false);
  });
});

describe('validateNewId', () => {
  it('rejects an empty or whitespace-only id', () => {
    expect(validateNewId(GRAPH, '')).toBeTruthy();
    expect(validateNewId(GRAPH, '   ')).toBeTruthy();
  });

  it('rejects a character the run record refuses', () => {
    expect(validateNewId(GRAPH, 'bad/id')).toBeTruthy();
    expect(validateNewId(GRAPH, 'bad id')).toBeTruthy();
  });

  it('rejects an id already used in the graph', () => {
    expect(validateNewId(GRAPH, 'one')).toContain('already used');
  });

  it('accepts a fresh, well-formed id', () => {
    expect(validateNewId(GRAPH, 'three')).toBeNull();
  });
});

describe('declaredAgentHarnesses', () => {
  it('lists the harness half of every agent: entry', () => {
    expect(declaredAgentHarnesses(['notify', 'agent:pi', 'agent:claude-code', 'state'])).toEqual(['pi', 'claude-code']);
  });

  it('is empty when nothing is declared, or uses is null (a workflow)', () => {
    expect(declaredAgentHarnesses(['notify'])).toEqual([]);
    expect(declaredAgentHarnesses(null)).toEqual([]);
  });
});

describe('addAgentStep', () => {
  it('produces a step + config.agent, a model attachment, and the model edge -- the shape the loader accepts with no body', () => {
    const r = addAgentStep(GRAPH, 'ask', { harness: 'pi', prompt: 'Summarise.' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.nodes).toContainEqual({
      id: 'ask', kind: 'step', label: 'ask',
      config: { agent: { access: 'read-only', cwd: null, prompt: 'Summarise.' } },
    });
    expect(r.graph.nodes).toContainEqual({
      id: 'ask-model', kind: 'attachment', label: 'ask-model',
      config: { harness: 'pi', model: null },
    });
    expect(r.graph.edges).toContainEqual({ from: 'ask-model', to: 'ask', kind: 'model', port: 0, inputPort: 0 });
  });

  it('refuses an empty prompt -- readAgentStep has no default one', () => {
    const r = addAgentStep(GRAPH, 'ask', { harness: 'pi', prompt: '   ' });
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('prompt') });
  });

  it('refuses an empty harness', () => {
    const r = addAgentStep(GRAPH, 'ask', { harness: '', prompt: 'Go.' });
    expect(r.ok).toBe(false);
  });

  it('refuses a bad or taken id before checking the prompt', () => {
    const r = addAgentStep(GRAPH, 'one', { harness: 'pi', prompt: 'Go.' });
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('already used') });
  });

  it('refuses when the derived model id is itself already taken', () => {
    const withModel: FlowGraph = { ...GRAPH, nodes: [...GRAPH.nodes, { id: 'ask-model', kind: 'attachment', label: 'x' }] };
    const r = addAgentStep(withModel, 'ask', { harness: 'pi', prompt: 'Go.' });
    expect(r.ok).toBe(false);
  });
});

describe('addMerge / addNote / addFromCode', () => {
  it('addMerge appends a bare merge node', () => {
    const r = addMerge(GRAPH, 'combine');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.nodes.at(-1)).toEqual({ id: 'combine', kind: 'merge', label: 'combine' });
  });

  it('addNote appends a note with empty text', () => {
    const r = addNote(GRAPH, 'remember');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.nodes.at(-1)).toEqual({ id: 'remember', kind: 'note', label: 'remember', config: { text: '' } });
  });

  it('addFromCode places an existing body id as a plain step, with no config', () => {
    const r = addFromCode(GRAPH, 'three', 'step');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.nodes.at(-1)).toEqual({ id: 'three', kind: 'step', label: 'three' });
  });

  it('addFromCode can also place a branch', () => {
    const r = addFromCode(GRAPH, 'route', 'branch');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.nodes.at(-1)!.kind).toBe('branch');
  });

  it('every add-* refuses a bad id the same way validateNewId does', () => {
    expect(addMerge(GRAPH, 'bad/id').ok).toBe(false);
    expect(addNote(GRAPH, '').ok).toBe(false);
    expect(addFromCode(GRAPH, 'one', 'step').ok).toBe(false);
  });
});

describe('bodiesWithoutNodes', () => {
  it('lists body ids that have no node yet -- "code first, then place it"', () => {
    expect(bodiesWithoutNodes(GRAPH, ['one', 'two', 'three'])).toEqual(['three']);
  });

  it('is empty when every body already has a node', () => {
    expect(bodiesWithoutNodes(GRAPH, ['one', 'two'])).toEqual([]);
  });
});

describe('isTopologyDirty', () => {
  it('is false for the identical graph, even as a fresh object', () => {
    expect(isTopologyDirty(GRAPH, { ...GRAPH, nodes: [...GRAPH.nodes], edges: [...GRAPH.edges] })).toBe(false);
  });

  it('is true once a node was added', () => {
    const r = addMerge(GRAPH, 'combine');
    if (!r.ok) throw new Error('setup');
    expect(isTopologyDirty(GRAPH, r.graph)).toBe(true);
  });

  it('is true once an edge was added or removed', () => {
    const connected = connect(GRAPH, { source: 'wake', sourceHandle: 'out-main-0', target: 'two', targetHandle: 'in-0' });
    if (!connected.ok) throw new Error('setup');
    expect(isTopologyDirty(GRAPH, connected.graph)).toBe(true);
    expect(isTopologyDirty(GRAPH, removeEdges(GRAPH, [{ source: 'one', target: 'two', sourceHandle: 'out-main-0', targetHandle: 'in-0' }]))).toBe(true);
  });
});

// A guard against `agentModelId` drifting from the id `addAgentStep` actually uses.
it('agentModelId is the exact suffix addAgentStep applies', () => {
  expect(agentModelId('ask')).toBe('ask-model');
});

describe('the topology draft remembers the file it started from (verifier, 2026-09-26)', () => {
  // The graph query refetches on every stream event, so `doc.mtimeMs` moves when
  // graph.json is edited elsewhere while the draft keeps its own graph. Saving
  // against the FRESH mtime would pass the server's 409 and overwrite that edit.
  const server = { graph: GRAPH, mtimeMs: 42 };
  const edited: FlowGraph = { ...GRAPH, edges: GRAPH.edges.slice(0, 1) };

  it('the first edit records the server mtime as the base', () => {
    expect(applyDraft(null, edited, server)).toEqual({ graph: edited, baseMtimeMs: 42 });
  });

  it('a later edit keeps the ORIGINAL base even though the server moved', () => {
    const first = applyDraft(null, edited, server);
    const again = applyDraft(first, { ...edited, nodes: edited.nodes.slice(0, 2) }, { graph: GRAPH, mtimeMs: 99 });
    expect(again?.baseMtimeMs).toBe(42);
  });

  it('an edit that returns to the server graph drops the draft, so its base cannot go stale later', () => {
    const first = applyDraft(null, edited, server);
    expect(applyDraft(first, GRAPH, server)).toBeNull();
  });

  it('is stale only while dirty AND the server moved past the base', () => {
    const draft = applyDraft(null, edited, server);
    expect(isDraftStale(draft, server)).toBe(false);
    expect(isDraftStale(draft, { graph: GRAPH, mtimeMs: 99 })).toBe(true);
    // The other edit made the file match the draft: nothing of ours is at risk.
    expect(isDraftStale(draft, { graph: edited, mtimeMs: 99 })).toBe(false);
    expect(isDraftStale(null, { graph: GRAPH, mtimeMs: 99 })).toBe(false);
  });
});

describe('defaultWireFrom', () => {
  const main = (from: string, to: string, port = 0) => ({ from, to, kind: 'main' as const, port, inputPort: 0 });
  const g = (nodes: FlowGraph['nodes'], edges: FlowGraph['edges']): FlowGraph => ({ id: 'd', label: 'D', nodes, edges });

  it('a selected node with a free main port wires from its lowest free main port', () => {
    const graph = g(
      [{ id: 'wake', kind: 'trigger', label: 'wake' }, { id: 'x', kind: 'step', label: 'x' }, { id: 'y', kind: 'step', label: 'y' }],
      [main('wake', 'x')],
    );
    expect(defaultWireFrom(graph, 'y')).toEqual({ nodeId: 'y', sourceHandle: 'out-main-0' });
  });

  it('a selected node whose main is wired but has a free error port is NOT wired from the error port', () => {
    // 'a' is wired onward and canFail; 'leaf' is the single free tail.
    const graph = g(
      [
        { id: 'wake', kind: 'trigger', label: 'wake' },
        { id: 'a', kind: 'step', label: 'a', canFail: true },
        { id: 'leaf', kind: 'step', label: 'leaf' },
      ],
      [main('wake', 'a'), main('a', 'leaf')],
    );
    expect(defaultWireFrom(graph, 'a')).toEqual({ nodeId: 'leaf', sourceHandle: 'out-main-0' });
  });

  it('a free error port alone is never the default even when it sorts first', () => {
    const graph = g(
      [{ id: 'wake', kind: 'trigger', label: 'wake' }, { id: 'a', kind: 'step', label: 'a', canFail: true }],
      [main('wake', 'a')],
    );
    // a has out-error-1 and out-main-0, both free; out-error-1 sorts first.
    expect(defaultWireFrom(graph, 'a')).toEqual({ nodeId: 'a', sourceHandle: 'out-main-0' });
  });

  it('the single tail of a chain is the default with nothing selected', () => {
    expect(defaultWireFrom(GRAPH, null)).toEqual({ nodeId: 'two', sourceHandle: 'out-main-0' });
  });

  it('a blank automation (only a trigger) wires from the trigger', () => {
    const graph = g([{ id: 'only', kind: 'trigger', label: 'only' }], []);
    expect(defaultWireFrom(graph, null)).toEqual({ nodeId: 'only', sourceHandle: 'out-main-0' });
  });

  it('a branch with two free ports and nothing selected is ambiguous: null', () => {
    const graph = g(
      [{ id: 'wake', kind: 'trigger', label: 'wake' }, { id: 'br', kind: 'branch', label: 'br', outputs: ['yes', 'no'] }],
      [main('wake', 'br')],
    );
    expect(defaultWireFrom(graph, null)).toBeNull();
  });

  it('a selected branch with two free ports wires from its lowest free port', () => {
    const graph = g(
      [{ id: 'wake', kind: 'trigger', label: 'wake' }, { id: 'br', kind: 'branch', label: 'br', outputs: ['yes', 'no'] }],
      [main('wake', 'br')],
    );
    expect(defaultWireFrom(graph, 'br')).toEqual({ nodeId: 'br', sourceHandle: 'out-main-0' });
  });

  it('a selected branch whose first port is wired offers its remaining free port', () => {
    const graph = g(
      [
        { id: 'wake', kind: 'trigger', label: 'wake' },
        { id: 'br', kind: 'branch', label: 'br', outputs: ['yes', 'no'] },
        { id: 'p', kind: 'step', label: 'p' },
      ],
      [main('wake', 'br'), main('br', 'p', 0)],
    );
    expect(defaultWireFrom(graph, 'br')).toEqual({ nodeId: 'br', sourceHandle: 'out-main-1' });
  });

  it('two leaves and nothing selected is ambiguous: null', () => {
    const graph = g(
      [{ id: 'wake', kind: 'trigger', label: 'wake' }, { id: 'l1', kind: 'step', label: 'l1' }, { id: 'l2', kind: 'step', label: 'l2' }],
      [main('wake', 'l1'), main('wake', 'l2', 1)],
    );
    expect(defaultWireFrom(graph, null)).toBeNull();
  });

  it('a selected note is ignored and falls through to the single tail', () => {
    const graph = g(
      [{ id: 'wake', kind: 'trigger', label: 'wake' }, { id: 'n', kind: 'note', label: 'n' }, { id: 't', kind: 'step', label: 't' }],
      [main('wake', 't')],
    );
    expect(defaultWireFrom(graph, 'n')).toEqual({ nodeId: 't', sourceHandle: 'out-main-0' });
  });

  it('a note or an attachment is never the tail', () => {
    const graph = g(
      [
        { id: 'wake', kind: 'trigger', label: 'wake' },
        { id: 's', kind: 'step', label: 's' },
        { id: 's-model', kind: 'attachment', label: 's-model' },
        { id: 'n', kind: 'note', label: 'n' },
      ],
      [main('wake', 's'), { from: 's-model', to: 's', kind: 'model' as const, port: 0, inputPort: 0 }],
    );
    expect(defaultWireFrom(graph, null)).toEqual({ nodeId: 's', sourceHandle: 'out-main-0' });
  });

  it('an unknown selected id falls through to the tail rule', () => {
    expect(defaultWireFrom(GRAPH, 'ghost')).toEqual({ nodeId: 'two', sourceHandle: 'out-main-0' });
  });
});
