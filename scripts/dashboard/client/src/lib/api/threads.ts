import { fetchJSON, JSON_HEADERS, idUrl } from './base';
import type { Thread, ThreadEvent, ThreadDiff, ThreadMode, PlanStyle, PlanTask, DiffCommentSide } from '../types/thread';

const threadsUrl = (wsId: string, suffix = '') =>
  idUrl('workspaces', wsId, `/threads${suffix}`);

export const listThreads = (wsId: string) =>
  fetchJSON<Thread[]>(threadsUrl(wsId));

export const getThread = (wsId: string, threadId: string) =>
  fetchJSON<Thread & { events: ThreadEvent[] }>(threadsUrl(wsId, `/${threadId}`));

export const delegateThread = (wsId: string, data: {
  prompt: string; title?: string; mode: ThreadMode; model?: string | null; planFirst: boolean;
  parentId?: string | null; planStyle?: PlanStyle; attempts?: number;
}) =>
  fetchJSON<Thread | Thread[]>(threadsUrl(wsId), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(data),
  });

export const updatePlanTasks = (wsId: string, threadId: string, tasks: PlanTask[]) =>
  fetchJSON<Thread>(threadsUrl(wsId, `/${threadId}/plan-tasks`), {
    method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ tasks }),
  });

export const approveThreadTasks = (wsId: string, threadId: string) =>
  fetchJSON<{ parent: Thread; children: Thread[] }>(
    threadsUrl(wsId, `/${threadId}/approve-tasks`), {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({}),
    });

export const getThreadDiff = (wsId: string, threadId: string) =>
  fetchJSON<ThreadDiff>(threadsUrl(wsId, `/${threadId}/diff`));

const command = (wsId: string, threadId: string, action: string, body?: object) =>
  fetchJSON<Thread>(threadsUrl(wsId, `/${threadId}/${action}`), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body ?? {}),
  });

export const approveThreadPlan = (wsId: string, threadId: string) =>
  command(wsId, threadId, 'approve');

export const refineThreadPlan = (wsId: string, threadId: string, feedback: string) =>
  command(wsId, threadId, 'refine', { feedback });

export const steerThread = (wsId: string, threadId: string, text: string) =>
  command(wsId, threadId, 'steer', { text });

export const stopThread = (wsId: string, threadId: string) =>
  command(wsId, threadId, 'stop');

export const mergeThread = (wsId: string, threadId: string) =>
  command(wsId, threadId, 'merge');

export const requestThreadChanges = (wsId: string, threadId: string, feedback: string) =>
  command(wsId, threadId, 'request-changes', { feedback });

export const markThreadDone = (wsId: string, threadId: string) =>
  command(wsId, threadId, 'mark-done');

export const commentOnThreadDiff = (
  wsId: string,
  threadId: string,
  data: { path: string; line: number; side: DiffCommentSide; body: string },
) => command(wsId, threadId, 'comments', data);

export const markThreadRead = (wsId: string, threadId: string) =>
  command(wsId, threadId, 'read');

export const continueThread = (wsId: string, threadId: string, text: string) =>
  command(wsId, threadId, 'continue', { text });

export const listTriage = (wsId: string) =>
  fetchJSON<Thread[]>(threadsUrl(wsId, '/triage'));

export const deleteThread = (wsId: string, threadId: string) =>
  fetchJSON<{ deleted: boolean }>(threadsUrl(wsId, `/${threadId}`), { method: 'DELETE' });

export const openInEditor = (
  wsId: string,
  opts: { path: string; line?: number; base?: 'workspace' | 'worktree'; threadId?: string },
) =>
  fetchJSON<{ opened: string }>(
    `${idUrl('workspaces', wsId)}/open-in-editor`,
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(opts) },
  );
