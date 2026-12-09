import type { Event } from '../../lib/types';

export type OutputTab = 'files' | 'results' | 'log' | 'trace' | 'session';

export const OUTPUT_TABS: ReadonlyArray<readonly [OutputTab, string]> = [
  ['files', 'Files'], ['results', 'Results'], ['log', 'Log'], ['trace', 'Trace'], ['session', 'Session'],
];

/** Where the page opens: a live run on its Log, a failed one on why (TASKS-12). */
export function initialTab(status: string): OutputTab {
  if (status === 'In Progress') return 'log';
  if (status === 'Failed') return 'results';
  return 'files';
}

/**
 * When a stats row was written. The ledger's stats rows carry `completed`
 * (core/cost-tracking.js#statsLog), not `ts`, so `new Date(evt.ts)` printed
 * "Invalid Date" on every session card (TASKS-30). An unreadable time is said
 * plainly rather than guessed.
 */
export function sessionTime(evt: Pick<Event, 'ts' | 'completed'>): string {
  const raw = evt.ts || evt.completed;
  const d = raw ? new Date(raw) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString() : 'Time not recorded';
}
