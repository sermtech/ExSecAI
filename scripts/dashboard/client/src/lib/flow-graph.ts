/**
 * `FlowGraph` -> React Flow nodes and edges, laid out with dagre.
 *
 * ---------------------------------------------------------------------------
 * WHY NOT `workflow-editor-utils.ts`
 * ---------------------------------------------------------------------------
 *
 * That module's edges carry no `sourceHandle`, so a branch's named outputs and a
 * gate's pass/fail ports are unrepresentable in it -- and drawing those is most
 * of what this canvas is for. Its first layout is also written around
 * phase/branch/gate node TYPES with fixed sizes. Sharing either would mean
 * teaching it a second vocabulary, which is how one module comes to serve two
 * models badly.
 *
 * What IS shared is dagre for the first layout, the React Flow runtime, and the
 * Tidy (`components/flow/TidyControl.tsx` over `lib/flow-autolayout.ts`), which
 * both canvases use.
 *
 * ---------------------------------------------------------------------------
 * PORTS ARE THE POINT
 * ---------------------------------------------------------------------------
 *
 * An edge leaves its source on a PORT. `verdict --port 1--> broken` is the whole
 * meaning of a branch, and `probe --error/port 1--> handler` is a failure path
 * that must not be drawn as if it were the happy one. So each source port
 * becomes a distinct React Flow handle id (`out-main-1`, `out-error-1`), and the
 * edge names it. Collapsing them would draw a correct-looking graph of a
 * different automation.
 */

import dagre from '@dagrejs/dagre';
import { MarkerType, type Edge, type Node } from '@xyflow/react';

import type { ReferenceLink } from './api/automations.references';
import type { FlowDirection } from './flow-autolayout';
import type { CatalogGroup, FlowEdge, FlowGraph, FlowNode, FlowNodeKind, NodeCatalog } from './types';

/** Gaps used when a new node is placed by hand rather than by dagre (`layout`'s ranksep / nodesep). */
const GAP = 90;
const NODE_GAP = 34;

/**
 * The n8n tile `FlowNodeCard` draws for every kind but a note: a `tile`-px square
 * with a fixed-height label block under it. The box is the SAME for every node,
 * so dagre and ELK, which align boxes, line the tiles up too.
 */
export const NODE_TILE = { tile: 100, width: 150, height: 164 } as const; // height: tile + two 16px label lines + a 12px subtitle

/** Rendered size per kind, so dagre reserves the right room. */
const TILE_SIZE = { w: NODE_TILE.width, h: NODE_TILE.height };
const SIZE: Record<FlowNodeKind, { w: number; h: number }> = {
  trigger: TILE_SIZE,
  step: TILE_SIZE,
  branch: TILE_SIZE,
  merge: TILE_SIZE,
  subgraph: TILE_SIZE,
  loop: TILE_SIZE,
  wait: TILE_SIZE,
  attachment: TILE_SIZE,
  note: { w: 230, h: 76 },
};

/** The handle id an edge leaves its source by. One per (kind, port) pair. */
export const sourceHandleId = (edge: Pick<FlowEdge, 'kind' | 'port'>) =>
  `out-${edge.kind}-${edge.port}`;

/** The handle id an edge arrives at. One per input port. */
export const targetHandleId = (edge: Pick<FlowEdge, 'inputPort'>) => `in-${edge.inputPort}`;

/**
 * The key an edge is known by in a run: `from>to#kind:port:inputPort`.
 *
 * The EXECUTOR writes fired/dead state under this key (top-level scope), so the
 * canvas draws what it recorded instead of re-deriving which port a branch took.
 * A drift test pins this against the server's builder; change neither alone.
 */
export const edgeRunKey = (e: Pick<FlowEdge, 'from' | 'to' | 'kind' | 'port' | 'inputPort'>) =>
  `${e.from}>${e.to}#${e.kind}:${e.port}:${e.inputPort}`;

/** One output port of a node. `wired` is false for a port with no edge leaving it yet -- the card offers a "+" on those. */
export interface OutHandle { id: string; kind: string; port: number; label: string | null; wired: boolean }

/** Every source handle a node needs, derived from the edges that leave it. */
export function outHandlesOf(node: FlowNode, edges: FlowEdge[]) {
  const seen = new Map<string, OutHandle>();
  for (const e of edges) {
    if (e.from !== node.id) continue;
    const id = sourceHandleId(e);
    if (seen.has(id)) continue;
    seen.set(id, {
      id,
      kind: e.kind,
      port: e.port,
      wired: true,
      // A branch's own names beat an index. `healthy | broken` is what the
      // author wrote and what the plan renderer prints; "1" is what a reader
      // then has to decode.
      label: e.kind === 'error' ? 'error' : node.outputs?.[e.port] ?? (e.port > 0 ? String(e.port) : null),
    });
  }
  // Every DECLARED output gets a handle even with no edge drawn to it yet --
  // a branch or loop's ports are known from `node.outputs` before anything is
  // wired, and a canvas that can only connect from an already-used port could
  // never wire a fresh one. Same for `canFail`'s error port.
  if ((node.kind === 'branch' || node.kind === 'loop') && node.outputs) {
    node.outputs.forEach((label, port) => {
      const id = sourceHandleId({ kind: 'main', port });
      if (!seen.has(id)) seen.set(id, { id, kind: 'main', port, label, wired: false });
    });
  }
  if (node.canFail) {
    const id = sourceHandleId({ kind: 'error', port: 1 });
    if (!seen.has(id)) seen.set(id, { id, kind: 'error', port: 1, label: 'error', wired: false });
  }

  // A node with no MAIN handle yet still gets one, so it can be connected
  // later -- checked by kind rather than by total emptiness, or a `canFail`
  // step with no edges would show only its error port and lose the plain
  // output every other step has by default.
  if (![...seen.values()].some((h) => h.kind === 'main')) {
    seen.set('out-main-0', { id: 'out-main-0', kind: 'main', port: 0, label: null, wired: false });
  }
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Every target handle a node needs. */
export function inHandlesOf(node: FlowNode, edges: FlowEdge[]) {
  const ports = new Set<number>();
  for (const e of edges) if (e.to === node.id) ports.add(e.inputPort);
  if (ports.size === 0) ports.add(0);
  return [...ports].sort((a, b) => a - b).map((port) => ({ id: `in-${port}`, port }));
}

/** What a typed node IS, from the catalog: the type's label and the group whose icon the card wears. */
export interface NodeTypeInfo {
  label: string;
  group: CatalogGroup;
}

/**
 * The catalog entry for a node, or null. A node names its type in `type`; a
 * config-declared agent step has none (its shape is `config.agent`), and is the
 * catalog's `agent` type. Null -- never a guess -- for an untyped node, a type the
 * catalog does not know, or no catalog, so the card falls back to the node's kind.
 */
export function typeInfoOf(node: FlowNode, catalog: NodeCatalog | null | undefined): NodeTypeInfo | null {
  if (!catalog) return null;
  const isAgentStep = node.type === undefined && typeof node.config?.['agent'] === 'object' && node.config['agent'] !== null;
  const wanted = node.type ?? (isAgentStep ? 'agent' : undefined);
  const found = wanted === undefined ? undefined : catalog.types.find((t) => t.type === wanted);
  return found ? { label: found.label, group: found.group } : null;
}

export interface FlowNodeData extends Record<string, unknown> {
  node: FlowNode;
  /** The node type's label and group from the catalog; null when it has no catalog entry. */
  typeInfo: NodeTypeInfo | null;
  outHandles: ReturnType<typeof outHandlesOf>;
  inHandles: ReturnType<typeof inHandlesOf>;
  /** Whether this node's body lives in `bodies.ts` -- an opaque box on the canvas. */
  hasBody: boolean;
  /** The `model` attachment feeding it, when it is a config-declared agent step. */
  agent: { harness: string; model: string | null; access: string; cwd: string | null } | null;
}

/**
 * The `model` attachment feeding a node, or undefined.
 *
 * Mirrors `host/agent-body.ts#modelAttachmentOf`. A model is a NODE wired to a
 * step by a `model` edge, not a field on the step -- which is why the inspector
 * needs the attachment ITSELF and not just its values: changing the model is a
 * write to that node, and a save that rewrote the step instead would look
 * entirely correct and change nothing the engine reads.
 */
export function modelAttachmentOf(nodeId: string, graph: FlowGraph): FlowNode | undefined {
  const edge = graph.edges.find((e) => e.kind === 'model' && e.to === nodeId);
  return edge ? graph.nodes.find((n) => n.id === edge.from) : undefined;
}

/**
 * A node's agent settings, read the way `agent-body.ts` reads them.
 *
 * Harness and model come from the `model` ATTACHMENT joined by a `model` edge;
 * the tier, cwd and timeout from `config.agent`. Reading them differently here
 * would be a second copy of that layout.
 */
export function agentOf(node: FlowNode, graph: FlowGraph): FlowNodeData['agent'] {
  const cfg = node.config?.['agent'];
  if (!cfg || typeof cfg !== 'object') return null;
  const settings = cfg as Record<string, unknown>;
  const ac = (modelAttachmentOf(node.id, graph)?.config ?? {}) as Record<string, unknown>;
  return {
    harness: typeof ac['harness'] === 'string' ? ac['harness'] : '',
    model: typeof ac['model'] === 'string' ? ac['model'] : null,
    access: typeof settings['access'] === 'string' ? settings['access'] : '',
    cwd: typeof settings['cwd'] === 'string' ? settings['cwd'] : null,
  };
}

/**
 * The freshly laid-out nodes, with the previous selection carried across.
 *
 * A RE-LAY MUST NOT CLOSE THE INSPECTOR. The canvas re-lays whenever the graph
 * changes identity, which is every `automation-graph` push -- including the one
 * our own save causes. `graphToFlow` emits nodes with no `selected` flag, so
 * without this the push deselects the node, `onSelectionChange` reports nothing
 * selected, the page drops it, and the inspector unmounts -- taking any unsaved
 * draft with it, silently.
 *
 * Returns `next` UNCHANGED when nothing was selected, because the effect feeds
 * this straight back into `setNodes` and a fresh array every time is how the
 * re-lay loop started the last time this went wrong.
 */
export function carrySelection(prev: Node[], next: Node[]): Node[] {
  const selected = new Set(prev.filter((n) => n.selected).map((n) => n.id));
  if (selected.size === 0) return next;
  return next.map((n) => (selected.has(n.id) ? { ...n, selected: true } : n));
}

/**
 * The freshly laid-out nodes, with every position a person can already SEE kept.
 *
 * WHY: `graphToFlow` runs dagre over the whole graph, and the canvas re-lays on
 * every graph change -- so wiring one new edge re-placed every node without a
 * saved position, and the card a person was about to drag had moved. Once a node
 * has been rendered at a position in this session, that position stands, dragged
 * or not; positions still PERSIST only through `PUT /layout`, for ids the saved
 * graph knows (`knownPositions`).
 *
 * A node not on the canvas before is PLACED, not laid out: beside the first
 * existing node it is wired to (right of what feeds its source, left of what it
 * feeds), pushed down past anything already there; with no neighbour, below
 * everything. A `saved` position beats both. Nothing existing moves.
 */
export function carryPositions(
  prev: Node[],
  next: Node[],
  edges: Edge[],
  saved?: Record<string, { x: number; y: number }>,
  hints?: Record<string, { x: number; y: number }>,
): Node[] {
  const before = new Map(prev.map((n) => [n.id, n]));
  const sizeOf = (n: Node) => SIZE[(n.data as FlowNodeData).node.kind] ?? SIZE.step;
  const placed: Node[] = next.filter((n) => before.has(n.id)).map((n) => ({ ...n, position: before.get(n.id)!.position }));
  const byId = new Map(placed.map((n) => [n.id, n]));

  const collides = (x: number, y: number, w: number, h: number) => placed.some((o) => {
    const os = sizeOf(o);
    return x < o.position.x + os.w && o.position.x < x + w && y < o.position.y + os.h && o.position.y < y + h;
  });

  const out = next.map((n) => {
    const old = byId.get(n.id);
    if (old) return old;
    if (saved?.[n.id]) return n;

    const { w, h } = sizeOf(n);
    // A PLACEMENT HINT (Duplicate, "+", drop-on-empty) says where the person meant
    // it to go. It applies only to a node not yet on the canvas, and still yields
    // to `collides` below so it never lands on top of a card.
    const hint = hints?.[n.id];
    const link = hint ? undefined : edges.find((e) => (e.source === n.id && byId.has(e.target)) || (e.target === n.id && byId.has(e.source)));
    let x: number;
    let y: number;
    if (hint) {
      x = hint.x;
      y = hint.y;
    } else if (link) {
      const isSource = link.source === n.id;
      const anchor = byId.get(isSource ? link.target : link.source)!;
      const aw = sizeOf(anchor).w;
      x = isSource ? anchor.position.x - w - GAP : anchor.position.x + aw + GAP;
      y = anchor.position.y;
    } else if (placed.length > 0) {
      x = Math.min(...placed.map((o) => o.position.x));
      y = Math.max(...placed.map((o) => o.position.y + sizeOf(o).h)) + NODE_GAP;
    } else {
      return n;
    }
    while (collides(x, y, w, h)) y += h + NODE_GAP;
    const moved = { ...n, position: { x, y } };
    placed.push(moved);
    byId.set(n.id, moved);
    return moved;
  });
  return out;
}

/** Where a DUPLICATE goes: right of the original, same row. Nothing existing moves (`carryPositions` still avoids collisions). */
export function placeBeside(anchor: { x: number; y: number }, kind: FlowNodeKind): { x: number; y: number } {
  return { x: anchor.x + (SIZE[kind] ?? SIZE.step).w + NODE_GAP, y: anchor.y };
}

/**
 * Which way a saved layout runs. A saved direction wins. Positions saved WITHOUT one
 * predate directions (the flat-map file) or came only from drags before the page sent
 * the direction with every write: those were laid out top to bottom, and reading them
 * left to right put the ports on the sides of a vertical arrangement (fix round 2).
 * Nothing saved: left to right (n8n's).
 */
export function layoutDirection(saved: {
  positions?: Record<string, { x: number; y: number }> | null;
  direction?: FlowDirection | null;
}): FlowDirection {
  if (saved.direction) return saved.direction;
  return saved.positions && Object.keys(saved.positions).length > 0 ? 'DOWN' : 'RIGHT';
}

/** Where a node added from a "+" goes: one step further along the flow from the node it is wired from. */
export function placeAfter(anchor: { x: number; y: number }, kind: FlowNodeKind, direction: FlowDirection): { x: number; y: number } {
  const size = SIZE[kind] ?? SIZE.step;
  return direction === 'RIGHT' ? { x: anchor.x + size.w + GAP, y: anchor.y } : { x: anchor.x, y: anchor.y + size.h + GAP };
}

/**
 * Where a node dropped on empty canvas (or on an edge's "+") goes: centred on the
 * point. Left to right the ports sit on the TILE's edges, so the tile is centred;
 * top to bottom they sit on the whole box, so the box is.
 */
export function placeAtPoint(point: { x: number; y: number }, kind: FlowNodeKind, direction: FlowDirection): { x: number; y: number } {
  const size = SIZE[kind] ?? SIZE.step;
  const across = direction === 'RIGHT' && size === TILE_SIZE ? NODE_TILE.tile : size.h;
  return { x: point.x - size.w / 2, y: point.y - across / 2 };
}

/**
 * ROOM FOR A NODE INSERTED ON AN EDGE: the new node takes `targetId`'s place, and the
 * target plus everything after it (along main and error edges) moves one node and a
 * gap further along the flow. Laid-out neighbours are only `ranksep` apart, far less
 * than a node, so without this the inserted node covered both (fix round 2). Returns
 * the new positions of the nodes that move; only ids in `positions` are moved.
 */
export function makeRoomAfter(
  positions: Record<string, { x: number; y: number }>,
  graph: FlowGraph,
  targetId: string,
  kind: FlowNodeKind,
  direction: FlowDirection,
): Record<string, { x: number; y: number }> {
  const size = SIZE[kind] ?? SIZE.step;
  const dx = direction === 'RIGHT' ? size.w + GAP : 0;
  const dy = direction === 'RIGHT' ? 0 : size.h + GAP;
  const after = new Set<string>();
  const stack = [targetId];
  while (stack.length) {
    const id = stack.pop()!;
    if (after.has(id)) continue;
    after.add(id);
    for (const e of graph.edges) if (e.from === id && (e.kind === 'main' || e.kind === 'error')) stack.push(e.to);
  }
  const moved: Record<string, { x: number; y: number }> = {};
  for (const id of after) {
    const at = positions[id];
    if (at) moved[id] = { x: at.x + dx, y: at.y + dy };
  }
  return moved;
}

/**
 * A node drag's positions, filtered to ids the SERVER's own graph already
 * knows -- never the canvas's unsaved topology draft. `PUT /:name/layout` 422s
 * an id it does not recognise, which a freshly-added-but-unsaved node's id
 * always is.
 */
export function knownPositions(
  positions: Record<string, { x: number; y: number }>,
  graph: FlowGraph,
): Record<string, { x: number; y: number }> {
  const ids = new Set(graph.nodes.map((n) => n.id));
  return Object.fromEntries(Object.entries(positions).filter(([id]) => ids.has(id)));
}

export interface ToFlowOptions {
  /** Node ids whose bodies are exported from `bodies.ts`. */
  bodyIds?: ReadonlySet<string>;
  /** Saved positions, by node id. Absent ids fall back to the dagre layout. */
  positions?: Record<string, { x: number; y: number }>;
  /** The typed-node catalog: what each card shows as its type. Absent, cards show the node's kind. */
  catalog?: NodeCatalog | null;
  /** Which way the computed layout runs. Absent: `layoutDirection` of the saved positions. */
  direction?: FlowDirection;
}

export function graphToFlow(
  graph: FlowGraph,
  { bodyIds, positions, catalog, direction = layoutDirection({ positions }) }: ToFlowOptions = {},
): { nodes: Node[]; edges: Edge[] } {
  const edges = graph.edges;

  const nodes: Node[] = graph.nodes.map((node) => ({
    id: node.id,
    // ONE node component for every kind. The kind rides in the data rather than
    // in `type`, because the difference between a step and a merge is an icon
    // and a word -- nine components would be nine places to fix a padding.
    type: 'flow',
    position: { x: 0, y: 0 },
    data: {
      node,
      typeInfo: typeInfoOf(node, catalog),
      outHandles: outHandlesOf(node, edges),
      inHandles: inHandlesOf(node, edges),
      hasBody: bodyIds?.has(node.id) ?? false,
      agent: agentOf(node, graph),
    } satisfies FlowNodeData,
  }));

  const flowEdges: Edge[] = edges.map((e, i) => ({
    id: `${e.from}-${e.to}-${e.kind}-${e.port}-${e.inputPort}-${i}`,
    source: e.from,
    target: e.to,
    sourceHandle: sourceHandleId(e),
    targetHandle: targetHandleId(e),
    // Our own edge (a bezier path) so a run can dim, light and count it
    // through the run overlay store WITHOUT changing this edge object.
    type: 'flow',
    // Data flows TO the arrowhead, as in n8n; attachment wiring carries none.
    ...(e.kind === 'main' || e.kind === 'error' ? { markerEnd: { type: MarkerType.ArrowClosed } } : {}),
    // An ATTACHMENT edge is configuration bound to a node by role, not data
    // flowing between steps. Drawing it like a main edge is what made the n8n
    // corpus unreadable; dashed and dimmed says "this is wiring, not work".
    animated: false,
    data: { kind: e.kind, port: e.port, runKey: edgeRunKey(e) },
    className: `flow-edge flow-edge-${e.kind}`,
  }));

  return layout(nodes, flowEdges, positions, direction);
}

/** The edges that RANK the flow: main and error. An attachment is configuration, not order. */
const isRankedEdge = (e: Edge): boolean => {
  const kind = (e.data as { kind?: string } | undefined)?.kind;
  return kind === 'main' || kind === 'error';
};

/** One "left of" rule for dagre's ordering step: `left` sits before `right` when they share a row. */
export interface OrderConstraint { left: string; right: string }

/**
 * Left-to-right rules that keep each node's children in the order its PORTS are
 * drawn (`outHandles`, the order `FlowNodeCard` spreads them along the card), so
 * the child of a branch's "healthy" port sits on the healthy side (BUILD-24).
 *
 * Only children on DIFFERENT ports are ordered; two children of one port are left
 * to the crossing minimiser. A rule that would close a cycle (one node says a
 * before b, another b before a) is refused: the first one stands, so the rules
 * dagre gets can all be met at once. (Measured 2026-10-27: given the cycle,
 * dagre 2.0.4 still placed every card, but which rule wins is then undefined.)
 */
export function portOrderConstraints(nodes: Node[], edges: Edge[]): OrderConstraint[] {
  const ids = new Set(nodes.map((n) => n.id));
  const out: OrderConstraint[] = [];
  const after = new Map<string, Set<string>>();
  const reaches = (from: string, to: string): boolean => {
    const stack = [from];
    const seen = new Set<string>();
    while (stack.length) {
      const v = stack.pop()!;
      if (v === to) return true;
      if (seen.has(v)) continue;
      seen.add(v);
      for (const w of after.get(v) ?? []) stack.push(w);
    }
    return false;
  };

  for (const n of nodes) {
    const handles = (n.data as Partial<FlowNodeData>).outHandles ?? [];
    const slot = new Map(handles.map((h, i) => [h.id, i]));
    // Targets grouped by the port they hang from, in the card's port order.
    const groups = new Map<number, string[]>();
    const placed = new Set<string>();
    for (const e of edges) {
      if (e.source !== n.id || e.target === n.id || !ids.has(e.target) || !isRankedEdge(e)) continue;
      const i = slot.get(e.sourceHandle ?? '');
      if (i === undefined || placed.has(e.target)) continue;
      placed.add(e.target);
      groups.set(i, [...(groups.get(i) ?? []), e.target]);
    }
    const ordered = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([, targets]) => targets);
    for (let g = 1; g < ordered.length; g++) {
      for (const left of ordered[g - 1]) {
        for (const right of ordered[g]) {
          if (reaches(right, left)) continue;
          out.push({ left, right });
          after.set(left, (after.get(left) ?? new Set()).add(right));
        }
      }
    }
  }
  return out;
}

/**
 * dagre 2's ordering step reads `constraints` (left/right node pairs per row), but
 * its .d.ts does not declare the key. The BUILD-24 tests in `flow-graph.test.ts`
 * pin it: if an upgrade drops the option, the healthy/broken order goes red.
 */
type DagreLayoutOptions = NonNullable<Parameters<typeof dagre.layout>[1]> & { constraints?: OrderConstraint[] };

/**
 * Dagre layout, LEFT TO RIGHT by default (n8n's direction, canvas slice 2), or TOP
 * TO BOTTOM for a graph whose saved layout runs DOWN (`layoutDirection`). Ports sit on the card's
 * right (or bottom) edge, spread along it, so a branch fans out across the flow,
 * each child level with the port it hangs from (`portOrderConstraints`). A long
 * chain is a wide strip either way; Tidy's Wrap is what folds it.
 */
export function layout(
  nodes: Node[],
  edges: Edge[],
  positions?: Record<string, { x: number; y: number }>,
  direction: FlowDirection = 'RIGHT',
): { nodes: Node[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: direction === 'RIGHT' ? 'LR' : 'TB', nodesep: 60, ranksep: 70, marginx: 40, marginy: 40 });
  g.setDefaultEdgeLabel(() => ({}));

  for (const n of nodes) {
    const kind = (n.data as FlowNodeData).node.kind;
    const { w, h } = SIZE[kind] ?? SIZE.step;
    g.setNode(n.id, { width: w, height: h });
  }
  for (const e of edges) {
    // An ATTACHMENT does not constrain the flow's rank order -- letting it would
    // push the step it configures a whole column to the right of everything else.
    if (isRankedEdge(e) && g.hasNode(e.source) && g.hasNode(e.target)) g.setEdge(e.source, e.target);
  }
  const opts: DagreLayoutOptions = { constraints: portOrderConstraints(nodes, edges) };
  dagre.layout(g, opts);

  return {
    nodes: nodes.map((n) => {
      const saved = positions?.[n.id];
      if (saved) return { ...n, position: saved };
      const d = g.node(n.id);
      if (!d) return n;
      return { ...n, position: { x: d.x - (d.width ?? 0) / 2, y: d.y - (d.height ?? 0) / 2 } };
    }),
    edges,
  };
}

/** The handle ids on every card that reference lines attach to. They sit on the RIGHT edge so a line never runs through the flow edges at top and bottom. */
export const REFERENCE_SOURCE_HANDLE = 'ref-out';
export const REFERENCE_TARGET_HANDLE = 'ref-in';

/** What one reference line carries: every setting of `to` that reads `from`. */
export interface ReferenceEdgeData extends Record<string, unknown> {
  role: 'reference';
  settings: Array<{ setting: string; expr: string; problem: string | null }>;
  /** The first problem among its settings, or null. A line with one is drawn in the error style. */
  problem: string | null;
}

export const isReferenceEdge = (e: Edge): boolean => (e.data as { role?: string } | undefined)?.role === 'reference';

/** The edges a person can select, connect and delete: everything that is not a reference line. */
export const topologyEdges = (edges: Edge[]): Edge[] => edges.filter((e) => !isReferenceEdge(e));

/**
 * The server's references as React Flow edges -- ONE line per (source, consumer)
 * pair, carrying every setting that reads it, so five settings do not draw five
 * overlapping curves. A reference with no single source node (`from` null), one
 * naming a node that is not in the graph, and one touching a note (a note has no
 * ports) cannot be drawn and is skipped here; the problem still shows in the
 * inspector.
 *
 * NEVER part of the topology: these are built AFTER layout, are not selectable,
 * deletable or connectable, and are never handed to a save. The client parses
 * nothing -- this only reshapes what `POST /references` answered.
 */
export function referenceEdges(refs: readonly ReferenceLink[], graph: FlowGraph): Edge[] {
  const drawable = new Set(graph.nodes.filter((n) => n.kind !== 'note').map((n) => n.id));
  const byPair = new Map<string, Edge>();
  for (const r of refs) {
    if (r.from === null || r.from === r.to || !drawable.has(r.from) || !drawable.has(r.to)) continue;
    const id = `ref:${r.from}>${r.to}`;
    const problem = r.problem ?? (r.upstream ? null : 'not upstream');
    const entry = { setting: r.setting, expr: r.expr, problem };
    const have = byPair.get(id);
    if (have) {
      const data = have.data as ReferenceEdgeData;
      data.settings.push(entry);
      data.problem = data.problem ?? problem;
      continue;
    }
    byPair.set(id, {
      id,
      type: 'reference',
      source: r.from,
      target: r.to,
      sourceHandle: REFERENCE_SOURCE_HANDLE,
      targetHandle: REFERENCE_TARGET_HANDLE,
      selectable: false,
      deletable: false,
      focusable: false,
      reconnectable: false,
      animated: false,
      interactionWidth: 14,
      data: { role: 'reference', settings: [entry], problem } satisfies ReferenceEdgeData,
    });
  }
  return [...byPair.values()];
}

/**
 * Which reference lines are on screen: all of them when the toggle is on, else
 * only those touching the selected node -- so selecting a node explains its data
 * flow even with the toggle off.
 */
export function visibleReferenceEdges(edges: Edge[], showAll: boolean, selectedId: string | null): Edge[] {
  if (showAll) return edges;
  if (selectedId === null) return [];
  return edges.filter((e) => e.source === selectedId || e.target === selectedId);
}
