import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  listWorkspaceSchedule,
  createWorkspaceScheduleEntry,
  deleteWorkspaceScheduleEntry,
} from '../lib/api';
import { useToast } from './useToast';

const SCHEDULE_KEY = (id: string) => ['workspaceSchedule', id] as const;

export function useWorkspaceSchedule(id: string | undefined) {
  return useQuery({
    queryKey: SCHEDULE_KEY(id!),
    queryFn: () => listWorkspaceSchedule(id!),
    enabled: !!id,
    refetchInterval: 10000,
  });
}

export function useCreateWorkspaceScheduleEntry(id: string) {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: (data: { cron: string; prompt: string; title?: string; mode?: 'local' | 'worktree' }) =>
      createWorkspaceScheduleEntry(id, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: SCHEDULE_KEY(id) });
      showToast('success', 'Schedule entry created');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to create schedule entry');
    },
  });
}

export function useDeleteWorkspaceScheduleEntry(id: string) {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: (entryId: string) => deleteWorkspaceScheduleEntry(id, entryId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: SCHEDULE_KEY(id) });
      showToast('success', 'Schedule entry deleted');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to delete schedule entry');
    },
  });
}
