/**
 * Pure state for a project's terminals (docs/plans/2026-10-14-project-terminals-spec.md).
 *
 * No React and no network. The SERVER owns what a terminal IS (its row: id,
 * name, colour, alive, activity); this module owns only where each one SITS --
 * the split tree of groups -- plus the few terminals this client created or
 * closed that the server's list has not caught up with yet. It was the IDE's
 * own terminal reducer until the IDE, the Workspace page and the chat panel
 * came to render one component; tab ids are now the server's terminal ids.
 */
import type { TerminalActivity, TerminalRow } from '../../lib/api/terminal';
import { GENERAL_PROJECT_ID } from '../../lib/api/chat-projects';
import { toTerminalInput } from '../../lib/terminal-dictation';
import {
  freshSplitState, addTab, removeTabEverywhere, setActive as setLeafActive,
  leafWithTab, splitLeaf, syncTabs, focusLeaf, findLeaf, isValidSplitState,
  moveTab, allTabIds, leaves, arrangeInGrid,
  type SplitState, type SplitOrientation, type SplitNode,
} from '../../lib/split-tree';

export interface ProjectTermState {
  /** How the project's terminals are arranged into groups. Saved on the server. */
  layout: SplitState<string>;
  /** Created by this client (the POST answered) but not yet in a server list. */
  pending: TerminalRow[];
  /**
   * Closed by this client while the server still lists them: never
   * adopted back. Drains as soon as the server stops listing an id.
   */
  retired: string[];
  /**
   * DERIVED, never written on its own: the focused group's active terminal. The
   * layout is the single source of truth for what is in front, so two surfaces
   * can never disagree about which terminal that is.
   */
  activeId: string | null;
}

export type ProjectTermAction =
  | { type: 'reconcile'; serverIds: string[] }
  | { type: 'place'; row: TerminalRow; split?: SplitOrientation }
  | { type: 'setActive'; id: string }
  | { type: 'focusLeaf'; leafId: string }
  | { type: 'move'; id: string; fromLeafId: string; toLeafId: string }
  /** Show 1, 2 or 4 of the EXISTING terminals at once. Creates nothing. */
  | { type: 'applyPreset'; preset: LayoutPreset }
  /** The 'side' layout with `first` on the left (focused) and `second` on the right. */
  | { type: 'showPair'; first: string; second: string }
  /** This client closed it (the DELETE answered): it leaves now, for good. */
  | { type: 'forget'; id: string };

/** The project key the server's routes take: a workspace id, or `general`. */
export function wsKeyOf(workspaceId: string | null): string {
  return workspaceId ?? GENERAL_PROJECT_ID;
}

/** The rows of ONE project out of a list that holds every project's terminals. */
export function rowsOfProject(rows: TerminalRow[], wsKey: string): TerminalRow[] {
  return rows.filter((r) => wsKeyOf(r.workspaceId) === wsKey);
}

/** The ONE place activeId is computed, so it cannot drift from the layout. */
function withLayout(layout: SplitState<string>, pending: TerminalRow[], retired: string[]): ProjectTermState {
  const focused = findLeaf(layout, layout.focusedLeafId);
  return { layout, pending, retired, activeId: focused?.activeTabId ?? null };
}

/**
 * The state a project starts in, from what GET /projects/:wsKey answered. The
 * stored layout is opaque JSON from the server: a corrupt or missing one becomes
 * one group holding every terminal, and whatever the source, the layout ends up
 * naming exactly the terminals that exist.
 */
export function initProjectTerms(stored: unknown, serverIds: string[]): ProjectTermState {
  const base = isValidSplitState(stored) ? (stored as SplitState<string>) : freshSplitState(serverIds);
  return withLayout(syncTabs(base, serverIds), [], []);
}

function targetIds(state: ProjectTermState, serverIds: string[]): string[] {
  const listed = new Set(serverIds);
  return [
    ...serverIds.filter(id => !state.retired.includes(id)),
    ...state.pending.filter(r => !listed.has(r.id)).map(r => r.id),
  ];
}

/**
 * True when the layout no longer names exactly the terminals that exist (the
 * server's plus this client's pending ones), or a pending one has been listed.
 * Exact on purpose: the caller runs it on every render to decide whether to
 * reconcile, so a false positive would loop.
 */
export function needsReconcile(state: ProjectTermState, serverIds: string[]): boolean {
  const listed = new Set(serverIds);
  if (state.pending.some(r => listed.has(r.id))) return true;
  if (state.retired.some(id => !listed.has(id))) return true;
  const want = targetIds(state, serverIds);
  const have = allTabIds(state.layout);
  return want.length !== have.length || want.some(id => !have.includes(id));
}

/** What to render: the server's rows, then pending ones it has not listed. The server row wins. */
export function visibleRows(serverRows: TerminalRow[], state: ProjectTermState): TerminalRow[] {
  const listed = new Set(serverRows.map(r => r.id));
  return [...serverRows, ...state.pending.filter(r => !listed.has(r.id))];
}

/** The terminal shown in each group: every group's active one. */
export function onScreenIds(state: ProjectTermState): string[] {
  return leaves(state.layout.root)
    .map(l => l.activeTabId)
    .filter((id): id is string => id !== null);
}

// --- Layout presets ---

export type LayoutPreset = 'one' | 'side' | 'stacked' | 'grid';

/** How many panes a preset asks for; fewer terminals mean fewer panes. */
export const PRESET_SIZE: Record<LayoutPreset, number> = { one: 1, side: 2, stacked: 2, grid: 4 };

/**
 * The cells (rows of groups) a preset makes of `ordered` terminals, the active
 * one first. Pane i shows ordered[i]; every leftover terminal goes behind the
 * LAST pane's visible one, in order. With 2 terminals, two by two has no 2x2
 * to draw and becomes two side by side; with 3, the bottom row is one
 * full-width pane.
 */
function presetGrid(preset: LayoutPreset, ordered: string[]): string[][][] {
  const panes = Math.min(PRESET_SIZE[preset], ordered.length);
  const cells: string[][] = ordered.slice(0, panes).map(id => [id]);
  cells[panes - 1].push(...ordered.slice(panes));
  if (panes === 1) return [[cells[0]]];
  if (preset === 'stacked') return cells.map(c => [c]);
  if (panes === 2) return [cells];
  return [cells.slice(0, 2), cells.slice(2)];
}

const isLeaf = (n: SplitNode<string>) => n.kind === 'leaf';
const isRowOfLeaves = (n: SplitNode<string>) =>
  n.kind === 'split' && n.orientation === 'row' && n.children.length === 2 && n.children.every(isLeaf);

/**
 * Which preset the tree's SHAPE is, or null for a hand-made one. Derived, never
 * stored: the layout stays the one source of truth. Leftover tabs behind the
 * last pane do not change the shape.
 */
export function derivePreset(layout: SplitState<string>): LayoutPreset | null {
  const root = layout.root;
  if (root.kind === 'leaf') return 'one';
  if (root.children.length !== 2) return null;
  const [first, second] = root.children;
  if (root.orientation === 'row') return root.children.every(isLeaf) ? 'side' : null;
  if (root.children.every(isLeaf)) return 'stacked';
  if (isRowOfLeaves(first) && (isLeaf(second) || isRowOfLeaves(second))) return 'grid';
  return null;
}

export function projectTermReducer(state: ProjectTermState, action: ProjectTermAction): ProjectTermState {
  switch (action.type) {
    case 'reconcile': {
      const listed = new Set(action.serverIds);
      const pending = state.pending.filter(r => !listed.has(r.id));
      const retired = state.retired.filter(id => listed.has(id));
      // Closed elsewhere: leaves its groups (an emptied group is pruned).
      // Opened elsewhere: joins the focused group.
      const layout = syncTabs(state.layout, targetIds({ ...state, pending, retired }, action.serverIds));
      return withLayout(layout, pending, retired);
    }

    case 'place': {
      const { row } = action;
      const pending = state.pending.some(r => r.id === row.id) ? state.pending : [...state.pending, row];
      let layout = state.layout;
      if (action.split) {
        // The server list may have adopted it into the focused group already.
        layout = removeTabEverywhere(layout, row.id);
        layout = allTabIds(layout).length === 0
          ? addTab(layout, layout.focusedLeafId, row.id)
          : splitLeaf(layout, layout.focusedLeafId, action.split, [row.id]);
      } else {
        const leaf = leafWithTab(layout, row.id);
        layout = leaf
          ? setLeafActive(layout, leaf.id, row.id)
          : addTab(layout, layout.focusedLeafId, row.id);
      }
      return withLayout(layout, pending, state.retired);
    }

    case 'setActive': {
      const leaf = leafWithTab(state.layout, action.id);
      if (!leaf) return state;
      return withLayout(setLeafActive(state.layout, leaf.id, action.id), state.pending, state.retired);
    }

    case 'focusLeaf': {
      const layout = focusLeaf(state.layout, action.leafId);
      return layout === state.layout ? state : withLayout(layout, state.pending, state.retired);
    }

    case 'move': {
      const layout = moveTab(state.layout, action.id, action.fromLeafId, action.toLeafId);
      return layout === state.layout ? state : withLayout(layout, state.pending, state.retired);
    }

    case 'applyPreset': {
      const all = allTabIds(state.layout);
      if (all.length === 0) return state;
      const first = state.activeId && all.includes(state.activeId) ? state.activeId : all[0];
      const ordered = [first, ...all.filter(id => id !== first)];
      const layout = arrangeInGrid(state.layout, presetGrid(action.preset, ordered));
      return withLayout(layout, state.pending, state.retired);
    }

    case 'showPair': {
      const all = allTabIds(state.layout);
      if (action.first === action.second || !all.includes(action.first) || !all.includes(action.second)) return state;
      const ordered = [action.first, action.second, ...all.filter(id => id !== action.first && id !== action.second)];
      const layout = arrangeInGrid(state.layout, presetGrid('side', ordered));
      return withLayout(layout, state.pending, state.retired);
    }

    case 'forget': {
      return withLayout(
        removeTabEverywhere(state.layout, action.id),
        state.pending.filter(r => r.id !== action.id),
        state.retired.includes(action.id) ? state.retired : [...state.retired, action.id],
      );
    }
  }
}

// --- Status ---

export type TerminalDotKind = 'running' | 'idle' | 'failed' | 'stopped';

/**
 * How a terminal's status is drawn. `unknown` -- no shell marker ever arrived --
 * draws NOTHING: the dashboard never guesses a status it was not told.
 */
export function terminalDot(activity: TerminalActivity): { kind: TerminalDotKind; label: string } | null {
  switch (activity.status) {
    case 'unknown': return null;
    case 'running': return { kind: 'running', label: 'Running' };
    case 'idle': return { kind: 'idle', label: 'Idle' };
    case 'failed': return { kind: 'failed', label: `Failed (exit ${activity.exitCode})` };
    case 'stopped': return { kind: 'stopped', label: 'Stopped' };
  }
}

/** A finish this long or longer, off screen, earns a toast and a chime. */
export const LONG_FINISH_MS = 30_000;

export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function finishMessage(name: string, finish: NonNullable<TerminalActivity['lastFinish']>): string {
  const after = formatDuration(finish.durationMs);
  return finish.exitCode === 0
    ? `${name}: finished after ${after}`
    : `${name}: exited ${finish.exitCode} after ${after}`;
}

/** Per terminal, the `at` of the last finish already seen (null: none yet). */
export type SeenFinishes = Record<string, number | null>;

/**
 * Compare two activity snapshots and return the finishes worth a notice: NEW
 * (a different `at` than last seen) and at least LONG_FINISH_MS long. The first
 * snapshot (`prev` null) and a terminal absent from `prev` only record what they
 * see -- a finish that happened before we were looking is not news.
 */
export function newLongFinishes(
  prev: SeenFinishes | null,
  next: Record<string, TerminalActivity>,
): { seen: SeenFinishes; finished: { id: string; lastFinish: NonNullable<TerminalActivity['lastFinish']> }[] } {
  const seen: SeenFinishes = {};
  const finished: { id: string; lastFinish: NonNullable<TerminalActivity['lastFinish']> }[] = [];
  for (const [id, activity] of Object.entries(next)) {
    const lf = activity.lastFinish;
    seen[id] = lf ? lf.at : null;
    if (!prev || !(id in prev) || !lf) continue;
    if (prev[id] !== lf.at && lf.durationMs >= LONG_FINISH_MS) finished.push({ id, lastFinish: lf });
  }
  return { seen, finished };
}

// --- Shell quoting ---

/**
 * Make a dropped file path safe to TYPE at the shell prompt. Two layers, both
 * load-bearing (2026-08-04 review finding):
 * - `toTerminalInput` first: an embedded CR/LF in a FILENAME (legal on NTFS,
 *   trivially present via a git checkout or an extracted archive) would press
 *   Enter in the live shell, and ESC would open an ANSI sequence -- quoting of
 *   any style cannot stop either, because they act at the PTY layer.
 * - SINGLE quotes with `''` doubling: PowerShell evaluates `$(...)`, `$var`
 *   and backticks inside DOUBLE quotes; only a single-quoted string is a true
 *   literal. A file named `report$(irm evil).md` must type as text, not run.
 * Returns '' when nothing survives sanitizing; the caller skips the insert.
 */
export function quotePathForShell(path: string): string {
  const clean = toTerminalInput(path);
  if (!clean) return '';
  return `'${clean.replace(/'/g, "''")}'`;
}
