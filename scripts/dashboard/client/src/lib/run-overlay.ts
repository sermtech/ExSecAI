/**
 * The RUN OVERLAY: what a run says about each node and edge, kept OUT of the graph.
 *
 * It used to ride `graphToFlow`'s options, so every status change re-ran dagre and
 * `setNodes` -- fine for a finished run, hostile to a live one that ticks once per
 * node. Now the canvas lays out from the GRAPH alone and each card or edge
 * subscribes to its own slice of this store, so a tick re-renders the cards whose
 * entry changed and nothing else. Positions, selection and the unsaved draft never
 * see it (client AGENTS.md: a push must not close the editor or move a node).
 *
 * Two feeders, one shape: a recorded run (`overlayFromRun`) and the live topic
 * snapshot (`overlayFromSnapshot`). The client never decides which port fired; it
 * draws what the executor recorded.
 *
 * ABSENT IS NULL, never zero: a run recorded before counts existed has
 * `items: null`, which shows no chip, not "0 items".
 */
import { createContext, useContext, useSyncExternalStore } from 'react';

import { runStatuses } from './flow-run';
import { pluralize } from './plural';
import type { AutomationRun, AutomationRunSnapshot, RunNodeStatus } from './types';

export interface NodeRunView {
  status: RunNodeStatus;
  /** How many items the node emitted; null = not recorded. */
  items: number | null;
  error: string | null;
  startedAt: string | null;
  completedAt: string | null;
  /** The node used a pinned output in this run instead of running. Absent = the server did not say. */
  pinned?: boolean;
  /**
   * Body attempts the node took. Present only for a node that carries `retry` (the engine
   * records none for the rest); absent = not recorded, never zero.
   */
  attempts?: number;
  /** Work units done of total (an ICM run step's ticks). Drawn under the label; absent = no chip. */
  progress?: { done: number; total: number };
}

export type EdgeRunState = 'fired' | 'dead';

export interface RunOverlay {
  nodes: Readonly<Record<string, NodeRunView>>;
  edges: Readonly<Record<string, EdgeRunState>>;
}

export const EMPTY_OVERLAY: RunOverlay = Object.freeze({ nodes: Object.freeze({}), edges: Object.freeze({}) });

const sameNode = (a: NodeRunView, b: NodeRunView) =>
  a.status === b.status && a.items === b.items && a.error === b.error
  && a.startedAt === b.startedAt && a.completedAt === b.completedAt && !!a.pinned === !!b.pinned
  && a.attempts === b.attempts
  && a.progress?.done === b.progress?.done && a.progress?.total === b.progress?.total;

export interface RunOverlayStore {
  subscribe: (listener: () => void) => () => void;
  /** The entry for one node key, or null. The SAME object while nothing about it changed. */
  node: (key: string) => NodeRunView | null;
  edge: (key: string) => EdgeRunState | null;
  /** Replace the overlay. Entries that did not change keep their identity; listeners fire only if something did. */
  set: (next: RunOverlay) => void;
}

export function createRunOverlayStore(initial: RunOverlay = EMPTY_OVERLAY): RunOverlayStore {
  let current: RunOverlay = initial;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    node: (key) => current.nodes[key] ?? null,
    edge: (key) => current.edges[key] ?? null,
    set(next) {
      let changed = false;
      const nodes: Record<string, NodeRunView> = {};
      for (const [key, entry] of Object.entries(next.nodes)) {
        const old = current.nodes[key];
        if (old && sameNode(old, entry)) nodes[key] = old;
        else { nodes[key] = entry; changed = true; }
      }
      if (Object.keys(current.nodes).length !== Object.keys(nodes).length) changed = true;

      const edges = next.edges;
      const oldEdgeKeys = Object.keys(current.edges);
      const edgeKeys = Object.keys(edges);
      if (oldEdgeKeys.length !== edgeKeys.length || edgeKeys.some((k) => current.edges[k] !== edges[k])) changed = true;

      if (!changed) return;
      current = { nodes, edges };
      for (const l of [...listeners]) l();
    },
  };
}

/** Provided by `FlowCanvas`. No default: a card outside a canvas is a bug, not an idle card. */
export const RunOverlayContext = createContext<RunOverlayStore | null>(null);

function useStore(): RunOverlayStore {
  const store = useContext(RunOverlayContext);
  if (!store) throw new Error('run overlay hooks must be used inside a FlowCanvas');
  return store;
}

export function useNodeRun(key: string): NodeRunView | null {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, () => store.node(key));
}

export function useEdgeRun(key: string): EdgeRunState | null {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, () => store.edge(key));
}

/** A recorded run as an overlay (top-level nodes only, as the canvas draws). Pure; memoize the call. */
export function overlayFromRun(run: AutomationRun | null): RunOverlay {
  if (!run) return EMPTY_OVERLAY;
  const statuses = runStatuses(run);
  const nodes: Record<string, NodeRunView> = {};
  for (const [key, status] of Object.entries(statuses)) {
    const rec = run.record.nodes[key];
    const out = run.outputs?.nodes[key];
    nodes[key] = {
      status,
      items: out?.items ?? null,
      error: out?.error ?? null,
      startedAt: rec.startedAt,
      completedAt: rec.completedAt,
      ...(out?.pinned ? { pinned: true } : {}),
      // The record's `attempts` is 0 for a node that does not retry; only a counted value is data.
      ...(rec.attempts > 0 ? { attempts: rec.attempts } : {}),
    };
  }
  return { nodes, edges: run.outputs?.edges ?? {} };
}

/** The live topic snapshot as an overlay. Pure; memoize the call. */
export function overlayFromSnapshot(snapshot: AutomationRunSnapshot | null | undefined): RunOverlay {
  if (!snapshot || snapshot.runId === null) return EMPTY_OVERLAY;
  return { nodes: snapshot.nodes, edges: snapshot.edges };
}

/** "N of M nodes settled" for the follow banner. Top-level nodes only (a nested key belongs to a subgraph card). */
export function progressOf(snapshot: AutomationRunSnapshot): { settled: number; total: number } {
  const entries = Object.entries(snapshot.nodes).filter(([key]) => !key.includes('/'));
  const settled = entries.filter(([, n]) => n.status === 'ok' || n.status === 'failed' || n.status === 'skipped').length;
  return { settled, total: entries.length };
}

/**
 * The item-count chip text, or null for no chip. Hidden when the count is 1 (every
 * scalar output is one item, so the chip would say nothing) and when unknown; SHOWN
 * for 0, because "0 items" is the answer to why a branch went quiet.
 */
export function itemChipLabel(items: number | null): string | null {
  if (items === null || items === 1) return null;
  return pluralize(items, 'item');
}

/**
 * The count on a FIRED EDGE: always shown, "1 item" included, as n8n does. The node
 * chip hides 1 because a card is busy; an edge label is the only place the count of
 * what flowed down that wire is read. Null only when the count is unknown.
 */
export function edgeItemLabel(items: number | null): string | null {
  return items === null ? null : pluralize(items, 'item');
}

/** `850 ms`, `3.2 s`, `1m 05s`; null when either stamp is missing or unreadable. */
export function formatDuration(startedAt: string | null, completedAt: string | null): string | null {
  if (!startedAt || !completedAt) return null;
  const ms = Date.parse(completedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

/**
 * How an edge is drawn. `fired` = solid, `dead` = dimmed and dashed, null = pending
 * (the neutral edge). It marches only while it is FIRED and the node it feeds is
 * running: data is arriving there right now.
 */
export function edgeVisual(state: EdgeRunState | null, targetStatus: RunNodeStatus | null): { className: string } {
  if (state === 'dead') return { className: 'flow-edge-dead' };
  if (state === 'fired') return { className: targetStatus === 'running' ? 'flow-edge-fired flow-edge-running' : 'flow-edge-fired' };
  return { className: '' };
}
