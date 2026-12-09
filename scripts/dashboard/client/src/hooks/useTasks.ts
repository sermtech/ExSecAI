import { useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSchedulerStatus } from './useEvents';
import { fetchTasks, fetchTask, createTask, updateTask, deleteTask, deleteTaskPermanently, runTask, abortTask, fetchOutputFiles, moveTask } from '../lib/api';
import type { TaskSummary } from '../lib/types';
import { useToast } from './useToast';
import { useSSEBackedQuery } from './useSSESnapshot';
import { tasksTopic } from '../lib/stream-topics';

export function useTasks(project?: string, enabled = true) {
  return useSSEBackedQuery<TaskSummary[]>({
    queryKey: ['tasks', project],
    queryFn: () => fetchTasks(project),
    topic: tasksTopic(project),
    enabled,
  });
}

export function useTask(name: string) {
  return useQuery({ queryKey: ['task', name], queryFn: () => fetchTask(name), enabled: !!name, refetchInterval: 5000 });
}

export function useOutputFiles(name: string, isRunning?: boolean) {
  return useQuery({ queryKey: ['outputFiles', name], queryFn: () => fetchOutputFiles(name), enabled: !!name, refetchInterval: isRunning ? 10000 : false });
}

export function useCreateTask() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: (data: { name: string; content: string; project?: string }) => createTask(data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['tasks'] }); qc.invalidateQueries({ queryKey: ['projects'] }); },
    // A 409 ("Task already exists") or 400 used to reach the user as nothing.
    onError: (error: Error) => { showToast('error', error.message || 'Failed to create task'); },
  });
}

/**
 * Tasks whose `Schedule:` line the scheduler could not parse, keyed by task
 * name, valued by its parse error (TASKS-24). The scheduler is the one judge
 * (`server/lib/scheduler.js` registers such a job as state "broken"); this reads
 * the SAME `useSchedulerStatus` query the shell's status island already polls,
 * so it costs no request of its own.
 */
export function useBrokenSchedules(): Map<string, string> {
  const { data } = useSchedulerStatus();
  return useMemo(() => {
    const broken = new Map<string, string>();
    for (const job of data?.jobs ?? []) {
      if (job.state === 'broken') broken.set(job.taskName, job.parseError || 'The scheduler could not parse this schedule');
    }
    return broken;
  }, [data]);
}

export function useUpdateTask() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: ({ name, data }: { name: string; data: Record<string, unknown> }) => updateTask(name, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tasks'] });
      qc.invalidateQueries({ queryKey: ['task'] });
      showToast('success', 'Task updated');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to update task');
    }
  });
}

export function useDeleteTask() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: (name: string) => deleteTask(name),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tasks'] });
      qc.invalidateQueries({ queryKey: ['projects'] });
      showToast('success', 'Task archived');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to archive task');
    }
  });
}

export function useDeleteTaskPermanently() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: (name: string) => deleteTaskPermanently(name),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tasks'] });
      qc.invalidateQueries({ queryKey: ['projects'] });
      showToast('info', 'Task deleted permanently');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to delete task');
    }
  });
}

export function useMoveTask() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: ({ name, targetProject }: { name: string; targetProject: string }) => moveTask(name, targetProject),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tasks'] });
      qc.invalidateQueries({ queryKey: ['task'] });
      qc.invalidateQueries({ queryKey: ['projects'] });
      showToast('success', 'Task moved');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to move task');
    }
  });
}

export function useRunTask() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: (name: string) => runTask(name),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tasks'] });
      qc.invalidateQueries({ queryKey: ['status'] });
      showToast('success', 'Task started successfully');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to start task');
    }
  });
}

export function useAbortTask() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: (name: string) => abortTask(name),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tasks'] });
      qc.invalidateQueries({ queryKey: ['task'] });
      qc.invalidateQueries({ queryKey: ['status'] });
      showToast('info', 'Task stopped');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to stop task');
    }
  });
}
