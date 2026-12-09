/**
 * Persistence helpers for the Agent page's hideable left file-tree rail.
 *
 * Pure functions over an injectable Storage-like object so they unit-test in a
 * plain Node runner (the client test env has no jsdom/localStorage). The React
 * hook `useAgentRail` wires these to the real `localStorage`.
 *
 * Keys: `agent.rail.open` (boolean) + `agent.rail.width` (clamped px).
 */

export const RAIL_MIN_WIDTH = 180;
export const RAIL_MAX_WIDTH = 460;
export const RAIL_DEFAULT_WIDTH = 264;

export const RAIL_OPEN_KEY = 'agent.rail.open';
export const RAIL_WIDTH_KEY = 'agent.rail.width';

/** The slice of the Storage interface we depend on (so tests can inject a fake). */
export interface RailStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function clampRailWidth(n: number): number {
  if (!Number.isFinite(n)) return RAIL_DEFAULT_WIDTH;
  return Math.max(RAIL_MIN_WIDTH, Math.min(RAIL_MAX_WIDTH, Math.round(n)));
}

export function loadRailOpen(store: RailStore | null, fallback = true): boolean {
  if (!store) return fallback;
  const raw = store.getItem(RAIL_OPEN_KEY);
  if (raw === null) return fallback;
  return raw === 'true';
}

export function saveRailOpen(store: RailStore | null, open: boolean): void {
  if (!store) return;
  store.setItem(RAIL_OPEN_KEY, String(open));
}

export function loadRailWidth(store: RailStore | null): number {
  if (!store) return RAIL_DEFAULT_WIDTH;
  const raw = store.getItem(RAIL_WIDTH_KEY);
  if (raw === null) return RAIL_DEFAULT_WIDTH;
  const n = Number(raw);
  if (!Number.isFinite(n)) return RAIL_DEFAULT_WIDTH;
  return clampRailWidth(n);
}

export function saveRailWidth(store: RailStore | null, width: number): void {
  if (!store) return;
  store.setItem(RAIL_WIDTH_KEY, String(clampRailWidth(width)));
}
