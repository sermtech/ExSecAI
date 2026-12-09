import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchPrompts,
  createPrompt,
  updatePrompt,
  deletePrompt,
  schedulePrompt,
  unschedulePrompt,
  markPromptUsed,
} from '../lib/api';
import type { Prompt } from '../lib/types';

export function usePrompts(enabled = true) {
  return useQuery({
    queryKey: ['prompts'],
    queryFn: fetchPrompts,
    enabled,
  });
}

export function useCreatePrompt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Omit<Prompt, 'id' | 'variables' | 'createdAt' | 'updatedAt'>) =>
      createPrompt(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['prompts'] });
    },
  });
}

export function useUpdatePrompt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Prompt> }) =>
      updatePrompt(id, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['prompts'] });
    },
  });
}

export function useDeletePrompt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deletePrompt(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['prompts'] });
    },
  });
}

export function useSchedulePrompt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, schedule }: { id: string; schedule: string }) =>
      schedulePrompt(id, schedule),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['prompts'] });
    },
  });
}

export function useTogglePromptSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      updatePrompt(id, { status }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['prompts'] });
    },
  });
}

export function useUnschedulePrompt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => unschedulePrompt(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['prompts'] });
    },
  });
}

export function useMarkPromptUsed() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => markPromptUsed(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['prompts'] });
    },
  });
}
