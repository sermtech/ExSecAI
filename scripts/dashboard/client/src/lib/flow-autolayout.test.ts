import { describe, it, expect } from 'vitest';
import type { Edge, Node } from '@xyflow/react';

import { graphToFlow } from './flow-graph';
import { tidyLayout } from './flow-autolayout';
import type { FlowGraph } from './types/flow';

/**
 * Tidy is judged on what a person sees: does the arrangement fit the canvas it is
 * shown in, and do edges still leave from the port they name. A long straight
 * chain is the shape that made the old layout a 4,000px strip (meeting-prep, 31
 * nodes, measured 2026-10-18), so it is the case that matters.
 */

const W = 230;
const H = 84;

function chain(n: number): FlowGraph {
  const nodes = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, kind: i === 0 ? 'trigger' : 'step', label: `n${i}` } as FlowGraph['nodes'][number]));
  const edges = nodes.slice(1).map((nd, i) => ({ from: `n${i}`, to: nd.id, kind: 'main', port: 0, inputPort: 0 } as FlowGraph['edges'][number]));
  return { id: 'chain', label: 'chain', nodes, edges };
}

function measured(nodes: Node[]): Node[] {
  return nodes.map((n) => ({ ...n, measured: { width: W, height: H } }));
}

function bounds(pos: Record<string, { x: number; y: number }>) {
  const xs = Object.values(pos).map((p) => p.x);
  const ys = Object.values(pos).map((p) => p.y);
  return { w: Math.max(...xs) - Math.min(...xs) + W, h: Math.max(...ys) - Math.min(...ys) + H };
}

const overlaps = (pos: Record<string, { x: number; y: number }>) => {
  const all = Object.values(pos);
  return all.some((a, i) => all.some((b, j) => j > i && a.x < b.x + W && b.x < a.x + W && a.y < b.y + H && b.y < a.y + H));
};

describe('tidyLayout', () => {
  const flow = graphToFlow(chain(30));
  const nodes = measured(flow.nodes);
  const edges: Edge[] = flow.edges;

  it('without wrapping, a 30-node chain is one long column (top to bottom) or row (left to right)', async () => {
    const down = bounds((await tidyLayout(nodes, edges, { direction: 'DOWN', wrap: false, spacing: 'compact', aspectRatio: 1.3 })).positions);
    expect(down.h).toBeGreaterThan(down.w * 8);
    const right = bounds((await tidyLayout(nodes, edges, { direction: 'RIGHT', wrap: false, spacing: 'compact', aspectRatio: 1.3 })).positions);
    expect(right.w).toBeGreaterThan(right.h * 8);
  });

  it('WRAPPED, the same chain folds to roughly the canvas shape -- in both directions', async () => {
    for (const direction of ['DOWN', 'RIGHT'] as const) {
      const b = bounds((await tidyLayout(nodes, edges, { direction, wrap: true, spacing: 'compact', aspectRatio: 1.3 })).positions);
      const ratio = b.w / b.h;
      expect(ratio, `${direction}: ${b.w}x${b.h}`).toBeGreaterThan(0.5);
      expect(ratio, `${direction}: ${b.w}x${b.h}`).toBeLessThan(3);
    }
  });

  it('places every node, and no two cards overlap', async () => {
    for (const wrap of [false, true]) {
      const pos = (await tidyLayout(nodes, edges, { direction: 'DOWN', wrap, spacing: 'compact', aspectRatio: 1.3 })).positions;
      expect(Object.keys(pos).sort()).toEqual(nodes.map((n) => n.id).sort());
      expect(overlaps(pos)).toBe(false);
    }
  });

  it('comfortable spacing spreads the same graph further than compact', async () => {
    const compact = bounds((await tidyLayout(nodes, edges, { direction: 'DOWN', wrap: false, spacing: 'compact', aspectRatio: 1.3 })).positions);
    const roomy = bounds((await tidyLayout(nodes, edges, { direction: 'DOWN', wrap: false, spacing: 'comfortable', aspectRatio: 1.3 })).positions);
    expect(roomy.h).toBeGreaterThan(compact.h);
  });

  it("keeps a branch's ports in the card's order: the first output's target sits before the second's", async () => {
    const g: FlowGraph = {
      id: 'b', label: 'b',
      nodes: [
        { id: 'wake', kind: 'trigger', label: 'wake' },
        { id: 'verdict', kind: 'branch', label: 'verdict', outputs: ['healthy', 'broken'] },
        { id: 'healthy', kind: 'step', label: 'healthy' },
        { id: 'broken', kind: 'step', label: 'broken' },
      ] as FlowGraph['nodes'],
      edges: [
        { from: 'wake', to: 'verdict', kind: 'main', port: 0, inputPort: 0 },
        // Listed in REVERSE so model order cannot be what puts them in place.
        { from: 'verdict', to: 'broken', kind: 'main', port: 1, inputPort: 0 },
        { from: 'verdict', to: 'healthy', kind: 'main', port: 0, inputPort: 0 },
      ] as FlowGraph['edges'],
    };
    const f = graphToFlow(g);
    const down = (await tidyLayout(measured(f.nodes), f.edges, { direction: 'DOWN', wrap: false, spacing: 'compact', aspectRatio: 1.3 })).positions;
    expect(down.healthy.x).toBeLessThan(down.broken.x);
    const right = (await tidyLayout(measured(f.nodes), f.edges, { direction: 'RIGHT', wrap: false, spacing: 'compact', aspectRatio: 1.3 })).positions;
    expect(right.healthy.y).toBeLessThan(right.broken.y);
  });

  it('keeps the port order on the full canary shape (error port, merge below), wrapped or not, in any file order (BUILD-24)', async () => {
    // Measured 2026-10-27: ELK's FIXED_POS ports already hold this; the defect
    // was the dagre first layout. Pinned so a change to the ELK options cannot
    // quietly lose it.
    const nodes: FlowGraph['nodes'] = [
      { id: 'wake', kind: 'trigger', label: 'wake' },
      { id: 'probe', kind: 'step', label: 'probe', canFail: true },
      { id: 'probe-unreachable', kind: 'step', label: 'probe-unreachable' },
      { id: 'verdict', kind: 'branch', label: 'verdict', outputs: ['healthy', 'broken'] },
      { id: 'healthy', kind: 'step', label: 'healthy' },
      { id: 'broken', kind: 'step', label: 'broken' },
      { id: 'record', kind: 'merge', label: 'record' },
    ];
    const edges: FlowGraph['edges'] = [
      { from: 'wake', to: 'probe', kind: 'main', port: 0, inputPort: 0 },
      { from: 'probe', to: 'probe-unreachable', kind: 'error', port: 1, inputPort: 0 },
      { from: 'probe', to: 'verdict', kind: 'main', port: 0, inputPort: 0 },
      { from: 'probe-unreachable', to: 'verdict', kind: 'main', port: 0, inputPort: 0 },
      { from: 'verdict', to: 'healthy', kind: 'main', port: 0, inputPort: 0 },
      { from: 'verdict', to: 'broken', kind: 'main', port: 1, inputPort: 0 },
      { from: 'healthy', to: 'record', kind: 'main', port: 0, inputPort: 0 },
      { from: 'broken', to: 'record', kind: 'main', port: 0, inputPort: 0 },
    ];
    for (const flip of [false, true]) {
      const f = graphToFlow({ id: 'c', label: 'c', nodes: flip ? [...nodes].reverse() : nodes, edges: flip ? [...edges].reverse() : edges });
      for (const direction of ['DOWN', 'RIGHT'] as const) {
        for (const wrap of [false, true]) {
          const pos = (await tidyLayout(measured(f.nodes), f.edges, { direction, wrap, spacing: 'compact', aspectRatio: 1.3 })).positions;
          const axis = direction === 'DOWN' ? 'x' : 'y';
          expect(pos.healthy[axis], `${direction} wrap=${wrap} flip=${flip}`).toBeLessThan(pos.broken[axis]);
        }
      }
    }
  });
});

/**
 * NESTED nodes (a workflow phase holding its branches). React Flow places a child
 * RELATIVE to its parent, so that is what Tidy must return -- the old editor fed
 * whole-canvas coordinates to children and they landed far from their phase.
 */
describe('tidyLayout with parents', () => {
  const box = (id: string, extra: Partial<Node> = {}): Node => ({ id, position: { x: 0, y: 0 }, data: {}, measured: { width: W, height: H }, ...extra });
  const nodes: Node[] = [
    box('p1', { measured: undefined }),
    box('b1', { parentId: 'p1' }),
    box('b2', { parentId: 'p1' }),
    box('gate'),
    box('p2', { measured: undefined }),
    box('b3', { parentId: 'p2' }),
  ];
  const edges: Edge[] = [
    { id: 'e1', source: 'b1', target: 'gate' },
    { id: 'e2', source: 'b2', target: 'gate' },
    { id: 'e3', source: 'gate', target: 'p2' },
  ];

  it("a parent with ONE child wired to a node outside it (a single-branch phase into its gate) lays out", async () => {
    // ELK's INCLUDE_CHILDREN pass threw "reading 'a'" on exactly this shape (the lecture
    // workflow's Final Package phase), so edges that leave a parent are ranked between
    // the parent and the outside node instead.
    const lone: Node[] = [box('p', { measured: undefined }), box('only', { parentId: 'p' }), box('g'), box('q', { measured: undefined }), box('qa', { parentId: 'q' }), box('qb', { parentId: 'q' })];
    const wires: Edge[] = [
      { id: 'w1', source: 'only', target: 'g' },
      { id: 'w2', source: 'g', target: 'q' },
    ];
    for (const direction of ['DOWN', 'RIGHT'] as const) {
      const { positions, sizes } = await tidyLayout(lone, wires, { direction, wrap: false, spacing: 'compact', aspectRatio: 1.3, container: { top: 40, side: 12, minWidth: 0 } });
      expect(positions.only.x + W).toBeLessThanOrEqual(sizes.p.width);
      const axis = direction === 'DOWN' ? 'y' : 'x';
      expect(positions.g[axis]).toBeGreaterThan(positions.p[axis]);
      expect(positions.q[axis]).toBeGreaterThan(positions.g[axis]);
    }
  });

  it('WRAP on with parents does not throw, and still keeps children inside', async () => {
    for (const direction of ['DOWN', 'RIGHT'] as const) {
      const { positions, sizes } = await tidyLayout(nodes, edges, { direction, wrap: true, spacing: 'compact', aspectRatio: 1.3, container: { top: 40, side: 12, minWidth: 0 } });
      expect(positions.b3.x + W).toBeLessThanOrEqual(sizes.p2.width);
    }
  });

  for (const direction of ['DOWN', 'RIGHT'] as const) {
    it(`${direction}: children sit INSIDE their parent, in parent-relative coordinates, and the parent is sized to hold them`, async () => {
      const { positions, sizes } = await tidyLayout(nodes, edges, { direction, wrap: false, spacing: 'compact', aspectRatio: 1.3, container: { top: 40, side: 12, minWidth: 0 } });
      for (const [child, parent] of [['b1', 'p1'], ['b2', 'p1'], ['b3', 'p2']]) {
        const c = positions[child];
        const s = sizes[parent];
        expect(s, parent).toBeDefined();
        expect(c.x, child).toBeGreaterThanOrEqual(0);
        expect(c.y, child).toBeGreaterThanOrEqual(40);
        expect(c.x + W, child).toBeLessThanOrEqual(s.width);
        expect(c.y + H, child).toBeLessThanOrEqual(s.height);
      }
      expect(sizes.gate).toBeUndefined();
      // The flow runs phase 1 -> gate -> phase 2 in the chosen direction.
      const axis = direction === 'DOWN' ? 'y' : 'x';
      expect(positions.gate[axis]).toBeGreaterThan(positions.p1[axis]);
      expect(positions.p2[axis]).toBeGreaterThan(positions.gate[axis]);
      // Parallel branches sit ACROSS the flow: side by side going down, stacked going right.
      const across = direction === 'DOWN' ? 'x' : 'y';
      expect(positions.b1[across]).not.toBe(positions.b2[across]);
    });
  }
});
