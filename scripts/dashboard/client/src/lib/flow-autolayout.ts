/**
 * TIDY: one ELK pass over the canvas as it is drawn now, run only when a person
 * presses Tidy -- never on load, never on a graph change (`flow-graph.ts#layout`
 * still places a graph that has no saved positions).
 *
 * WHY ELK AND NOT THE DAGRE PASS THAT PLACES A NEW GRAPH: dagre cannot WRAP. A
 * long chain stays a single strip, and the measured cost on the shipped
 * templates (2026-10-18) was a 715x4262px column for meeting-prep that "fit
 * whole graph" could only show at 19%. ELK's layered algorithm folds long chains
 * into rows or columns towards the canvas's own aspect ratio (65-70% for the
 * same graph), and pins edges to the exact port they leave from.
 *
 * Loaded on demand: elkjs is ~1.5MB and nothing needs it until Tidy is pressed.
 * It runs on the main thread; a web worker is the step to take if graphs grow
 * past a few hundred nodes.
 */
import { createContext } from 'react';
import type { Edge, Node } from '@xyflow/react';

import { NODE_TILE, type FlowNodeData } from './flow-graph';

/** Which way the flow runs: inputs on top and outputs below, or inputs left and outputs right. */
export type FlowDirection = 'DOWN' | 'RIGHT';

/**
 * The cards read their port sides from here. Both canvases always provide it; the
 * default is the automations canvas's own (`flow-graph.ts#layoutDirection`), so a card
 * outside a provider agrees with the layout. `/workflows` provides DOWN on purpose.
 */
export const FlowDirectionContext = createContext<FlowDirection>('RIGHT');

export interface TidyOptions {
  direction: FlowDirection;
  /** Fold long chains into rows (left to right) or columns (top to bottom) to fit `aspectRatio`. */
  wrap: boolean;
  spacing: 'compact' | 'comfortable';
  /** Width over height of the canvas the result will be shown in. */
  aspectRatio: number;
  /**
   * How a PARENT (a node other nodes name as `parentId`) frames its children: room
   * for its header on top, a margin on the other sides, and the narrowest it may be.
   */
  container?: { top: number; side: number; minWidth: number };
}

export interface TidyResult {
  /** Top-left per node; a child's is RELATIVE to its parent, as React Flow wants it. */
  positions: Record<string, { x: number; y: number }>;
  /** The size ELK gave each parent, so it encloses its children. Absent for a leaf. */
  sizes: Record<string, { width: number; height: number }>;
}

const SPACING = {
  compact: { node: 24, layer: 40 },
  comfortable: { node: 48, layer: 80 },
} as const;

/** Used only for a card not yet measured; a live canvas has measured every card it draws. */
const FALLBACK = { width: NODE_TILE.width, height: NODE_TILE.height };

const DEFAULT_CONTAINER = { top: 16, side: 16, minWidth: 0 };

/** Where each port sits on its card, as a fraction of the side -- the same spread `FlowNodeCard` draws. */
const spread = (i: number, n: number) => (i + 1) / (n + 1);

interface ElkNodeIn {
  id: string;
  width?: number;
  height?: number;
  ports?: Array<{ id: string; x: number; y: number; width: number; height: number; layoutOptions: Record<string, string> }>;
  layoutOptions?: Record<string, string>;
  children?: ElkNodeIn[];
}

interface ElkNodeOut {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  children?: ElkNodeOut[];
}

/**
 * New positions for every node, plus a size for every parent. Edges between
 * nodes not in `nodes` (and reference lines, which are not topology) are ignored.
 */
export async function tidyLayout(nodes: Node[], edges: Edge[], opts: TidyOptions): Promise<TidyResult> {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
  const elk = new ELK();
  const down = opts.direction === 'DOWN';
  const gap = SPACING[opts.spacing];
  const box = opts.container ?? DEFAULT_CONTAINER;
  const ids = new Set(nodes.map((n) => n.id));
  const kids = new Map<string, Node[]>();
  for (const n of nodes) {
    if (n.parentId && ids.has(n.parentId)) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
  }

  // Applied at the root AND inside every parent, so a parent's children follow
  // the same direction and spacing as the graph around it.
  const flowOptions: Record<string, string> = {
    'elk.algorithm': 'layered',
    'elk.direction': opts.direction,
    'elk.spacing.nodeNode': String(gap.node),
    'elk.layered.spacing.nodeNodeBetweenLayers': String(gap.layer),
    'elk.spacing.edgeNode': '16',
    'elk.layered.spacing.edgeNodeBetweenLayers': '16',
    'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
    // Keep the author's order where the graph does not force another.
    'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  };

  const portIds = new Set<string>();
  const toElk = (n: Node): ElkNodeIn => {
    const inside = kids.get(n.id);
    if (inside) {
      // A PARENT is sized by ELK around its children; its own measured size is
      // whatever the last layout gave it, so it is not an input here.
      return {
        id: n.id,
        layoutOptions: {
          ...flowOptions,
          'elk.padding': `[top=${box.top},left=${box.side},bottom=${box.side},right=${box.side}]`,
          'elk.nodeSize.constraints': '[MINIMUM_SIZE]',
          'elk.nodeSize.minimum': `(${box.minWidth}, ${box.top + box.side})`,
          // Children with no edges between them (a phase's parallel branches) share
          // ONE layer, so they sit across the flow; packed as separate components
          // they stacked along it.
          'elk.separateConnectedComponents': 'false',
        },
        children: inside.map(toElk),
      };
    }
    const width = n.measured?.width ?? FALLBACK.width;
    const height = n.measured?.height ?? FALLBACK.height;
    const data = n.data as Partial<FlowNodeData>;
    const ins = data.inHandles ?? [];
    const outs = data.outHandles ?? [];
    // FIXED_POS: each port exactly where the card draws its handle, so ELK
    // orders a branch's targets by the port they hang from. A node that names
    // no handles (a workflow phase, branch or gate) gets none.
    const ports = [
      ...ins.map((h, i) => ({
        id: `${n.id}::${h.id}`,
        x: down ? width * spread(i, ins.length) : 0,
        y: down ? 0 : height * spread(i, ins.length),
        width: 1, height: 1,
        layoutOptions: { 'elk.port.side': down ? 'NORTH' : 'WEST' },
      })),
      ...outs.map((h, i) => ({
        id: `${n.id}::${h.id}`,
        x: down ? width * spread(i, outs.length) : width,
        y: down ? height : height * spread(i, outs.length),
        width: 1, height: 1,
        layoutOptions: { 'elk.port.side': down ? 'SOUTH' : 'EAST' },
      })),
    ];
    for (const p of ports) portIds.add(p.id);
    return { id: n.id, width, height, ports, layoutOptions: { 'elk.portConstraints': 'FIXED_POS' } };
  };
  const children = nodes.filter((n) => !n.parentId || !ids.has(n.parentId)).map(toElk);

  // AN EDGE THAT LEAVES A PARENT IS RANKED BETWEEN THE PARENTS. ELK's one-pass
  // hierarchy mode (INCLUDE_CHILDREN) threw "reading 'a'" whenever a parent's
  // ONLY child was wired outside it -- a single-branch workflow phase into its
  // gate. So `branch -> gate` is laid out as `phase -> gate`, each parent lays out
  // its own children, and React Flow still draws the real edge from the branch.
  const parentOf = (id: string) => nodes.find((n) => n.id === id)?.parentId;
  const chain = (id: string) => {
    const out = [id];
    for (let p = parentOf(id); p && ids.has(p); p = parentOf(p)) out.push(p);
    return out;
  };
  const lifted = new Map<string, { id: string; sources: string[]; targets: string[] }>();
  for (const e of edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) continue;
    const up = chain(e.source);
    const down = chain(e.target);
    // The nearest ancestors of each end that are SIBLINGS (share a parent, or both top level).
    let s = 0;
    let t = 0;
    const sameParent = () => (parentOf(up[s]) ?? null) === (parentOf(down[t]) ?? null);
    while (!sameParent()) {
      if (up.length - s >= down.length - t) s += 1;
      else t += 1;
    }
    if (up[s] === down[t]) continue; // a parent wired to its own child: nothing to rank
    const crossed = s > 0 || t > 0;
    const from = `${e.source}::${e.sourceHandle}`;
    const to = `${e.target}::${e.targetHandle}`;
    const edge = crossed
      ? { id: `${up[s]}->${down[t]}`, sources: [up[s]], targets: [down[t]] }
      : { id: e.id, sources: [portIds.has(from) ? from : e.source], targets: [portIds.has(to) ? to : e.target] };
    lifted.set(edge.id, edge);
  }
  const elkEdges = [...lifted.values()];

  const result = await elk.layout({
    id: 'root',
    layoutOptions: {
      ...flowOptions,
      'elk.separateConnectedComponents': 'true',
      'elk.aspectRatio': String(opts.aspectRatio),
      ...(opts.wrap ? { 'elk.layered.wrapping.strategy': 'MULTI_EDGE' } : {}),
    },
    children,
    edges: elkEdges,
  }) as ElkNodeOut;

  const out: TidyResult = { positions: {}, sizes: {} };
  const walk = (list: ElkNodeOut[] | undefined) => {
    for (const c of list ?? []) {
      // ELK already gives a child's position relative to its parent.
      out.positions[c.id] = { x: c.x ?? 0, y: c.y ?? 0 };
      if (c.children?.length) {
        out.sizes[c.id] = { width: c.width ?? 0, height: c.height ?? 0 };
        walk(c.children);
      }
    }
  };
  walk(result.children);
  return out;
}
