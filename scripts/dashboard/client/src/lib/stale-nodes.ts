/**
 * The "stale" marker (n8n's dirty node, spec F1): a node whose result on the
 * canvas no longer describes the graph, because the DRAFT changed it or what feeds
 * it since the run being shown.
 *
 * SOURCE, stated plainly: the page's single draft (`unsavedNodeIds`, plus nodes
 * whose incoming wiring differs from the saved graph). A run record carries no
 * graph hash today, so an edit made ELSEWHERE and already saved is not detected
 * here; that needs `run-record.json` to gain a `graphHash` (an engine change, out
 * of scope). Client only, nothing sent to the server.
 *
 * Like the run overlay, the set reaches the cards through a store, never through
 * `graphToFlow`: marking a node must not move one.
 */

import { createContext, useContext, useSyncExternalStore } from 'react';

import { graphAncestry } from './references';
import type { FlowGraph } from './types';

export const NO_STALE: ReadonlySet<string> = new Set<string>();

/** Nodes whose set of incoming edges differs between the saved graph and the draft. */
function rewired(server: FlowGraph, draft: FlowGraph): Set<string> {
  const key = (g: FlowGraph, id: string) => g.edges
    .filter((e) => e.to === id)
    .map((e) => `${e.from}#${e.kind}:${e.port}:${e.inputPort}`)
    .sort()
    .join('|');
  const out = new Set<string>();
  for (const n of draft.nodes) {
    if (server.nodes.some((s) => s.id === n.id) && key(server, n.id) !== key(draft, n.id)) out.add(n.id);
  }
  return out;
}

/**
 * The stale ids: every node the draft touched (`unsaved`) or re-wired, and every
 * DESCENDANT of one. Descendants use the engine-mirroring `graphAncestry` (a node
 * is downstream of X when X is among its ancestors), plus one attachment hop: a
 * `model` attachment feeds its step without being a flow edge, and changing the
 * model changes the step's result.
 *
 * A brand-new node is unsaved but was never in the run, so it is not marked: there
 * is no result of its to go stale. Empty when there is no draft.
 */
export function staleNodeIds(server: FlowGraph, draft: FlowGraph, unsaved: ReadonlySet<string>): ReadonlySet<string> {
  const known = new Set(server.nodes.map((n) => n.id));
  const seeds = new Set<string>();
  for (const id of unsaved) if (known.has(id)) seeds.add(id);
  for (const id of rewired(server, draft)) seeds.add(id);
  if (seeds.size === 0) return NO_STALE;

  for (const e of draft.edges) if (e.kind !== 'main' && e.kind !== 'error' && seeds.has(e.from)) seeds.add(e.to);

  const { ancestors } = graphAncestry(draft);
  const out = new Set<string>();
  for (const n of draft.nodes) {
    if (!known.has(n.id) || n.kind === 'note') continue;
    if (seeds.has(n.id) || (ancestors.get(n.id) ?? []).some((a) => seeds.has(a))) out.add(n.id);
  }
  return out.size === 0 ? NO_STALE : out;
}

export interface StaleStore {
  subscribe: (listener: () => void) => () => void;
  has: (id: string) => boolean;
  set: (next: ReadonlySet<string>) => void;
}

export function createStaleStore(initial: ReadonlySet<string> = NO_STALE): StaleStore {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    has: (id) => current.has(id),
    set(next) {
      if (next.size === current.size && [...next].every((id) => current.has(id))) return;
      current = next;
      for (const l of [...listeners]) l();
    },
  };
}

export const StaleContext = createContext<StaleStore | null>(null);

/** Is this node stale in the run being shown? False outside a canvas (a bare card is never stale). */
export function useNodeStale(id: string): boolean {
  const store = useContext(StaleContext);
  return useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () => (store ? store.has(id) : false),
  );
}

const NOOP_SUBSCRIBE = () => () => {};
