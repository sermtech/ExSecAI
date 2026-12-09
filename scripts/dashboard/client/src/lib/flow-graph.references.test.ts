import { describe, it, expect } from 'vitest';

import { graphToFlow, isReferenceEdge, referenceEdges, topologyEdges, visibleReferenceEdges, type ReferenceEdgeData } from './flow-graph';
import type { ReferenceLink } from './api/automations.references';
import type { FlowGraph } from './types';

const GRAPH: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'list', kind: 'step', label: 'list' },
    { id: 'write', kind: 'step', label: 'write' },
    { id: 'memo', kind: 'note', label: 'memo' },
  ],
  edges: [
    { from: 'wake', to: 'list', kind: 'main', port: 0, inputPort: 0 },
    { from: 'list', to: 'write', kind: 'main', port: 0, inputPort: 0 },
  ],
};

const ref = (over: Partial<ReferenceLink>): ReferenceLink => ({
  from: 'list', to: 'write', setting: 'prompt', expr: 'list.body', root: 'node', upstream: true, problem: null, ...over,
});

describe('referenceEdges', () => {
  it('draws one line from the source to the consumer, marked as a reference and inert', () => {
    const [e] = referenceEdges([ref({})], GRAPH);
    expect(e).toMatchObject({ source: 'list', target: 'write', type: 'reference', selectable: false, deletable: false, focusable: false, reconnectable: false });
    expect((e.data as ReferenceEdgeData).role).toBe('reference');
    expect(isReferenceEdge(e)).toBe(true);
  });

  it('merges every setting of one pair into a single line', () => {
    const edges = referenceEdges([ref({ setting: 'prompt' }), ref({ setting: 'agent.prompt', expr: 'list.n' })], GRAPH);
    expect(edges).toHaveLength(1);
    expect((edges[0].data as ReferenceEdgeData).settings.map((s) => s.setting)).toEqual(['prompt', 'agent.prompt']);
  });

  it('skips what cannot be drawn: no source, itself, an unknown node, a note', () => {
    const edges = referenceEdges([
      ref({ from: null, root: 'item' }),
      ref({ from: 'write' }),
      ref({ from: 'ghost', upstream: false, problem: 'node "ghost" does not exist' }),
      ref({ from: 'memo', upstream: false, problem: 'note "memo" produces no output' }),
    ], GRAPH);
    expect(edges).toEqual([]);
  });

  it('a reference the loader would refuse carries the problem text the server gave', () => {
    const [e] = referenceEdges([ref({ from: 'write', to: 'list', upstream: false, problem: 'node "write" is not upstream of "list"' })], GRAPH);
    expect((e.data as ReferenceEdgeData).problem).toBe('node "write" is not upstream of "list"');
  });

  it('upstream:false with no text still reads as a problem', () => {
    const [e] = referenceEdges([ref({ upstream: false, problem: null })], GRAPH);
    expect((e.data as ReferenceEdgeData).problem).toBe('not upstream');
  });
});

describe('reference lines are not flow edges', () => {
  it('topologyEdges drops them, so a delete or a save never sees one', () => {
    const flow = graphToFlow(GRAPH).edges;
    const mixed = [...flow, ...referenceEdges([ref({})], GRAPH)];
    expect(mixed.length).toBe(flow.length + 1);
    expect(topologyEdges(mixed)).toEqual(flow);
  });

  it('graphToFlow never produces one, whatever the graph says', () => {
    expect(graphToFlow(GRAPH).edges.some(isReferenceEdge)).toBe(false);
  });
});

describe('visibleReferenceEdges', () => {
  const edges = referenceEdges([ref({}), ref({ from: 'wake', to: 'list', root: 'trigger', expr: 'trigger.x' })], GRAPH);

  it('toggle on: all of them', () => {
    expect(visibleReferenceEdges(edges, true, null)).toHaveLength(2);
  });

  it('toggle off, nothing selected: none', () => {
    expect(visibleReferenceEdges(edges, false, null)).toEqual([]);
  });

  it('toggle off, a node selected: only the lines touching it', () => {
    expect(visibleReferenceEdges(edges, false, 'write').map((e) => e.id)).toEqual(['ref:list>write']);
    expect(visibleReferenceEdges(edges, false, 'list').map((e) => e.id).sort()).toEqual(['ref:list>write', 'ref:wake>list']);
  });
});
