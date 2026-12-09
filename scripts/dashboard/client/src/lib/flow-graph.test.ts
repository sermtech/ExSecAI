import { describe, it, expect } from 'vitest';

// The engine's schema as TEXT, via Vite's `?raw`. NOT `node:fs`: the client
// tsconfig declares `types: ["vite/client"]` and no node types, deliberately --
// a browser bundle has no filesystem, and adding node types to buy one test a
// `readFileSync` would let any component import `fs` and typecheck.
import NODE_OUTPUTS_SOURCE from '../../../../automation/src/run/node-outputs.ts?raw';
import SCHEMA_SOURCE from '../../../../automation/src/graph/schema.ts?raw';

import { agentOf, carryPositions, edgeRunKey, graphToFlow, inHandlesOf, knownPositions, outHandlesOf, portOrderConstraints, sourceHandleId, typeInfoOf, type FlowNodeData } from './flow-graph';
import { CATALOG } from './node-catalog.fixture';
import { parseSelection, selectionPath } from './flow-selection';
import { FLOW_ATTACHMENT_ROLES, FLOW_CONFIG_DESCRIPTOR_FIELDS, FLOW_EDGE_KINDS, FLOW_NODE_KINDS } from './types/flow';
import type { FlowGraph } from './types/flow';

/**
 * The canvas's view of a graph.
 *
 * What is actually at stake: PORTS. An edge leaves its source on a port, and
 * `verdict --port 1--> broken` is the entire meaning of a branch. Collapsing
 * ports would draw a correct-looking graph of a different automation -- which is
 * precisely why the existing `WorkflowEditor` types could not be reused: their
 * edges carry no `sourceHandle` at all.
 */

const CANARY: FlowGraph = {
  id: 'credential-canary',
  label: 'Credential canary',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'probe', kind: 'step', label: 'probe', canFail: true },
    { id: 'probe-unreachable', kind: 'step', label: 'probe-unreachable' },
    { id: 'verdict', kind: 'branch', label: 'verdict', outputs: ['healthy', 'broken'] },
    { id: 'healthy', kind: 'step', label: 'healthy' },
    { id: 'broken', kind: 'step', label: 'broken' },
    { id: 'record', kind: 'merge', label: 'record' },
  ],
  edges: [
    { from: 'wake', to: 'probe', kind: 'main', port: 0, inputPort: 0 },
    { from: 'probe', to: 'probe-unreachable', kind: 'error', port: 1, inputPort: 0 },
    { from: 'probe', to: 'verdict', kind: 'main', port: 0, inputPort: 0 },
    { from: 'probe-unreachable', to: 'verdict', kind: 'main', port: 0, inputPort: 0 },
    { from: 'verdict', to: 'healthy', kind: 'main', port: 0, inputPort: 0 },
    { from: 'verdict', to: 'broken', kind: 'main', port: 1, inputPort: 0 },
    { from: 'healthy', to: 'record', kind: 'main', port: 0, inputPort: 0 },
    { from: 'broken', to: 'record', kind: 'main', port: 0, inputPort: 0 },
  ],
};

describe('ports', () => {
  it('a branch gets ONE HANDLE PER PORT, labelled with the author\'s own names', () => {
    // `healthy | broken` is what the author wrote and what the plan renderer
    // prints. "0" and "1" are something a reader then has to decode.
    const verdict = CANARY.nodes.find(n => n.id === 'verdict')!;
    const handles = outHandlesOf(verdict, CANARY.edges);
    expect(handles.map(h => [h.id, h.label])).toEqual([
      ['out-main-0', 'healthy'],
      ['out-main-1', 'broken'],
    ]);
  });

  it('an ERROR EDGE is its own handle, not port 1 of the main flow', () => {
    // A failure path drawn as the happy path is what made the n8n corpus
    // unreadable. `probe` emits main on 0 AND error on 1; those are two handles.
    const probe = CANARY.nodes.find(n => n.id === 'probe')!;
    const handles = outHandlesOf(probe, CANARY.edges);
    expect(handles.map(h => h.id)).toEqual(['out-error-1', 'out-main-0']);
    expect(handles.find(h => h.kind === 'error')!.label).toBe('error');
  });

  it('a node nothing leaves still has one handle, so it can be connected later', () => {
    const record = CANARY.nodes.find(n => n.id === 'record')!;
    expect(outHandlesOf(record, CANARY.edges).map(h => h.id)).toEqual(['out-main-0']);
  });

  it('a fan-in keeps its INPUT ports distinct', () => {
    // A merge distinguishes its inputs; losing that silently reorders the output.
    const merge: FlowGraph = {
      id: 'm', label: 'm',
      nodes: [
        { id: 'a', kind: 'step', label: 'a' },
        { id: 'b', kind: 'step', label: 'b' },
        { id: 'm', kind: 'merge', label: 'm' },
      ],
      edges: [
        { from: 'a', to: 'm', kind: 'main', port: 0, inputPort: 0 },
        { from: 'b', to: 'm', kind: 'main', port: 0, inputPort: 1 },
      ],
    };
    expect(inHandlesOf(merge.nodes[2], merge.edges).map(h => h.id)).toEqual(['in-0', 'in-1']);
  });

  it('every edge names the handle it leaves by', () => {
    const { edges } = graphToFlow(CANARY);
    const broken = edges.find(e => e.target === 'broken')!;
    expect(broken.sourceHandle).toBe('out-main-1');
    const handler = edges.find(e => e.target === 'probe-unreachable')!;
    expect(handler.sourceHandle).toBe('out-error-1');
    expect(handler.className).toContain('flow-edge-error');
  });

  it('two edges with the same source, kind and port share one handle', () => {
    expect(sourceHandleId({ kind: 'main', port: 0 })).toBe('out-main-0');
    expect(sourceHandleId({ kind: 'error', port: 1 })).toBe('out-error-1');
  });

  it('a DECLARED output with no edge yet still gets its own handle, labelled', () => {
    // A branch's second port may not be wired the moment it is added; the
    // canvas still has to offer somewhere to drag a connection FROM.
    const unwired: FlowGraph['nodes'][number] = { id: 'verdict', kind: 'branch', label: 'verdict', outputs: ['healthy', 'broken'] };
    const handles = outHandlesOf(unwired, []);
    expect(handles.map((h) => [h.id, h.label])).toEqual([
      ['out-main-0', 'healthy'],
      ['out-main-1', 'broken'],
    ]);
  });

  it('a `canFail` node gets its error handle even with no error edge drawn', () => {
    const probe: FlowGraph['nodes'][number] = { id: 'probe', kind: 'step', label: 'probe', canFail: true };
    const handles = outHandlesOf(probe, []);
    expect(handles.map((h) => h.id)).toEqual(['out-error-1', 'out-main-0']);
    expect(handles.find((h) => h.kind === 'error')!.label).toBe('error');
  });

  it('a wired edge and a still-unwired declared port do not duplicate the same handle', () => {
    const verdict: FlowGraph['nodes'][number] = { id: 'verdict', kind: 'branch', label: 'verdict', outputs: ['healthy', 'broken'] };
    const edges: FlowGraph['edges'] = [{ from: 'verdict', to: 'healthy', kind: 'main', port: 0, inputPort: 0 }];
    const handles = outHandlesOf(verdict, edges);
    expect(handles.map((h) => h.id)).toEqual(['out-main-0', 'out-main-1']);
  });
});

describe('graphToFlow', () => {
  it('renders one node per graph node, all through ONE component type', () => {
    const { nodes } = graphToFlow(CANARY);
    expect(nodes).toHaveLength(7);
    expect(new Set(nodes.map(n => n.type))).toEqual(new Set(['flow']));
  });

  it('lays the graph out rather than stacking everything at the origin', () => {
    const { nodes } = graphToFlow(CANARY);
    const xs = new Set(nodes.map(n => Math.round(n.position.x)));
    expect(xs.size).toBeGreaterThan(1);
  });

  it('a saved position WINS over the computed layout', () => {
    const { nodes } = graphToFlow(CANARY, { positions: { wake: { x: 999, y: 42 } } });
    expect(nodes.find(n => n.id === 'wake')!.position).toEqual({ x: 999, y: 42 });
  });

  it('marks which nodes have a body in bodies.ts', () => {
    const { nodes } = graphToFlow(CANARY, { bodyIds: new Set(['probe', 'verdict']) });
    const byId = Object.fromEntries(nodes.map(n => [n.id, n.data as { hasBody: boolean }]));
    expect(byId['probe'].hasBody).toBe(true);
    expect(byId['record'].hasBody).toBe(false);
  });

  it('a data edge ends in an arrowhead, like n8n; an attachment edge does not', () => {
    const { edges } = graphToFlow({
      ...CANARY,
      nodes: [...CANARY.nodes, { id: 'llm', kind: 'step', label: 'llm' }],
      edges: [...CANARY.edges, { from: 'llm', to: 'probe', kind: 'model', port: 0, inputPort: 0 }],
    });
    expect(edges.find(e => e.target === 'broken')!.markerEnd).toEqual({ type: 'arrowclosed' });
    expect(edges.find(e => e.target === 'probe-unreachable')!.markerEnd).toEqual({ type: 'arrowclosed' });
    expect(edges.find(e => e.source === 'llm')!.markerEnd).toBeUndefined();
  });
});

describe('knownPositions', () => {
  it('keeps a position for a node the SERVER graph already has', () => {
    expect(knownPositions({ wake: { x: 1, y: 2 } }, CANARY)).toEqual({ wake: { x: 1, y: 2 } });
  });

  it('drops a position for an id only in an unsaved topology draft', () => {
    // PUT /:name/layout 422s an id it does not recognise, and a freshly added,
    // not-yet-saved node's id is exactly that.
    const positions = { wake: { x: 1, y: 2 }, 'new-agent-step': { x: 3, y: 4 } };
    expect(knownPositions(positions, CANARY)).toEqual({ wake: { x: 1, y: 2 } });
  });

  it('an all-unknown set of positions filters down to nothing', () => {
    expect(knownPositions({ ghost: { x: 0, y: 0 } }, CANARY)).toEqual({});
  });
});

describe('agentOf', () => {
  const graph: FlowGraph = {
    id: 'a', label: 'a',
    nodes: [
      { id: 'review.model', kind: 'attachment', label: 'review.model', config: { harness: 'claude-code', model: 'claude-opus-5' } },
      { id: 'review', kind: 'step', label: 'review', config: { agent: { access: 'read-only', prompt: 'go', cwd: 'E:/repo' } } },
      { id: 'plain', kind: 'step', label: 'plain' },
    ],
    edges: [{ from: 'review.model', to: 'review', kind: 'model', port: 0, inputPort: 0 }],
  };

  it('reads harness and model from the ATTACHMENT, tier and cwd from the step', () => {
    // The same layout `define.ts#makeAgent` writes and `host/agent-body.ts`
    // reads. Reading it differently here would be a second copy of it.
    expect(agentOf(graph.nodes[1], graph)).toEqual({
      harness: 'claude-code', model: 'claude-opus-5', access: 'read-only', cwd: 'E:/repo',
    });
  });

  it('a step with no config.agent is not an agent step', () => {
    expect(agentOf(graph.nodes[2], graph)).toBeNull();
  });

  it('a missing attachment yields an EMPTY harness, not a guessed one', () => {
    // Which agent runs your work is not a detail, so absence must render as
    // absence -- "(no harness)" on the card -- and never as a default.
    const orphan: FlowGraph = { ...graph, edges: [] };
    expect(agentOf(orphan.nodes[1], orphan)!.harness).toBe('');
  });
});

describe('the run is NOT part of the layout', () => {
  it('graphToFlow carries no run status on a node: the overlay store owns it', () => {
    const { nodes } = graphToFlow(CANARY);
    expect(nodes.every(n => !('status' in (n.data as object)))).toBe(true);
  });

  it('every edge carries the key the executor records its fired/dead state under', () => {
    const { edges } = graphToFlow(CANARY);
    const first = CANARY.edges[0];
    expect(edges[0].data).toMatchObject({ runKey: `${first.from}>${first.to}#${first.kind}:${first.port}:${first.inputPort}` });
    expect(edges[0].type).toBe('flow');
  });

  it('edgeRunKey is from>to#kind:port:inputPort (pinned: the server builds the same string)', () => {
    expect(edgeRunKey({ from: 'a', to: 'b', kind: 'error', port: 1, inputPort: 2 })).toBe('a>b#error:1:2');
  });

  it("DRIFT: the engine's edgeRunKey builds the same shape as the client's", () => {
    const m = /export function edgeRunKey\([^)]*\)[^{]*\{\s*return `([^`]*)`;/.exec(NODE_OUTPUTS_SOURCE);
    expect(m, 'edgeRunKey not found in node-outputs.ts').not.toBeNull();
    // top-level scope: nodeKey(prefix, x) is x, so the template reduces to the client's.
    const template = m![1].replace(/\$\{nodeKey\(prefix, edge\.(from|to)\)\}/g, '$1').replace(/\$\{edge\.(\w+)\}/g, '$1');
    expect(template).toBe('from>to#kind:port:inputPort');
    expect(edgeRunKey({ from: 'from', to: 'to', kind: 'main', port: 0, inputPort: 0 }).replace('main', 'kind').replace(':0:0', ':port:inputPort')).toBe(template);
  });
});

describe('parseSelection', () => {
  it('splits the prefixed form', () => {
    expect(parseSelection('automation:daily-brief')).toEqual({ kind: 'automation', name: 'daily-brief' });
    expect(parseSelection('workflow:lecture')).toEqual({ kind: 'workflow', name: 'lecture' });
  });

  it('reads a bare name as an automation, so a hand-typed URL works', () => {
    expect(parseSelection('daily-brief')).toEqual({ kind: 'automation', name: 'daily-brief' });
  });

  it('round-trips through the path builder', () => {
    const sel = { kind: 'workflow' as const, name: 'lecture' };
    expect(parseSelection(selectionPath(sel).replace('/automations/', ''))).toEqual(sel);
  });

  it('no parameter is no selection', () => {
    expect(parseSelection(undefined)).toBeNull();
  });
});

/**
 * DRIFT. `types/flow.ts` is an unavoidable mirror of the engine's schema: the
 * client cannot import from `scripts/automation/`, which is server-side
 * TypeScript with `.ts` import extensions, its own strict tsconfig and no place
 * in a browser bundle. The root rail permits a mirror only with a guard.
 */
describe('DRIFT: the client\'s kind lists match the engine schema', () => {
  const SCHEMA = SCHEMA_SOURCE;

  /** The string literals of an `as const` array, by name. */
  function constArray(name: string): string[] {
    const m = new RegExp(`export const ${name}[^=]*=\\s*\\[([^\\]]*)\\]`).exec(SCHEMA);
    if (!m) throw new Error(`${name} not found in schema.ts -- has it been renamed?`);
    return [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]);
  }

  it('the nine node kinds', () => {
    expect(constArray('NODE_KINDS')).toEqual([...FLOW_NODE_KINDS]);
  });

  it('the configSchema descriptor fields', () => {
    // The inspector renders only the fields it knows; a field the engine accepts
    // and the client ignores would be a description that silently shows nothing.
    expect(constArray('CONFIG_DESCRIPTOR_FIELDS')).toEqual([...FLOW_CONFIG_DESCRIPTOR_FIELDS]);
  });

  it('the attachment roles', () => {
    expect(constArray('ATTACHMENT_ROLES')).toEqual([...FLOW_ATTACHMENT_ROLES]);
  });

  it('the edge kinds are main, error, then every attachment role', () => {
    // EDGE_KINDS is built by spreading ATTACHMENT_ROLES, so it has no literal
    // list to read; the composition rule is what is asserted.
    expect(SCHEMA).toContain("['main', 'error', ...ATTACHMENT_ROLES]");
    expect([...FLOW_EDGE_KINDS]).toEqual(['main', 'error', ...constArray('ATTACHMENT_ROLES')]);
  });
});


describe('carryPositions: a persons layout survives an edit', () => {
  const at = (id: string, x: number, y: number) =>
    ({ id, position: { x, y }, data: { node: { id, kind: 'step', label: id } } }) as never;
  const edge = (source: string, target: string) => ({ id: `${source}-${target}`, source, target }) as never;

  it('keeps the rendered position of a node that was already on the canvas', () => {
    // dagre would put `a` at 0,0 again; the person dragged it to 500,300.
    const prev = [at('a', 500, 300), at('b', 700, 40)];
    const next = [at('a', 0, 0), at('b', 0, 0), at('c', 0, 0)];
    const out = carryPositions(prev, next, [edge('b', 'c')]);
    expect(out.find((n) => n.id === 'a')!.position).toEqual({ x: 500, y: 300 });
    expect(out.find((n) => n.id === 'b')!.position).toEqual({ x: 700, y: 40 });
  });

  it('places a new node to the right of the existing node it is wired FROM, moving nothing else', () => {
    const prev = [at('a', 100, 100)];
    const out = carryPositions(prev, [at('a', 0, 0), at('c', 0, 0)], [edge('a', 'c')]);
    const c = out.find((n) => n.id === 'c')!.position;
    expect(c.y).toBe(100);
    expect(c.x).toBeGreaterThan(100 + 230); // past a's card width
    expect(out.find((n) => n.id === 'a')!.position).toEqual({ x: 100, y: 100 });
  });

  it('places a new node to the LEFT of the existing node it feeds', () => {
    const out = carryPositions([at('b', 600, 100)], [at('b', 0, 0), at('c', 0, 0)], [edge('c', 'b')]);
    expect(out.find((n) => n.id === 'c')!.position.x).toBeLessThan(600 - 230);
  });

  it('does not stack a new node on top of one already at that spot', () => {
    const prev = [at('a', 100, 100), at('x', 420, 100)];
    const out = carryPositions(prev, [at('a', 0, 0), at('x', 0, 0), at('c', 0, 0)], [edge('a', 'c')]);
    const c = out.find((n) => n.id === 'c')!.position;
    const overlaps = Math.abs(c.x - 420) < 230 && Math.abs(c.y - 100) < 84;
    expect(overlaps).toBe(false);
  });

  it('a new node with no neighbour goes below the existing nodes, not on them', () => {
    const out = carryPositions([at('a', 100, 100)], [at('a', 0, 0), at('n', 0, 0)], []);
    const n = out.find((x) => x.id === 'n')!.position;
    expect(n.y).toBeGreaterThan(100 + 84 - 1);
  });

  it('a SAVED position for a new node beats placement', () => {
    const out = carryPositions([at('a', 100, 100)], [at('a', 0, 0), at('c', 9, 9)], [edge('a', 'c')], { c: { x: 9, y: 9 } });
    expect(out.find((n) => n.id === 'c')!.position).toEqual({ x: 9, y: 9 });
  });

  it('a removed node is dropped, and dagre positions stand when there was nothing before', () => {
    const next = [at('a', 3, 4)];
    expect(carryPositions([at('gone', 1, 1)], next, [])).toEqual(next);
  });
});


describe('layout runs TOP TO BOTTOM for nodes with no saved position', () => {
  const CHAIN: FlowGraph = {
    id: 'chain', label: 'chain',
    nodes: [
      { id: 'a', kind: 'trigger', label: 'a' },
      { id: 'b', kind: 'step', label: 'b' },
      { id: 'c', kind: 'step', label: 'c' },
    ],
    edges: [
      { from: 'a', to: 'b', kind: 'main', port: 0, inputPort: 0 },
      { from: 'b', to: 'c', kind: 'main', port: 0, inputPort: 0 },
    ],
  };
  const at = (g: FlowGraph, id: string, positions?: Record<string, { x: number; y: number }>) =>
    graphToFlow(g, { positions }).nodes.find((n) => n.id === id)!.position;

  // LEFT TO RIGHT BY DEFAULT, like n8n (canvas slice 2): a graph with no saved
  // direction opens running right, its ports on the cards' sides.
  it('a chain runs right by default: each node sits right of the one that feeds it, in one row', () => {
    const a = at(CHAIN, 'a');
    const b = at(CHAIN, 'b');
    const c = at(CHAIN, 'c');
    expect(b.x).toBeGreaterThan(a.x + 60);
    expect(c.x).toBeGreaterThan(b.x + 60);
    expect(Math.abs(a.y - c.y)).toBeLessThan(40);
  });

  it('direction DOWN still descends: each node below the one that feeds it, in one column', () => {
    const pos = (id: string) => graphToFlow(CHAIN, { direction: 'DOWN' }).nodes.find((n) => n.id === id)!.position;
    expect(pos('b').y).toBeGreaterThan(pos('a').y + 60);
    expect(pos('c').y).toBeGreaterThan(pos('b').y + 60);
    expect(Math.abs(pos('a').x - pos('c').x)).toBeLessThan(40);
  });

  it('a branch fans out across the flow: two targets of one node share a column', () => {
    const g: FlowGraph = {
      ...CHAIN,
      nodes: [...CHAIN.nodes, { id: 'd', kind: 'step', label: 'd' }],
      edges: [
        { from: 'a', to: 'b', kind: 'main', port: 0, inputPort: 0 },
        { from: 'a', to: 'd', kind: 'main', port: 1, inputPort: 0 },
      ],
    };
    expect(at(g, 'b').x).toBe(at(g, 'd').x);
    expect(at(g, 'b').y).not.toBe(at(g, 'd').y);
  });

  it('a saved position still wins, and only for that node', () => {
    // Same direction both times: saved positions with no direction read as DOWN (`layoutDirection`).
    const saved = { b: { x: 500, y: 7 } };
    const down = (id: string, positions?: Record<string, { x: number; y: number }>) =>
      graphToFlow(CHAIN, { positions, direction: 'DOWN' }).nodes.find((n) => n.id === id)!.position;
    expect(down('b', saved)).toEqual({ x: 500, y: 7 });
    expect(down('c', saved)).toEqual(down('c'));
  });
});

/**
 * BUILD-24: a branch's children sit in the order its ports are drawn, so the
 * "healthy" port's child is on the healthy side. dagre knows nothing of ports;
 * on a crossing-count tie it kept the LATER sweep's order, which put `broken`
 * under the `healthy` port of the shipped credential-canary.
 */
describe('a node\'s children follow its ports (BUILD-24)', () => {
  const reversed = (g: FlowGraph, nodes: boolean, edges: boolean): FlowGraph => ({
    ...g,
    nodes: nodes ? [...g.nodes].reverse() : g.nodes,
    edges: edges ? [...g.edges].reverse() : g.edges,
  });

  it('portOrderConstraints puts targets left to right in the drawn port order, error port included', () => {
    const f = graphToFlow(CANARY);
    const pairs = portOrderConstraints(f.nodes, f.edges);
    expect(pairs).toContainEqual({ left: 'healthy', right: 'broken' });
    // probe draws `out-error-1` before `out-main-0` (outHandlesOf sorts by id).
    expect(pairs).toContainEqual({ left: 'probe-unreachable', right: 'verdict' });
    // One port, one target: nothing to order.
    expect(pairs.some((p) => p.left === 'record' || p.right === 'record')).toBe(false);
  });

  it('portOrderConstraints never returns a cycle: the first rule stands, the contradicting one is refused', () => {
    // x says a before b; y says b before a. The second is refused, not kept.
    const g: FlowGraph = {
      id: 'x', label: 'x',
      nodes: [
        { id: 'x', kind: 'branch', label: 'x', outputs: ['one', 'two'] },
        { id: 'y', kind: 'branch', label: 'y', outputs: ['one', 'two'] },
        { id: 'a', kind: 'step', label: 'a' },
        { id: 'b', kind: 'step', label: 'b' },
      ],
      edges: [
        { from: 'x', to: 'a', kind: 'main', port: 0, inputPort: 0 },
        { from: 'x', to: 'b', kind: 'main', port: 1, inputPort: 0 },
        { from: 'y', to: 'b', kind: 'main', port: 0, inputPort: 0 },
        { from: 'y', to: 'a', kind: 'main', port: 1, inputPort: 0 },
      ],
    };
    const f = graphToFlow(g);
    expect(portOrderConstraints(f.nodes, f.edges)).toEqual([{ left: 'a', right: 'b' }]);
    // And the layout still places all four.
    expect(f.nodes.every((n) => Number.isFinite(n.position.x))).toBe(true);
  });

  it('two targets on the SAME port are left in the order the layout prefers', () => {
    const g: FlowGraph = {
      id: 's', label: 's',
      nodes: [
        { id: 'a', kind: 'trigger', label: 'a' },
        { id: 'b', kind: 'step', label: 'b' },
        { id: 'c', kind: 'step', label: 'c' },
      ],
      edges: [
        { from: 'a', to: 'b', kind: 'main', port: 0, inputPort: 0 },
        { from: 'a', to: 'c', kind: 'main', port: 0, inputPort: 0 },
      ],
    };
    const f = graphToFlow(g);
    expect(portOrderConstraints(f.nodes, f.edges)).toEqual([]);
  });

  // The ports run top to bottom on a card's right side (RIGHT) and left to right
  // along its bottom (DOWN); either way the children follow the drawn port order.
  it('the first layout puts the healthy child before the broken one, whatever order the file lists them in', () => {
    for (const [direction, axis] of [['RIGHT', 'y'], ['DOWN', 'x']] as const) {
      for (const nodes of [false, true]) {
        for (const edges of [false, true]) {
          const placed = graphToFlow(reversed(CANARY, nodes, edges), { direction }).nodes;
          const p = (id: string) => placed.find((n) => n.id === id)!.position[axis];
          expect(p('healthy'), `${direction} nodes reversed=${nodes} edges reversed=${edges}`).toBeLessThan(p('broken'));
        }
      }
    }
  });
});

describe('typeInfoOf: the label and group of a node type come from the catalog', () => {
  const typed = (over: Partial<FlowGraph['nodes'][number]>): FlowGraph['nodes'][number] => ({ id: 'n', kind: 'step', label: 'n', ...over });

  it('a typed node gets its type label and its catalog group', () => {
    expect(typeInfoOf(typed({ type: 'google' }), CATALOG)).toEqual({ label: 'Google', group: 'read' });
    expect(typeInfoOf(typed({ type: 'if', kind: 'branch' }), CATALOG)).toEqual({ label: 'If', group: 'logic' });
  });

  it('a config-declared agent step (no `type`) is the catalog agent type', () => {
    const agent = typed({ config: { agent: { access: 'full', prompt: 'p' } } });
    expect(typeInfoOf(agent, CATALOG)?.label).toBe('Agent step');
  });

  it('is null without a catalog, without a type, or for a type the catalog does not know (never a guess)', () => {
    expect(typeInfoOf(typed({ type: 'google' }), null)).toBeNull();
    expect(typeInfoOf(typed({}), CATALOG)).toBeNull();
    expect(typeInfoOf(typed({ type: 'nope' }), CATALOG)).toBeNull();
  });

  it('graphToFlow carries it on the node data', () => {
    const g: FlowGraph = { id: 'g', label: 'g', nodes: [typed({ id: 'x', type: 'google' })], edges: [] };
    const withCatalog = graphToFlow(g, { catalog: CATALOG }).nodes[0].data as FlowNodeData;
    expect(withCatalog.typeInfo).toEqual({ label: 'Google', group: 'read' });
    expect((graphToFlow(g).nodes[0].data as FlowNodeData).typeInfo).toBeNull();
  });
});
