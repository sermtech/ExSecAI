import { STATUS_FILTERS } from '../../lib/status-ui';

/**
 * The task list's status filter values: the named statuses plus OTHER, which
 * holds every status the pills do not name (Unknown, Done, Evaluating, ...).
 * Without it "All 70" sat beside pills summing to 63, and those 7 tasks could
 * not be filtered to at all (TASKS-32).
 */
export const OTHER_STATUS = 'Other';
export const TASK_STATUS_FILTERS: readonly string[] = [...STATUS_FILTERS, OTHER_STATUS];

const NAMED = new Set<string>(STATUS_FILTERS.filter(s => s !== 'All'));

export function matchesStatusFilter(status: string | undefined, filter: string): boolean {
  if (filter === 'All') return true;
  if (filter === OTHER_STATUS) return !NAMED.has(status ?? '');
  return status === filter;
}

/** The count a filter value shows, from per-status counts. */
export function statusFilterCount(counts: Record<string, number>, filter: string): number {
  const entries = Object.entries(counts);
  if (filter === 'All') return entries.reduce((a, [, n]) => a + n, 0);
  if (filter === OTHER_STATUS) return entries.filter(([s]) => !NAMED.has(s)).reduce((a, [, n]) => a + n, 0);
  return counts[filter] ?? 0;
}
