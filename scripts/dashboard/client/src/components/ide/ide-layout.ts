/**
 * Pure layout state for the IDE page's chrome: where the terminal panel sits,
 * how wide a pane was before it was collapsed, and what a collapsed pane's
 * 48px rail is allowed to say about the work behind it.
 *
 * The rail status functions are the honest half of this file. Each one reports
 * only what the page actually knows: a terminal's shell runs when the server
 * says it is alive, an editor needs you when it is dirty, and the explorer has
 * no live state at all -- so it claims none. No signal is invented to fill a
 * slot, and every status carries a spelled-out label so the colour is never the
 * only thing saying it.
 */

export type PanelPos = 'bottom' | 'right';

/** none = draw no dot at all; the other three map onto --ide-dot-*. */
export type RailTone = 'running' | 'attention' | 'idle' | 'none';

export interface RailStatus {
  /** Badge number; 0 means draw no badge. */
  count: number;
  tone: RailTone;
  /** Full sentence for title/aria-label -- the non-colour carrier. */
  label: string;
}

/** Width of a collapsed side pane: the VSCode activity bar. */
export const COLLAPSED_RAIL_PX = 48;
/** Height (or width, when it sits on the right) of the collapsed terminal strip. */
export const COLLAPSED_STRIP_PX = 28;

const POS_KEY = 'ide.panelPos';
const SIZES_KEY = 'ide.paneSizes';

// --- Rail status ---

export function terminalRailStatus(rows: { alive: boolean }[]): RailStatus {
  const count = rows.length;
  if (count === 0) return { count: 0, tone: 'none', label: 'No terminals' };
  const stopped = rows.filter(r => !r.alive).length;
  const noun = count === 1 ? 'terminal' : 'terminals';
  if (stopped === 0) {
    return {
      count,
      tone: 'running',
      label: `${count} ${noun}, ${count === 1 ? 'shell running' : 'all shells running'}`,
    };
  }
  return { count, tone: 'idle', label: count === 1 ? '1 terminal, stopped' : `${count} ${noun}, ${stopped} stopped` };
}

export function editorRailStatus(files: { isDirty?: boolean }[]): RailStatus {
  const count = files.length;
  if (count === 0) return { count: 0, tone: 'none', label: 'No open editors' };
  const dirty = files.filter(f => f.isDirty).length;
  const noun = count === 1 ? 'open editor' : 'open editors';
  if (dirty === 0) {
    return { count, tone: 'none', label: `${count} ${noun}, ${count === 1 ? 'saved' : 'all saved'}` };
  }
  return {
    count,
    tone: 'attention',
    label: `${count} ${noun}, ${count === 1 ? 'unsaved' : `${dirty} unsaved`}`,
  };
}

/**
 * The file explorer has no live state to report -- no watcher, no upload
 * progress, no modified count. It gets an icon and nothing else, deliberately.
 */
export function explorerRailStatus(): RailStatus {
  return { count: 0, tone: 'none', label: 'Explorer' };
}

// --- Persistence (app-level, not per workspace: one layout you keep) ---

export function loadPanelPos(): PanelPos {
  let raw: string | null = null;
  try { raw = localStorage.getItem(POS_KEY); } catch { /* storage unavailable */ }
  return raw === 'right' ? 'right' : 'bottom';
}

export function savePanelPos(pos: PanelPos): void {
  try { localStorage.setItem(POS_KEY, pos); } catch { /* quota -- ignore */ }
}

function readSizes(): Record<string, unknown> {
  let raw: string | null = null;
  try { raw = localStorage.getItem(SIZES_KEY); } catch { /* storage unavailable */ }
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * The width a pane had before it was collapsed. Expanding restores this rather
 * than snapping to minSize, which is what the library's own expand() would do
 * after a reload (its last-expanded memory is in-process only).
 */
export function loadPaneSize(paneId: string, fallback: number): number {
  const value = readSizes()[paneId];
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value <= COLLAPSED_RAIL_PX) return fallback;
  return value;
}

export function savePaneSize(paneId: string, px: number): void {
  if (!Number.isFinite(px) || px <= COLLAPSED_RAIL_PX) return;
  const sizes = readSizes();
  sizes[paneId] = px;
  try { localStorage.setItem(SIZES_KEY, JSON.stringify(sizes)); } catch { /* quota -- ignore */ }
}

// --- Keyboard scoping ---

/**
 * True when the event target sits inside a terminal. Ctrl+B is the tmux prefix
 * and Ctrl+J is a form feed, so the layout shortcuts must not steal them from a
 * live shell; the rail and the status bar are always available instead.
 *
 * Takes an EventTarget because a keydown with nothing focused reports `window`,
 * which has no closest().
 */
export function isTerminalFocusTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  return !!(target as Element).closest('.xterm-container, .xterm');
}
