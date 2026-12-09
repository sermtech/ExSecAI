/**
 * A per-node list kept in the automation's state: `state.<group>.<nodeId>` is an
 * array. `google` keeps its at-most-once ledger in `once`, `new-only` its seen
 * keys in `newOnly`.
 *
 * A malformed slot THROWS. The tempting `?? []` is how a ledger that got
 * corrupted reads as empty and re-sends everything it ever sent.
 */

import { isRecord } from './node-type.ts';

export function readSlot(state: Record<string, unknown>, group: string, nodeId: string): unknown[] {
  const groupValue = state[group];
  if (groupValue === undefined) return [];
  if (!isRecord(groupValue)) throw new Error(`state.${group} must be an object of node id -> list, found ${typeof groupValue}`);
  const slot = groupValue[nodeId];
  if (slot === undefined) return [];
  if (!Array.isArray(slot)) throw new Error(`state.${group}.${nodeId} must be a list, found ${typeof slot}`);
  return slot;
}

/** `state` with the slot replaced, keeping only the NEWEST `cap` entries. */
export function withSlot(
  state: Record<string, unknown>, group: string, nodeId: string, entries: readonly unknown[], cap: number,
): Record<string, unknown> {
  const groupValue = state[group];
  const others = isRecord(groupValue) ? groupValue : {};
  return { ...state, [group]: { ...others, [nodeId]: entries.slice(-cap) } };
}
