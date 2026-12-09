import type { RunNodeStatus } from '../../lib/types';
import { StatusWord } from './StatusWord';

/**
 * What each status means, in plain words. `blocked` and `skipped` are different
 * facts the run record keeps apart, and reading one as the other sends the owner
 * looking for a person's decision where there was only a path not taken.
 */
const MEANING: Record<RunNodeStatus, string> = {
  ok: 'Finished normally',
  failed: 'Stopped with an error',
  running: 'Running now',
  paused: 'Paused; waiting to be resumed',
  pending: 'Has not started',
  blocked: 'Never ran: nothing reached it (an earlier step failed, or the run took another path)',
  skipped: 'Skipped on purpose: a person or the run chose to pass over it',
};

/**
 * A node's status in a recorded run: an icon and a sentence-case word, the same
 * vocabulary the canvas cards use (`status-word.ts`), with the meaning as its tooltip.
 */
export function StatusPill({ status }: { status: RunNodeStatus }) {
  return <StatusWord status={status} title={MEANING[status]} />;
}
