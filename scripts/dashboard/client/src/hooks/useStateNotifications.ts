import { useCallback, useEffect, useRef } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useWebSocketBase } from './useWebSocketBase';

/**
 * How long `task_changed` invalidations are collected before one flush.
 * One task write arrives as a BURST of task_changed messages (the watcher
 * reports the task file and its _output writes separately), and invalidating
 * on each one refetched /api/projects about seven times back to back for a
 * single schedule toggle (TASKS-42). A quarter second is below what reads as
 * lag and long enough to cover the burst.
 */
export const INVALIDATE_BATCH_MS = 250;

/**
 * Global hook that connects to /ws/task-stream and handles two message types:
 *   - task_changed: broadcast by Chokidar on task file writes
 *   - state_changed: broadcast by services when ralph loops or workflows change state
 *
 * Invalidates relevant React Query caches so all pages update without polling.
 * task_changed invalidations are batched (INVALIDATE_BATCH_MS, one call per
 * distinct query key); state_changed ones still apply at once.
 * Mount once in Layout.tsx so it is always active.
 */
export function useStateNotifications() {
  const queryClient = useQueryClient();
  // Distinct query keys waiting for the next flush, keyed by their JSON.
  const pending = useRef(new Map<string, QueryKey>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    pending.current.clear();
  }, []);

  const invalidateSoon = useCallback((keys: QueryKey[]) => {
    for (const key of keys) pending.current.set(JSON.stringify(key), key);
    if (timer.current !== null) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      const batch = [...pending.current.values()];
      pending.current.clear();
      for (const queryKey of batch) queryClient.invalidateQueries({ queryKey });
    }, INVALIDATE_BATCH_MS);
  }, [queryClient]);

  const handleMessage = useCallback((msg: Record<string, unknown>) => {
    if (msg.type === 'task_changed') {
      invalidateSoon([
        ['tasks'],
        ['task', msg.taskName as string],
        ['outputFiles', msg.taskName],
        ['projects'],
        ['status'],
      ]);
    } else if (msg.type === 'state_changed') {
      switch (msg.entityType) {
        case 'ralph_loop':
          queryClient.invalidateQueries({ queryKey: ['ralph-loops'] });
          queryClient.invalidateQueries({ queryKey: ['ralph-loops-grouped'] });
          queryClient.invalidateQueries({ queryKey: ['ralph-loop', msg.entityId] });
          // A ralph loop completing may represent a workflow branch -- refresh parent workflow too
          queryClient.invalidateQueries({ queryKey: ['workflows'] });
          queryClient.invalidateQueries({ queryKey: ['workflow-branches'] });
          break;
        case 'workflow':
          queryClient.invalidateQueries({ queryKey: ['workflows'] });
          queryClient.invalidateQueries({ queryKey: ['workflow', msg.entityId] });
          queryClient.invalidateQueries({ queryKey: ['workflow-branches', msg.entityId] });
          break;
      }
    }
  }, [queryClient, invalidateSoon]);

  useWebSocketBase({
    path: '/ws/task-stream',
    onMessage: handleMessage,
    label: 'StateNotifications',
  });
}
