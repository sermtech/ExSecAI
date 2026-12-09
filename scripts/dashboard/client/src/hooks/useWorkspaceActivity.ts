import { useSSESnapshot } from './useSSESnapshot';
import { STREAM_TOPICS } from '../lib/stream-topics';

/** What is working in one workspace. Mirrors the server's computeWorkspaceActivity. */
export interface WorkspaceActivity {
  /** The workspace's live chat agent is mid-turn. */
  agent: boolean;
  /** Delegated threads currently planning or running (parked ones do not count). */
  threads: number;
  /** A spin-off worktree is squash-merging into the workspace. */
  merging: boolean;
}

/** Keyed by workspace id, containing ONLY workspaces where something is happening. */
export type WorkspaceActivityMap = Record<string, WorkspaceActivity>;

/**
 * Live "an agent is working in here" state for every workspace, off the shared
 * SSE connection.
 *
 * `useSSESnapshot` rather than `useSSEBackedQuery` because there is no REST
 * twin to fall back to: this is in-memory server state (live turns, live
 * threads) that has no meaning at rest, so a cached first paint would be a
 * claim about the past dressed as the present. Until the first snapshot lands
 * the map is empty, which renders as "nothing working" -- the honest reading of
 * "we do not know yet", and the same thing an idle system shows.
 *
 * An absent workspace id means idle. That is what CLEARS a badge: the server
 * omits quiet workspaces, so nothing has to send a stop event.
 */
export function useWorkspaceActivity() {
  const { data, connected } = useSSESnapshot<WorkspaceActivityMap>(STREAM_TOPICS.workspaceActivity);
  return { activity: data ?? {}, connected };
}
