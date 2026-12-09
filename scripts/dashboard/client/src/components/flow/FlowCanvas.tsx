import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type RefObject } from 'react';
import {
  ReactFlow, ReactFlowProvider,
  useEdgesState, useNodes, useNodesInitialized, useNodesState, useReactFlow, useStore, type Connection, type Edge, type FinalConnectionState, type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './flow-touch.css';

import FlowEdge from './FlowEdge';
import ReferenceEdge from './ReferenceEdge';
import FlowNodeCard from './FlowNodeCard';
import {
  carryPositions, carrySelection, graphToFlow, layoutDirection, referenceEdges, topologyEdges, visibleReferenceEdges, type FlowNodeData,
} from '../../lib/flow-graph';
import { NodeActionsContext, type NodeActions } from '../../lib/node-actions';
import { NO_PINS, PinnedContext } from '../../lib/pinned-nodes';
import { createStaleStore, NO_STALE, StaleContext } from '../../lib/stale-nodes';
import type { RemovableEdge, WireFrom } from '../../lib/graph-edit';
import type { ReferenceLink } from '../../lib/api/automations.references';
import { referenceHighlight } from '../../lib/reference-highlight';
import { panToInclude, unionRect, type PanRect } from '../../lib/canvas-pan';
import { ABSOLUTE_MIN_ZOOM, READABLE_FIT } from '../../lib/canvas-zoom';
import { createRunOverlayStore, EMPTY_OVERLAY, RunOverlayContext, type RunOverlay } from '../../lib/run-overlay';
import type { FlowDocument, NodeCatalog } from '../../lib/types';
import { FlowDirectionContext, type FlowDirection } from '../../lib/flow-autolayout';
import TidyControl, { type AppliedLayout } from './TidyControl';
import CanvasControls from './CanvasControls';
import CanvasBackdrop from './CanvasBackdrop';
import { openingView, type ViewRect } from './opening-view';

type Positions = Record<string, { x: number; y: number }>;

const nodeTypes = { flow: FlowNodeCard };
const edgeTypes = { flow: FlowEdge, reference: ReferenceEdge };

/**
 * Publishes the canvas zoom as `--flow-zoom` on the React Flow root, so a card's
 * touch controls can undo it in CSS (`flow-touch.css`) and stay 44px on the glass.
 * A separate component so a zoom re-renders only this, never the canvas.
 */
function ZoomVar() {
  const zoom = useStore((s) => s.transform[2]);
  const root = useStore((s) => s.domNode);
  useEffect(() => {
    root?.style.setProperty('--flow-zoom', String(zoom));
  }, [root, zoom]);
  return null;
}

/**
 * ON A TOUCH SCREEN a tapped card carries its controls above it at screen size
 * (`NodeHoverBar`). A card at the pane's top would put them above it, and one at
 * the pane's bottom edge would be cut off, so the canvas PANS
 * (never zooms) just enough to clear both. A mouse never moves the canvas on a
 * click. Geometry is read from the DOM after the selection paints; jsdom has none,
 * so this is checked in a browser (P5 touch gate, "node" state).
 */
function RevealSelectedOnTouch({ coveredBy }: { coveredBy?: RefObject<HTMLElement | null> }) {
  const selectedId = useStore((s) => {
    const picked = s.nodes.filter((n) => n.selected);
    return picked.length === 1 ? picked[0].id : null;
  });
  const root = useStore((s) => s.domNode);
  const { getViewport, setViewport } = useReactFlow();
  useEffect(() => {
    if (!selectedId || !root || typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: coarse)').matches) return;
    // A frame later: the page shows its "Open <label>" chip in response to the same selection.
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => {
      const card = root.querySelector(`.react-flow__node[data-id="${CSS.escape(selectedId)}"]`);
      if (!card) return;
      const c = card.getBoundingClientRect();
      const bar = card.querySelector('[data-node-toolbar]')?.getBoundingClientRect();
      const top = Math.min(c.top, bar?.top ?? c.top);
      const pane = root.getBoundingClientRect();
      const clearTop = pane.top + 8;
      // Something the page draws over the canvas's bottom (the narrow "Open <label>" chip).
      const cover = coveredBy?.current?.getBoundingClientRect();
      const clearBottom = Math.min(pane.bottom, cover && cover.height > 0 ? cover.top : pane.bottom) - 8;
      const dy = top < clearTop ? clearTop - top : c.bottom > clearBottom ? Math.max(clearBottom - c.bottom, clearTop - top) : 0;
      if (dy !== 0) {
        const v = getViewport();
        void setViewport({ ...v, y: v.y + dy }, { duration: 200 });
      }
    }));
    return () => cancelAnimationFrame(frame);
  }, [selectedId, root, getViewport, setViewport, coveredBy]);
  return null;
}

/**
 * Fit the graph into view ONCE, when its cards have been measured.
 *
 * React Flow's own `fitView` prop fits at init -- before the cards have a size
 * and before saved positions land -- so a long graph opened with most of it off
 * screen. Waiting for `useNodesInitialized` fits the real layout, with the shared
 * readable floor (`READABLE_FIT`), and the `done` latch means a later re-lay or
 * an added node never yanks the view away from where someone has panned to. One
 * instance per canvas, and the canvas is keyed per automation, so each
 * automation gets its own opening fit.
 *
 * A graph too long for the floor opens ANCHORED ON ITS ENTRY (the trigger) rather
 * than centred, which put the trigger above the pane (`opening-view.ts`, BUILD-15).
 */
export function FitOnFirstLoad() {
  const initialized = useNodesInitialized();
  const { fitView, setViewport, getNodes, getEdges, getInternalNode } = useReactFlow();
  const paneWidth = useStore((s) => s.width);
  const paneHeight = useStore((s) => s.height);
  const done = useRef(false);
  useEffect(() => {
    if (!initialized || done.current) return;
    done.current = true;
    const nodes = getNodes().filter((n) => !n.hidden);
    const rectOf = (n: Node): ViewRect => {
      const at = getInternalNode(n.id)?.internals.positionAbsolute ?? n.position;
      return { x: at.x, y: at.y, width: n.measured?.width ?? 0, height: n.measured?.height ?? 0 };
    };
    const entry = entryNode(nodes, getEdges());
    const view = openingView(nodes.map(rectOf), entry ? rectOf(entry) : null, { width: paneWidth, height: paneHeight }, READABLE_FIT);
    if (view.kind === 'fit') void fitView(READABLE_FIT);
    else void setViewport(view.viewport);
  }, [initialized, fitView, setViewport, getNodes, getEdges, getInternalNode, paneWidth, paneHeight]);
  return null;
}

/** Where a run starts: the trigger, else the first node nothing feeds, else the first node. */
function entryNode(nodes: Node[], edges: Edge[]): Node | null {
  const trigger = nodes.find((n) => (n.data as FlowNodeData | undefined)?.node?.kind === 'trigger');
  if (trigger) return trigger;
  const fed = new Set(edges.filter((e) => e.type !== 'reference').map((e) => e.target));
  return nodes.find((n) => !fed.has(n.id)) ?? nodes[0] ?? null;
}

/**
 * Pan (never zoom) to a node that has just been added, if it landed off screen.
 *
 * "New" means an id not seen by the previous pass, and only once the card has been
 * MEASURED (its size is what decides whether it fits). The first pass just records
 * what is there: the opening view is `FitOnFirstLoad`'s. A node that vanishes and
 * returns (Discard, then add again) counts as new again because the seen set is
 * rebuilt from what is on the canvas each time.
 */
export function RevealNewNodes() {
  const nodes = useNodes();
  const { getViewport, setViewport } = useReactFlow();
  const paneWidth = useStore((s) => s.width);
  const paneHeight = useStore((s) => s.height);
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (paneWidth === 0 || paneHeight === 0) return;
    const measured = nodes.filter((n) => (n.measured?.width ?? 0) > 0 && (n.measured?.height ?? 0) > 0);
    if (seen.current === null) {
      if (measured.length === nodes.length) seen.current = new Set(nodes.map((n) => n.id));
      return;
    }
    const before = seen.current;
    const added = measured.filter((n) => !before.has(n.id));
    // Unmeasured newcomers stay unseen so the next pass (once React Flow sizes them) handles them.
    seen.current = new Set(nodes.filter((n) => before.has(n.id) || (n.measured?.width ?? 0) > 0).map((n) => n.id));
    if (added.length === 0) return;
    const rects: PanRect[] = added.map((n) => ({ x: n.position.x, y: n.position.y, width: n.measured!.width!, height: n.measured!.height! }));
    const viewport = getViewport();
    const to = panToInclude(unionRect(rects), viewport, { width: paneWidth, height: paneHeight });
    if (to) void setViewport({ ...viewport, ...to }, { duration: 200 });
  }, [nodes, paneWidth, paneHeight, getViewport, setViewport]);
  return null;
}

/**
 * The document plus the node ids whose bodies live in `bodies.ts`.
 *
 * `bodyIds` rides beside the document rather than inside it because it comes
 * from a DIFFERENT request (`/:name/bodies`) that may legitimately 404 -- a
 * module automation has no separate bodies file, and a split one need not have
 * one either if every step is a config-declared agent step.
 */
export type CanvasDocument = FlowDocument & {
  bodyIds?: ReadonlySet<string>;
  /** The typed-node catalog, so a card can show its node type's label and group icon. Absent, cards show the node's kind. */
  catalog?: NodeCatalog | null;
};

/**
 * The canvas. Renders a `FlowGraph` -- an automation's or a workflow's, the same
 * shape either way.
 *
 * READ-ONLY UNLESS `editable`. A module automation and a workflow never pass it
 * (their wiring is code, or edited on `/workflows`), so they keep the old
 * behaviour exactly. `nodesDraggable` is unconditionally on regardless: moving a
 * node to read a graph is not an edit; nothing is persisted and nothing is sent.
 * Connecting, and deleting a node or edge, ARE edits, so those three are gated on
 * `editable` and forwarded straight to React Flow -- this component holds no
 * draft of its own, that lives on the page (E2 plan).
 */
function Canvas({ doc, overlay, references, showReferences, staleIds, pinnedIds, placeAt, onSelect, onOpen, editable, onConnect, canDeleteNodes, onDeleteNodes, onDeleteEdges, onNodesMoved, onTidied, positionsRef, onRunUpTo, onDuplicateNode, onAddFrom, onAddNode, onInsertOnEdge, hideTidy, coveredBy, selectRequest, moveRequest, onContextMenu }: {
  doc: CanvasDocument;
  overlay?: RunOverlay;
  references?: readonly ReferenceLink[];
  showReferences?: boolean;
  /** Nodes edited in the page's draft since the run being shown (with their descendants): drawn with a stale marker instead of the verdict. Not part of the layout. */
  staleIds?: ReadonlySet<string>;
  /** Nodes with a pinned output (from the pins query): drawn with a PINNED chip. Not part of the layout. */
  pinnedIds?: ReadonlySet<string>;
  /** Where a NEW node should appear (Duplicate, "+", drop-on-empty), by id. Applies only to a node not yet on the canvas. */
  placeAt?: Record<string, { x: number; y: number }>;
  onSelect: (node: Node | null) => void;
  /** Double-click: open the node view, n8n's gesture for the same thing. */
  onOpen?: (node: Node) => void;
  editable?: boolean;
  /** A drag from an output handle to an input handle. */
  onConnect?: (params: Connection) => void;
  /**
   * ASKED BEFORE React Flow deletes anything. False refuses the WHOLE deletion --
   * the nodes and the edges connected to them -- because React Flow removes those
   * edges along with the node, and refusing after the fact cannot bring them back.
   */
  canDeleteNodes?: (nodes: Node[]) => boolean;
  /** Delete/Backspace with node(s) selected -- the raw React Flow nodes, ids and all. */
  onDeleteNodes?: (nodes: Node[]) => void;
  /** Delete/Backspace with edge(s) selected -- the raw React Flow edges. */
  onDeleteEdges?: (edges: Edge[]) => void;
  /**
   * A node drag ended. Fired with EVERY current node's position, not just the
   * one(s) dragged -- the page decides whether to save at all (split +
   * editable only) and which ids are its own to send. Dragging is never gated
   * on `editable`: moving a node to read a graph is not a topology edit.
   * `before`: where the node(s) that actually moved were when the drag began (undo).
   */
  onNodesMoved?: (positions: Record<string, { x: number; y: number }>, before: Positions) => void;
  /** A Tidy (or its Undo) placed every node and chose a direction. The page decides whether it can be saved. */
  onTidied?: (positions: Positions, direction: FlowDirection) => void;
  /**
   * Kept equal to where every node is drawn right now. React Flow owns the
   * positions, so the page cannot read them; a topology Save uses this to
   * persist what is on screen instead of letting a reload re-lay it.
   */
  positionsRef?: PositionsRef;
  /** Hover bar > Run up to here. Absent when the document has no preview route (a workflow). */
  onRunUpTo?: (nodeId: string) => void;
  /** Hover bar > Duplicate. The page owns the draft, so it makes the copy. */
  onDuplicateNode?: (nodeId: string) => void;
  /**
   * A "+" on an output, or a connection dropped on empty canvas: open the Add-node
   * palette wired from that port. `screen` is where to anchor it; `flow` is the drop
   * point in canvas coordinates (absent for a "+", whose place is below its node).
   */
  onAddFrom?: (from: WireFrom, screen: { x: number; y: number }, flow?: { x: number; y: number }) => void;
  /** The control rail's "+" (editable only): open the Add-node palette at `screen`, wired as the toolbar's would be. */
  onAddNode?: (screen: { x: number; y: number }) => void;
  /** An edge's hover "+" (editable only): open the Add-node palette to insert a node on that edge. `flow` is the "+" in canvas coordinates. */
  onInsertOnEdge?: (edge: RemovableEdge, screen: { x: number; y: number }, flow: { x: number; y: number }) => void;
  hideTidy?: boolean;
  coveredBy?: RefObject<HTMLElement | null>;
  selectRequest?: SelectRequest | null;
  moveRequest?: MoveRequest | null;
  /** Right-click on a node or the background, or Shift+F10 / the Menu key on the canvas surface. Absent: the browser's own menu. */
  onContextMenu?: (target: ContextTarget) => void;
}) {
  /*
    KEYED ON `doc.graph`, `doc.bodyIds`, `doc.positions` AND `doc.catalog`, NOT ON `doc`.
    The page builds the canvas document as `{...doc, bodyIds}`, a fresh object
    literal every render. Depending on that object meant this `useMemo` never
    memoized, so the effect below re-ran on EVERY render and `setNodes` wiped the
    selection a few milliseconds after any click -- a node could not be selected
    at all. Found by driving the real page in a browser; no unit test would have
    seen it, because the bug is object identity across renders.

    THE RUN IS NOT A KEY HERE. Its status, counts and fired edges reach the cards
    through the overlay store below, so a live run ticking once per node re-renders
    the cards that changed and never re-lays-out or moves anything.
  */
  const initial = useMemo(
    () => graphToFlow(doc.graph, { bodyIds: doc.bodyIds, positions: doc.positions ?? undefined, catalog: doc.catalog, direction: layoutDirection({ positions: doc.positions, direction: doc.direction }) }),
    [doc.graph, doc.bodyIds, doc.positions, doc.catalog, doc.direction],
  );

  // Created with the first overlay so the FIRST paint already shows the run.
  const [overlayStore] = useState(() => createRunOverlayStore(overlay ?? EMPTY_OVERLAY));
  useEffect(() => {
    overlayStore.set(overlay ?? EMPTY_OVERLAY);
  }, [overlayStore, overlay]);
  const [nodes, setNodes, onNodesChange] = useNodesState(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initial.edges);
  const { screenToFlowPosition, deleteElements } = useReactFlow();

  // TIDY. The direction decides which card sides the ports sit on, so it lives
  // here (and in `layout.json`), not only in the panel (`TidyControl`). The saved
  // layout's (`layoutDirection`), else left to right (n8n's direction, canvas slice 2).
  const [direction, setDirection] = useState<FlowDirection>(() => layoutDirection(doc));
  const handleTidied = useCallback((layout: AppliedLayout) => {
    setDirection(layout.direction);
    onTidied?.(layout.positions, layout.direction);
  }, [onTidied]);

  // STALE MARKERS ride a store like the run overlay: marking a node must not re-lay anything.
  const [staleStore] = useState(() => createStaleStore(staleIds ?? NO_STALE));
  useEffect(() => {
    staleStore.set(staleIds ?? NO_STALE);
  }, [staleStore, staleIds]);

  // THE CARDS' ACTIONS. The callbacks belong to the page and change identity every
  // render; cards get a STABLE object whose functions read the latest props, so a
  // page render re-renders no card (and nothing here is in the layout memo).
  const latest = useRef({ nodes, onOpen, onDeleteNodes, onRunUpTo, onDuplicateNode, onAddFrom, onAddNode, onInsertOnEdge, onContextMenu, screenToFlowPosition, deleteElements });
  useEffect(() => {
    latest.current = { nodes, onOpen, onDeleteNodes, onRunUpTo, onDuplicateNode, onAddFrom, onAddNode, onInsertOnEdge, onContextMenu, screenToFlowPosition, deleteElements };
  });
  const [actionFns] = useState(() => ({
    onRun: (id: string) => latest.current.onRunUpTo?.(id),
    onOpen: (id: string) => {
      const node = latest.current.nodes.find((n) => n.id === id);
      if (node) latest.current.onOpen?.(node);
    },
    onDuplicate: (id: string) => latest.current.onDuplicateNode?.(id),
    onDelete: (id: string) => {
      const node = latest.current.nodes.find((n) => n.id === id);
      if (node) latest.current.onDeleteNodes?.([node]);
    },
    onAddFrom: (from: WireFrom, screen: { x: number; y: number }) => latest.current.onAddFrom?.(from, screen),
    onInsertOnEdge: (edge: RemovableEdge, screen: { x: number; y: number }) => latest.current.onInsertOnEdge?.(edge, screen, latest.current.screenToFlowPosition(screen)),
    // React Flow's own deletion, so the trash key and the Delete key share `onBeforeDelete` and `onEdgesDelete`.
    onDeleteEdge: (edgeId: string) => { void latest.current.deleteElements({ edges: [{ id: edgeId }] }); },
  }));
  // TAB OPENS THE NODE CREATOR (n8n's shortcut, canvas slice 5), the same door as the
  // rail's "+". ONLY while focus is on the canvas BACKGROUND (the root, which a click on
  // the pane focuses, or the pane itself). Tab on the page body, a node, a "+" or a rail
  // button is a keyboard user moving on: catching it there trapped them (fix round 1).
  // The root is `tabIndex={-1}`, so Tab itself never lands on it.
  const domNode = useStore((s) => s.domNode);
  const canAddNode = !!editable && !!onAddNode;
  useEffect(() => {
    if (!canAddNode) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      const at = e.target;
      if (at !== domNode && !(at instanceof Element && at.classList.contains('react-flow__pane'))) return;
      e.preventDefault();
      const r = domNode?.getBoundingClientRect();
      latest.current.onAddNode?.(r ? { x: r.right, y: r.top + r.height / 2 } : { x: 0, y: 0 });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [canAddNode, domNode]);
  const focusCanvas = useCallback(() => domNode?.focus({ preventScroll: true }), [domNode]);
  // ENTER OPENS THE NODE VIEW (n8n, canvas slice 6): a single click only selects, so the
  // keyboard path is Enter -- on the focused card, else on the one selected node. Same
  // focus rule as Tab; read-only canvases open too, since the view is also for reading.
  useEffect(() => {
    if (!onOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      const at = e.target;
      const onCanvas = at === document.body || (at instanceof Node && !!domNode?.contains(at));
      if (!onCanvas || (at instanceof HTMLElement && at.closest('input, textarea, select, button, [contenteditable="true"]'))) return;
      const focusedId = at instanceof HTMLElement ? at.closest('.react-flow__node')?.getAttribute('data-id') : null;
      const selected = latest.current.nodes.filter((n) => n.selected);
      const node = focusedId
        ? latest.current.nodes.find((n) => n.id === focusedId)
        : selected.length === 1 ? selected[0] : undefined;
      if (!node) return;
      e.preventDefault();
      latest.current.onOpen?.(node);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onOpen, domNode]);

  // CONTEXT MENU BY KEYBOARD (Shift+F10 / the Menu key), the same surface rule as Enter.
  // Target: the focused card, else the one selected node, else the background.
  const wantsMenu = !!onContextMenu;
  const openMenuAt = useCallback((nodeId: string | null) => {
    if (!domNode) return;
    const card = nodeId ? [...domNode.querySelectorAll<HTMLElement>('.react-flow__node')].find((el) => el.getAttribute('data-id') === nodeId) ?? null : null;
    const r = (card ?? domNode).getBoundingClientRect();
    const point = card ? { x: r.left + 12, y: r.bottom } : { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    latest.current.onContextMenu?.({ nodeId, point, opener: card ?? domNode });
  }, [domNode]);
  useEffect(() => {
    if (!wantsMenu) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) || e.ctrlKey || e.altKey || e.metaKey) return;
      const at = e.target;
      const onCanvas = at === document.body || (at instanceof Node && !!domNode?.contains(at));
      if (!onCanvas || (at instanceof HTMLElement && at.closest('input, textarea, select, button, [contenteditable="true"]'))) return;
      const focusedId = at instanceof HTMLElement ? at.closest('.react-flow__node')?.getAttribute('data-id') : null;
      const selected = latest.current.nodes.filter((n) => n.selected);
      e.preventDefault();
      openMenuAt(focusedId ?? (selected.length === 1 ? selected[0].id : null));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [wantsMenu, domNode, openMenuAt]);

  // RIGHT-CLICK. Only when the page asked: otherwise the browser's own menu stays.
  // A right-click on a node selects it first, like a click, so the page's selection follows.
  const handleNodeContextMenu = useCallback((e: ReactMouseEvent, node: Node) => {
    e.preventDefault();
    setNodes((prev) => prev.map((n) => (!!n.selected === (n.id === node.id) ? n : { ...n, selected: n.id === node.id })));
    const opener = (e.currentTarget instanceof HTMLElement ? e.currentTarget.closest<HTMLElement>('.react-flow__node') : null) ?? domNode;
    if (opener) latest.current.onContextMenu?.({ nodeId: node.id, point: { x: e.clientX, y: e.clientY }, opener });
  }, [setNodes, domNode]);
  const handlePaneContextMenu = useCallback((e: MouseEvent | ReactMouseEvent) => {
    e.preventDefault();
    if (domNode) latest.current.onContextMenu?.({ nodeId: null, point: { x: e.clientX, y: e.clientY }, opener: domNode });
  }, [domNode]);

  const canRun = !!onRunUpTo;
  const nodeActions = useMemo<NodeActions>(
    () => ({ ...actionFns, editable: !!editable, canRun }),
    [actionFns, editable, canRun],
  );

  // DROP ON EMPTY CANVAS: a connection dragged from an output and released over the
  // pane (not a handle, not a card) opens the palette pre-wired from that port.
  const handleConnectEnd = useCallback((event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    if (!editable || !onAddFrom || state.isValid) return;
    const handle = state.fromHandle;
    if (!handle || handle.type !== 'source' || !handle.id?.startsWith('out-') || !state.fromNode) return;
    if (!(event.target instanceof Element) || !event.target.classList.contains('react-flow__pane')) return;
    const point = 'changedTouches' in event ? event.changedTouches[0] : event;
    if (!point) return;
    const screen = { x: point.clientX, y: point.clientY };
    onAddFrom({ nodeId: state.fromNode.id, sourceHandle: handle.id }, screen, screenToFlowPosition(screen));
  }, [editable, onAddFrom, screenToFlowPosition]);

  // ALL current positions, not just the node(s) that moved -- `nodes` already
  // reflects the drag (React Flow applies position changes via
  // `onNodesChange` before this fires), so this is a plain read of state, not
  // a second layout pass.
  // STABLE IDENTITY: React Flow's selection listener re-sends the current selection
  // whenever this callback changes; while the page's `onSelect` opened an inspector
  // drawer, an inline arrow re-opened it on every re-render, so its Close did nothing.
  const handleSelectionChange = useCallback(
    ({ nodes: sel }: { nodes: Node[] }) => onSelect(sel[0] ?? null),
    [onSelect],
  );

  // WHERE EVERYTHING WAS WHEN THE DRAG BEGAN, so the page can record the move as an undo step.
  const dragFrom = useRef<Positions>({});
  const handleNodeDragStart = useCallback(() => {
    dragFrom.current = Object.fromEntries(nodes.map((n) => [n.id, { x: n.position.x, y: n.position.y }]));
  }, [nodes]);
  const handleNodeDragStop = useCallback(() => {
    if (!onNodesMoved) return;
    const positions: Record<string, { x: number; y: number }> = {};
    const before: Positions = {};
    for (const n of nodes) {
      positions[n.id] = { x: n.position.x, y: n.position.y };
      const was = dragFrom.current[n.id];
      if (was && (was.x !== n.position.x || was.y !== n.position.y)) before[n.id] = was;
    }
    onNodesMoved(positions, before);
  }, [nodes, onNodesMoved]);

  // REFERENCE LINES ARE NOT TOPOLOGY. They are merged in at render, after layout,
  // and never enter `useEdgesState`, `initial` or a save -- so a fetch, a toggle or
  // a hover cannot move a node, and `onEdgesChange` never sees them.
  const allReferenceEdges = useMemo(() => referenceEdges(references ?? [], doc.graph), [references, doc.graph]);
  const selectedId = nodes.find((n) => n.selected)?.id ?? null;
  const shownReferenceEdges = useMemo(
    () => visibleReferenceEdges(allReferenceEdges, !!showReferences, selectedId),
    [allReferenceEdges, showReferences, selectedId],
  );
  const drawnEdges = useMemo(
    () => (shownReferenceEdges.length ? [...edges, ...shownReferenceEdges] : edges),
    [edges, shownReferenceEdges],
  );
  // A highlight left behind by an unmounted canvas would dim the next one.
  useEffect(() => () => referenceHighlight.clear(), []);

  const handleBeforeDelete = useCallback(async (pending: { nodes: Node[]; edges: Edge[] }) => {
    if (pending.nodes.length > 0 && canDeleteNodes && !canDeleteNodes(pending.nodes)) return false;
    return pending;
  }, [canDeleteNodes]);

  const handleEdgesDelete = useCallback((deleted: Edge[]) => {
    const real = topologyEdges(deleted);
    if (real.length) onDeleteEdges?.(real);
  }, [onDeleteEdges]);

  useEffect(() => {
    if (!positionsRef) return;
    positionsRef.current = Object.fromEntries(nodes.map((n) => [n.id, { x: n.position.x, y: n.position.y }]));
  }, [nodes, positionsRef]);

  // Re-lay the canvas when the GRAPH changes -- which includes an SSE push after
  // the file was edited elsewhere. A re-render with the same graph must not
  // throw away a drag or a selection.
  //
  // `carrySelection` is what keeps the SELECTION across a real re-lay: the
  // inspector is now an editor, and a push that deselects the node unmounts it
  // and takes the unsaved draft with it. See `FlowCanvas.selection.test.ts`.
  useEffect(() => {
    setNodes((prev) => carrySelection(prev, carryPositions(prev, initial.nodes, initial.edges, doc.positions ?? undefined, placeAt)));
    setEdges(initial.edges);
  }, [initial, doc.positions, placeAt, setNodes, setEdges]);

  // SELECT A NODE THE PAGE JUST ADDED (BUILD-31): once it is on the canvas, it becomes
  // THE selection, so React Flow's selection listener hands it to the page and the
  // inspector follows -- instead of keeping the node that was selected before the add.
  // Applied once per request (`seq`), so a later click elsewhere is not undone.
  const appliedSelect = useRef<number | null>(null);
  useEffect(() => {
    if (!selectRequest || appliedSelect.current === selectRequest.seq) return;
    if (!nodes.some((n) => n.id === selectRequest.id)) return;
    appliedSelect.current = selectRequest.seq;
    setNodes((prev) => prev.map((n) => (!!n.selected === (n.id === selectRequest.id) ? n : { ...n, selected: n.id === selectRequest.id })));
  }, [selectRequest, nodes, setNodes]);

  // AN UNDONE (OR REDONE) MOVE: put the named nodes back, once per request (`seq`).
  const appliedMove = useRef<number | null>(null);
  useEffect(() => {
    if (!moveRequest || appliedMove.current === moveRequest.seq) return;
    appliedMove.current = moveRequest.seq;
    setNodes((prev) => prev.map((n) => {
      const at = moveRequest.positions[n.id];
      return at ? { ...n, position: at } : n;
    }));
  }, [moveRequest, setNodes]);

  return (
    <RunOverlayContext.Provider value={overlayStore}>
    <StaleContext.Provider value={staleStore}>
    <PinnedContext.Provider value={pinnedIds ?? NO_PINS}>
    <NodeActionsContext.Provider value={nodeActions}>
    <FlowDirectionContext.Provider value={direction}>
    <ReactFlow
      nodes={nodes}
      edges={drawnEdges}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onSelectionChange={handleSelectionChange}
      onNodeDoubleClick={(_, node) => onOpen?.(node)}
      onNodeContextMenu={onContextMenu ? handleNodeContextMenu : undefined}
      onPaneContextMenu={onContextMenu ? handlePaneContextMenu : undefined}
      // A click on the background focuses the canvas, so Tab there opens the node creator.
      tabIndex={-1}
      onPaneClick={focusCanvas}
      onNodeDragStart={onNodesMoved ? handleNodeDragStart : undefined}
      onNodeDragStop={onNodesMoved ? handleNodeDragStop : undefined}
      // Double-click opens the node view; zooming on it as well would move the
      // canvas under a panel that is about to cover it.
      zoomOnDoubleClick={false}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      // CONNECTING AND DELETING, ONLY WHEN EDITABLE. `nodesConnectable` gates
      // dragging a new edge FROM a handle; `deleteKeyCode` gates the browser
      // key that removes a SELECTED node or edge. `null` (not `[]`) turns the
      // shortcut off entirely rather than binding it to no key -- React Flow
      // treats an empty array as "no key" too, but `null` says so directly.
      nodesConnectable={!!editable}
      deleteKeyCode={editable ? ['Delete', 'Backspace'] : null}
      onConnect={editable ? onConnect : undefined}
      onConnectEnd={editable && onAddFrom ? handleConnectEnd : undefined}
      onBeforeDelete={editable ? handleBeforeDelete : undefined}
      onNodesDelete={editable ? onDeleteNodes : undefined}
      onEdgesDelete={editable ? handleEdgesDelete : undefined}
      /*
        NO `fitView` PROP: `FitOnFirstLoad` fits once the cards are measured.

        A FLOOR ON THE FIT, not just a ceiling -- now shared with the workflow
        editor, which had no floor at all and opened at 4.8px. The reasoning and
        the measurements live in `lib/canvas-zoom.ts`; the number must not be
        written here again.
      */
      fitViewOptions={READABLE_FIT}
      /*
        AT OR BELOW `WHOLE_GRAPH_FIT.minZoom`. React Flow clamps `fitView` to the
        component floor, so this is what decides whether "fit whole graph" can
        actually reach the whole graph. At 0.25 it could not: 7 of 14 nodes.
      */
      minZoom={ABSOLUTE_MIN_ZOOM}
      maxZoom={1.8}
      proOptions={{ hideAttribution: true }}
      className="flow-canvas"
    >
      <FitOnFirstLoad />
      <ZoomVar />
      <RevealSelectedOnTouch coveredBy={coveredBy} />
      <RevealNewNodes />
      {/* Neutral nodes, like the cards (calm redesign): the trigger a shade stronger so the start is findable. */}
      <CanvasBackdrop nodeColor={(n) => ((n.data as FlowNodeData)?.node?.kind === 'trigger' ? 'var(--text-secondary)' : 'var(--text-muted)')} />
      {/* THE CONTROL RAIL, bottom left like n8n's: zoom, fit, Tidy and "+". */}
      <CanvasControls
        showInteractive={false}
        fitTitle="Fit the whole graph, however small"
        className="!bg-surface !border-line"
        onAdd={editable && onAddNode ? onAddNode : undefined}
      >
        <TidyControl nodes={nodes} edges={edges} setNodes={setNodes} direction={direction} onApplied={handleTidied} hidden={hideTidy} />
      </CanvasControls>
    </ReactFlow>
    </FlowDirectionContext.Provider>
    </NodeActionsContext.Provider>
    </PinnedContext.Provider>
    </StaleContext.Provider>
    </RunOverlayContext.Provider>
  );
}

/** Where a context menu was asked for: a node (or null: the background), the window point, and the element to return focus to. */
export interface ContextTarget { nodeId: string | null; point: { x: number; y: number }; opener: HTMLElement }
export type PositionsRef = MutableRefObject<Record<string, { x: number; y: number }>>;
/** "Select this node once it is drawn"; a new `seq` asks again. */
export interface SelectRequest { id: string; seq: number }
/** Put these nodes at these positions (an undone or redone move), once per `seq`. */
export interface MoveRequest { positions: Positions; seq: number }

export default function FlowCanvas(props: {
  doc: CanvasDocument;
  /**
   * What the run being shown (or followed) says about each node and edge. Identity-
   * stable while unchanged (memoize it); NOT part of the layout, by design.
   */
  overlay?: RunOverlay;
  /** What `POST /references` answered. Drawn as dotted lines beside the flow edges; never saved. */
  references?: readonly ReferenceLink[];
  /** All reference lines when true; otherwise only those touching the selected node. */
  showReferences?: boolean;
  onSelect: (node: Node | null) => void;
  onOpen?: (node: Node) => void;
  editable?: boolean;
  onConnect?: (params: Connection) => void;
  canDeleteNodes?: (nodes: Node[]) => boolean;
  onDeleteNodes?: (nodes: Node[]) => void;
  onDeleteEdges?: (edges: Edge[]) => void;
  onNodesMoved?: (positions: Record<string, { x: number; y: number }>, before: Positions) => void;
  onTidied?: (positions: Positions, direction: FlowDirection) => void;
  positionsRef?: PositionsRef;
  staleIds?: ReadonlySet<string>;
  pinnedIds?: ReadonlySet<string>;
  placeAt?: Record<string, { x: number; y: number }>;
  onRunUpTo?: (nodeId: string) => void;
  onDuplicateNode?: (nodeId: string) => void;
  onAddFrom?: (from: WireFrom, screen: { x: number; y: number }, flow?: { x: number; y: number }) => void;
  /** The control rail's "+" (editable only): open the Add-node palette at `screen`. */
  onAddNode?: (screen: { x: number; y: number }) => void;
  /** An edge's hover "+" (editable only): insert a node on that edge. */
  onInsertOnEdge?: (edge: RemovableEdge, screen: { x: number; y: number }, flow: { x: number; y: number }) => void;
  /**
   * Leave Tidy off the rail (a phone: arranging the graph is desktop work, and the
   * rail is a row of 44px keys there). Still mounted, so its Undo survives.
   */
  hideTidy?: boolean;
  /** Select this node once it is on the canvas (a node the page just added). */
  selectRequest?: SelectRequest | null;
  /** Move nodes back (or forward) for the page's undo/redo. */
  moveRequest?: MoveRequest | null;
  /** An element the page draws over the canvas's bottom; a tapped card is panned clear of it on touch. */
  coveredBy?: RefObject<HTMLElement | null>;
  /** Right-click on a node or the background, or Shift+F10 / the Menu key on the canvas surface. Absent: the browser's own menu. */
  onContextMenu?: (target: ContextTarget) => void;
}) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}
