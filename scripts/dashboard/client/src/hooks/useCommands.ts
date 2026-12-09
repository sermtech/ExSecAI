import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSSEBackedQuery } from './useSSESnapshot';
import { STREAM_TOPICS } from '../lib/stream-topics';
import {
  fetchCommands,
  startCommand,
  stopCommand,
  restartCommand,
  createCommand,
  updateCommand,
  deleteCommand,
} from '../lib/api';
import type { CommandStatus, CommandInput } from '../lib/types';

/** Live-status command list: SSE snapshot stream backing a React Query cache. */
export function useCommands() {
  return useSSEBackedQuery<CommandStatus[]>({
    queryKey: ['commands'],
    queryFn: fetchCommands,
    topic: STREAM_TOPICS.commands,
    refetchIntervalMs: 15000,
  });
}

// Every mutation touches the same command list, so each invalidates the shared
// ['commands'] query on success. This factory captures that one shape.
function useCommandMutation<TVars>(mutationFn: (vars: TVars) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['commands'] }),
  });
}

export function useStartCommand() {
  return useCommandMutation((id: string) => startCommand(id));
}

export function useStopCommand() {
  return useCommandMutation((id: string) => stopCommand(id));
}

export function useRestartCommand() {
  return useCommandMutation((id: string) => restartCommand(id));
}

export function useCreateCommand() {
  return useCommandMutation((def: CommandInput) => createCommand(def));
}

export function useUpdateCommand() {
  return useCommandMutation(({ id, def }: { id: string; def: CommandInput }) => updateCommand(id, def));
}

export function useDeleteCommand() {
  return useCommandMutation((id: string) => deleteCommand(id));
}
