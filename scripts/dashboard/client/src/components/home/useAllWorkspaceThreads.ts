import { useWorkspaces } from '../../hooks/useWorkspaces';
import { useThreadsAcrossWorkspaces } from '../../hooks/useThreads';
import type { ThreadStatus } from '../../lib/types/thread';
import type { WorkspaceThread } from './home-model';

/**
 * The thread states Home shows: "Needs you" (home-model THREAD_WAITING) plus
 * "Running" (THREAD_RUNNING). The test derives the same set from home-model's
 * own functions, so a state added there and not here fails it.
 */
export const HOME_THREAD_STATUSES: readonly ThreadStatus[] = [
  'queued', 'planning', 'running', 'awaiting_approval', 'needs_review', 'conflict',
];

/**
 * Every workspace's threads in the states Home shows, for "Needs you" and
 * "Running", polled every 30s while Home is mounted.
 *
 * ONE request across all workspaces (`GET /api/threads?status=...`, CROSS-16);
 * it used to be one per workspace, ~21 every 30s. The server names each
 * thread's workspace by id, and the name comes from the workspace list.
 *
 * `isError`: the workspace list or the thread list failed with nothing
 * loaded -- so Home must not say "nothing is waiting" from a partial list.
 */
export function useAllWorkspaceThreads(): { threads: WorkspaceThread[]; isLoading: boolean; isError: boolean } {
  const { data: workspaces, isLoading: wsLoading, isError: wsError } = useWorkspaces();
  const { data: list, isLoading: threadsLoading, isError: threadsError } =
    useThreadsAcrossWorkspaces(HOME_THREAD_STATUSES, 30_000);

  const names = new Map((workspaces ?? []).map(ws => [ws.id, ws.name]));
  // A workspace removed between the two reads has no name left: show its id.
  const threads: WorkspaceThread[] = (list ?? []).map(({ workspaceId, ...thread }) => ({
    workspaceId,
    workspaceName: names.get(workspaceId) ?? workspaceId,
    thread,
  }));

  return {
    threads,
    isLoading: wsLoading || threadsLoading,
    isError: (wsError && !workspaces) || (threadsError && !list),
  };
}
