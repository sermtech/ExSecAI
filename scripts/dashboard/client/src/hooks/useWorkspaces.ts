import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchWorkspaces,
  fetchWorkspace,
  createWorkspace,
  updateWorkspace,
  setWorkspaceOwner,
  deleteWorkspace,
  fetchWorkspaceContext,
  updateWorkspaceContext,
} from '../lib/api';
import type { CreateWorkspaceInput, Workspace } from '../lib/types';

const WS_LIST_KEY = ['workspaces'] as const;
const WS_KEY = (id: string) => ['workspace', id] as const;
const WS_CONTEXT_KEY = (id: string) => ['workspaceContext', id] as const;

export function useWorkspaces() {
  return useQuery({
    queryKey: WS_LIST_KEY,
    queryFn: fetchWorkspaces,
    staleTime: 5000,
  });
}

export function useWorkspace(id: string | undefined) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: WS_KEY(id!),
    queryFn: () => fetchWorkspace(id!),
    enabled: !!id,
    staleTime: 10000,
    // Arriving from the list, the header can name the workspace at once while
    // its own request is in flight (CODE-19). Placeholder only: never cached.
    placeholderData: () => qc.getQueryData<Workspace[]>(WS_LIST_KEY)?.find((w) => w.id === id),
  });
}

export function useCreateWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateWorkspaceInput) => createWorkspace(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: WS_LIST_KEY });
    },
  });
}

export function useUpdateWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      updateWorkspace(id, data),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: WS_LIST_KEY });
      qc.invalidateQueries({ queryKey: WS_KEY(vars.id) });
    },
  });
}

/** Set or clear a workspace's owner agent; the caller shows a failure inline. */
export function useSetWorkspaceOwner(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (owner: string | null) => setWorkspaceOwner(id, owner),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: WS_LIST_KEY });
      qc.invalidateQueries({ queryKey: WS_KEY(id) });
    },
  });
}

export function useDeleteWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteWorkspace(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: WS_LIST_KEY });
    },
  });
}

export function useWorkspaceContext(id: string | undefined) {
  return useQuery({
    queryKey: WS_CONTEXT_KEY(id!),
    queryFn: () => fetchWorkspaceContext(id!),
    enabled: !!id,
    staleTime: 10000,
  });
}

export function useUpdateWorkspaceContext() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, content }: { id: string; content: string }) =>
      updateWorkspaceContext(id, content),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: WS_CONTEXT_KEY(vars.id) });
    },
  });
}
