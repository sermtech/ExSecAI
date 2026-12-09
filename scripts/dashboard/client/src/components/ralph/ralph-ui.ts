import type { RalphLoop } from '../../lib/types';
import type { SortKey, GroupBy } from './LoopListView';

// Data shared by the Ralph loop components. Kept out of RalphBadges.tsx because a
// module that exports components may export ONLY components
// (react-refresh/only-export-components).

export const ROW_BORDER: Record<string, string> = {
  idle: 'border-l-[var(--text-tertiary)]',
  running: 'border-l-ok',
  complete: 'border-l-info',
  failed: 'border-l-err',
};

/** Status text colors used across list/board views. */
export const STATUS_TEXT_COLOR: Record<string, string> = {
  running: 'text-ok',
  idle: 'text-[var(--text-tertiary)]',
  complete: 'text-info',
  failed: 'text-err',
};

/**
 * A loop's mode as a word (calm redesign, 2026-10-27): every mode is the same
 * neutral chip, so the word carries the meaning, not an identity colour.
 */
export const MODE_LABEL: Record<string, string> = {
  prd: 'PRD',
  evolve: 'Evolve',
  gan: 'GAN',
  goal: 'Goal',
};

export function modeLabel(mode: string | null | undefined): string {
  return MODE_LABEL[mode || 'prd'] ?? (mode || 'prd');
}

/** The mode filter's choices, Goal included (it had no UI until 2026-10-27). */
export const MODE_FILTERS: { value: string; label: string }[] = [
  { value: 'all', label: 'All' },
  ...Object.entries(MODE_LABEL).map(([value, label]) => ({ value, label })),
];

/**
 * The sort choices. 'category' was handled by the sort code but offered nowhere
 * until 2026-10-27 -- every key the comparator knows is offered here.
 */
export const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: 'lastRun', label: 'Last run' }, { value: 'name', label: 'Name' },
  { value: 'progress', label: 'Progress' }, { value: 'status', label: 'Status' },
  { value: 'created', label: 'Created' }, { value: 'mode', label: 'Mode' },
  { value: 'agent', label: 'Agent' }, { value: 'category', label: 'Category' },
];

export const GROUP_OPTIONS: { value: GroupBy; label: string }[] = [
  { value: 'none', label: 'None' }, { value: 'workflow', label: 'Workflow' },
  { value: 'status', label: 'Status' }, { value: 'mode', label: 'Mode' },
  { value: 'agent', label: 'Agent' },
];

export type DetailTab = 'prd' | 'evolve' | 'gan' | 'goal' | 'steering' | 'progress' | 'output' | 'files';

/**
 * A loop detail's tab set: the mode's own tab first, then the four every mode
 * shares. Steering (steering.md) is read by Ralph at runtime for ALL modes. A goal
 * loop gets a Goal tab; it used to fall through to the PRD tab, whose /prd read
 * has nothing to show for a goal loop.
 */
export function detailTabsFor(mode: string | null | undefined): DetailTab[] {
  const own: DetailTab = mode === 'evolve' ? 'evolve' : mode === 'gan' ? 'gan' : mode === 'goal' ? 'goal' : 'prd';
  return [own, 'steering', 'progress', 'output', 'files'];
}

/** Compute progress percentage for any loop mode. */
export function getProgressPct(loop: RalphLoop): number {
  const mode = loop.mode || 'prd';
  if (mode === 'evolve') return loop.bestScore ?? 0;
  // A goal loop has no stories: done is 100, otherwise its best judged score.
  if (mode === 'goal') return loop.goalDone ? 100 : (loop.bestScore ?? 0);
  const total = loop.storiesTotal || 0;
  return total > 0 ? Math.round(((loop.storiesDone || 0) / total) * 100) : 0;
}

/** "3/5", "72 best" or "done" -- the progress words every view shares. */
export function progressText(loop: RalphLoop): string | null {
  const mode = loop.mode || 'prd';
  if (mode === 'goal' && loop.goalDone) return 'done';
  if (mode === 'evolve' || mode === 'goal') return `${loop.bestScore ?? 0} best`;
  const total = loop.storiesTotal || 0;
  return total > 0 ? `${loop.storiesDone || 0}/${total}` : null;
}

/** "No loops match" message used by grid and list empty states. */
export const EMPTY_FILTER_MESSAGE = 'No loops match the current filters.';
