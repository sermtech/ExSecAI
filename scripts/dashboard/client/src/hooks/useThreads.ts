import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  listThreads,
  getThread,
  delegateThread,
  approveThreadPlan,
  refineThreadPlan,
  steerThread,
  stopThread,
  mergeThread,
  requestThreadChanges,
  markThreadDone,
  commentOnThreadDiff,
  deleteThread,
  updatePlanTasks,
  approveThreadTasks,
  continueThread,
} from '../lib/api/threads';
import { fetchJSON, BASE } from '../lib/api/base';
import type { Thread, ThreadMode, ThreadStatus, PlanStyle, PlanTask, DiffCommentSide } from '../lib/types/thread';
import { isGoneError } from '../components/shell/shell-model';
import { useToast } from './useToast';

/**
 * One workspace's threads, polled every 5s -- until the workspace answers 404:
 * it no longer exists, so asking again is pointless (the sidebar's tree poll
 * stops the same way).
 */
export function useThreads(wsId: string | undefined) {
  return useQuery({
    queryKey: ['threads', wsId],
    queryFn: () => listThreads(wsId!),
    enabled: !!wsId,
    refetchInterval: (query) => (isGoneError(query.state.error) ? false : 5000),
    retry: (count, err) => !isGoneError(err) && count < 3,
  });
}

/** A thread from the cross-workspace list, which names its workspace. */
export type ThreadWithWorkspace = Thread & { workspaceId: string };

/** Every key under this prefix is a cross-workspace thread list. */
const THREADS_ACROSS_KEY = ['threads-across'] as const;

/**
 * Threads in the given states across EVERY workspace, newest first, in ONE
 * request (`GET /api/threads?status=a,b`; CROSS-16 -- Home used to ask each
 * workspace in turn). A status the server does not know is a 400.
 */
export function useThreadsAcrossWorkspaces(statuses: readonly ThreadStatus[], refetchInterval: number) {
  const status = statuses.join(',');
  return useQuery({
    queryKey: [...THREADS_ACROSS_KEY, status],
    // ThreadStatus words are [a-z_], so the list needs no encoding.
    queryFn: () => fetchJSON<ThreadWithWorkspace[]>(`${BASE}/threads?status=${status}`),
    refetchInterval,
  });
}

/**
 * One thread with its events.jsonl (GET /threads/:id), for the review pane's
 * Conversation view (CODE-03). Polled while the thread is live; a settled
 * thread's record no longer changes.
 */
export function useThreadRecord(wsId: string, threadId: string, live: boolean) {
  return useQuery({
    queryKey: ['thread', wsId, threadId],
    queryFn: () => getThread(wsId, threadId),
    refetchInterval: live ? 5000 : false,
  });
}

export interface DelegateInput {
  prompt: string;
  title?: string;
  mode: ThreadMode;
  model?: string | null;
  planFirst: boolean;
  parentId?: string | null;
  planStyle?: PlanStyle;
  /** Optional best-of-N: when >= 2 the API returns Thread[]; absent/1 = single Thread. */
  attempts?: number;
}

export function useThreadCommands(wsId: string) {
  const qc = useQueryClient();
  const { showToast } = useToast();
  // The list AND every open thread record: a steer or comment adds to a
  // thread's conversation, which the review pane reads from the record. Home's
  // cross-workspace list shows the same thread, so it is refetched too.
  const invalidate = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['threads', wsId] }),
    qc.invalidateQueries({ queryKey: ['thread', wsId] }),
    qc.invalidateQueries({ queryKey: THREADS_ACROSS_KEY }),
  ]);
  // A merge or Mark done changes the workspace's files on disk: refetch its
  // tree and any open file, or the explorer keeps showing the pre-merge tree
  // until a reload (CODE-15). Keys from hooks/useFileTree and useFileContent.
  const invalidateFiles = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['fileTree', wsId] }),
    qc.invalidateQueries({ queryKey: ['fileContent', wsId] }),
  ]);
  // Surface mutation failures as error toasts (delegate is excluded: the
  // composer already shows its error inline).
  const errToast = (action: string) => (err: unknown) =>
    showToast('error', `${action} failed: ${(err as Error).message || 'Unknown error'}`);

  const delegate = useMutation<Thread | Thread[], Error, DelegateInput>({
    mutationFn: (data: DelegateInput) => delegateThread(wsId, data),
    onSettled: invalidate,
  });

  const approve = useMutation({
    mutationFn: (threadId: string) => approveThreadPlan(wsId, threadId),
    onSettled: invalidate,
    onError: errToast('Approve'),
  });

  const refine = useMutation({
    mutationFn: ({ threadId, feedback }: { threadId: string; feedback: string }) =>
      refineThreadPlan(wsId, threadId, feedback),
    onSettled: invalidate,
    onError: errToast('Refine'),
  });

  const steer = useMutation({
    mutationFn: ({ threadId, text }: { threadId: string; text: string }) =>
      steerThread(wsId, threadId, text),
    onSettled: invalidate,
    onError: errToast('Steer'),
  });

  const stop = useMutation({
    mutationFn: (threadId: string) => stopThread(wsId, threadId),
    onSettled: invalidate,
    onError: errToast('Stop'),
  });

  const merge = useMutation({
    mutationFn: (threadId: string) => mergeThread(wsId, threadId),
    onSettled: invalidate,
    onSuccess: invalidateFiles,
    onError: errToast('Merge'),
  });

  const requestChanges = useMutation({
    mutationFn: ({ threadId, feedback }: { threadId: string; feedback: string }) =>
      requestThreadChanges(wsId, threadId, feedback),
    onSettled: invalidate,
    onError: errToast('Request changes'),
  });

  const markDone = useMutation({
    mutationFn: (threadId: string) => markThreadDone(wsId, threadId),
    onSettled: invalidate,
    onSuccess: invalidateFiles,
    onError: errToast('Mark done'),
  });

  const comment = useMutation({
    mutationFn: ({ threadId, path, line, side, body }: {
      threadId: string; path: string; line: number; side: DiffCommentSide; body: string;
    }) => commentOnThreadDiff(wsId, threadId, { path, line, side, body }),
    onSettled: invalidate,
    onError: errToast('Comment'),
  });

  const remove = useMutation({
    mutationFn: (threadId: string) => deleteThread(wsId, threadId),
    onSettled: invalidate,
    onError: errToast('Delete'),
  });

  const savePlanTasks = useMutation({
    mutationFn: ({ threadId, tasks }: { threadId: string; tasks: PlanTask[] }) =>
      updatePlanTasks(wsId, threadId, tasks),
    onSettled: invalidate,
    onError: errToast('Save edits'),
  });

  const approveTasks = useMutation({
    mutationFn: (threadId: string) => approveThreadTasks(wsId, threadId),
    onSettled: invalidate,
    onError: errToast('Approve & run'),
  });

  const continueThreadMut = useMutation({
    mutationFn: ({ threadId, text }: { threadId: string; text: string }) =>
      continueThread(wsId, threadId, text),
    onSettled: invalidate,
    onError: errToast('Continue'),
  });

  return {
    delegate, approve, refine, steer, stop, merge, requestChanges, markDone,
    comment, remove, savePlanTasks, approveTasks,
    continueThread: continueThreadMut,
  };
}
