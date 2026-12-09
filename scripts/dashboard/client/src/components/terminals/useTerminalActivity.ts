import { useSSESnapshot } from '../../hooks/useSSESnapshot';
import { STREAM_TOPICS } from '../../lib/stream-topics';
import type { TerminalActivity } from '../../lib/api/terminal';

export type TerminalActivityMap = Record<string, TerminalActivity>;

const EMPTY: TerminalActivityMap = {};

/**
 * Every terminal's live status, off the app's ONE multiplexed SSE connection
 * (the `terminal-activity` topic; never a new EventSource). Empty until the
 * first snapshot; a terminal absent from it keeps the activity its row carried.
 */
export function useTerminalActivity(): TerminalActivityMap {
  const { data } = useSSESnapshot<{ terminals?: TerminalActivityMap }>(STREAM_TOPICS.terminalActivity);
  return data?.terminals ?? EMPTY;
}
