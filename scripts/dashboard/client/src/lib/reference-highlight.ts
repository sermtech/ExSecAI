/**
 * Which nodes are being POINTED AT right now, kept out of the graph and out of
 * React state on the page.
 *
 * Hovering a reference line, or a reference chip in the inspector, names the
 * node(s) it involves; the canvas lights those cards and dims the rest. This is
 * a tiny external store (the shape of `run-overlay.ts`) so a hover re-renders
 * only the cards whose state changed -- never the canvas, never the layout memo,
 * never the page -- and so the inspector, which is NOT inside the canvas, can
 * reach it without a prop threaded through the page. One canvas is on screen at
 * a time, so it is a module singleton; the canvas clears it on unmount.
 *
 * From the inspector (TypedSettings): `const { highlight, clear } =
 * useReferenceHighlight();` then `onMouseEnter={() => highlight([ref.from])}`
 * and `onMouseLeave={clear}` (and the same on focus / blur).
 */
import { useSyncExternalStore } from 'react';

export type NodeHighlight = 'on' | 'dim' | null;

let current: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();

const same = (a: ReadonlySet<string> | null, b: ReadonlySet<string> | null) =>
  a === b || (!!a && !!b && a.size === b.size && [...a].every((id) => b.has(id)));

function set(next: ReadonlySet<string> | null) {
  if (same(current, next)) return;
  current = next;
  for (const l of [...listeners]) l();
}

const actions = {
  /** Light these nodes and dim every other. Null ids (a reference with no single source) are ignored; nothing left clears. */
  highlight(ids: ReadonlyArray<string | null | undefined>) {
    const real = ids.filter((id): id is string => typeof id === 'string' && id !== '');
    set(real.length ? new Set(real) : null);
  },
  clear() {
    set(null);
  },
};

export const referenceHighlight = {
  ...actions,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  stateOf(id: string): NodeHighlight {
    if (!current) return null;
    return current.has(id) ? 'on' : 'dim';
  },
};

/** Stable across renders, so it is safe in a dependency list. */
export function useReferenceHighlight(): typeof actions {
  return actions;
}

/** One card's slice: it re-renders only when ITS state flips. */
export function useNodeHighlight(id: string): NodeHighlight {
  return useSyncExternalStore(referenceHighlight.subscribe, () => referenceHighlight.stateOf(id));
}
