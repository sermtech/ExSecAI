import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchGraphStats, fetchFullGraph, fetchGraphEntity, fetchGraphPath, fetchGraphSearch,
  updateGraphEntity, deleteGraphEntity, supersedeGraphEntity, createGraphRelationship, updateGraphRelationship, deleteGraphRelationship,
  fetchGraphAnalysis, fetchGraphInsights, fetchEntityImpact,
} from '../lib/api/graph';

export function useGraphStats() {
  return useQuery({
    queryKey: ['graph', 'stats'],
    queryFn: fetchGraphStats,
    staleTime: 60_000,
  });
}

export function useFullGraph(minMentionCount = 0, includeSuperseded = true) {
  return useQuery({
    queryKey: ['graph', 'full', minMentionCount, includeSuperseded],
    queryFn: () => fetchFullGraph(minMentionCount, includeSuperseded),
    staleTime: 30_000,
  });
}

export function useGraphEntity(id: string | null) {
  return useQuery({
    queryKey: ['graph', 'entity', id],
    queryFn: () => fetchGraphEntity(id!),
    enabled: !!id,
    staleTime: 30_000,
  });
}

export function useGraphPath(from: string | null, to: string | null) {
  return useQuery({
    queryKey: ['graph', 'path', from, to],
    queryFn: () => fetchGraphPath(from!, to!),
    enabled: !!from && !!to,
    staleTime: 30_000,
  });
}

export function useGraphSearch(query: string, mode: 'local' | 'global' | 'hybrid' = 'hybrid') {
  return useQuery({
    queryKey: ['graph', 'search', query, mode],
    queryFn: () => fetchGraphSearch(query, mode),
    enabled: query.length > 1,
    staleTime: 30_000,
  });
}

export function useUpdateGraphEntity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, updates }: { id: string; updates: Parameters<typeof updateGraphEntity>[1] }) =>
      updateGraphEntity(id, updates),
    onSuccess: (_, { id }) => {
      qc.invalidateQueries({ queryKey: ['graph', 'full'] });
      qc.invalidateQueries({ queryKey: ['graph', 'entity', id] });
      qc.invalidateQueries({ queryKey: ['graph', 'stats'] });
    },
  });
}

export function useDeleteGraphEntity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteGraphEntity(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['graph', 'full'] });
      qc.invalidateQueries({ queryKey: ['graph', 'stats'] });
    },
  });
}

export function useSupersedeGraphEntity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, byEntityId }: { id: string; byEntityId?: string }) =>
      supersedeGraphEntity(id, byEntityId),
    onSuccess: (_, { id }) => {
      qc.invalidateQueries({ queryKey: ['graph', 'full'] });
      qc.invalidateQueries({ queryKey: ['graph', 'entity', id] });
      qc.invalidateQueries({ queryKey: ['graph', 'search'] });
    },
  });
}

export function useCreateGraphRelationship() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ source_id, target_id, attrs }: { source_id: string; target_id: string; attrs: Parameters<typeof createGraphRelationship>[2] }) =>
      createGraphRelationship(source_id, target_id, attrs),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['graph', 'full'] });
    },
  });
}

export function useUpdateGraphRelationship() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ edgeKey, updates }: { edgeKey: string; updates: Parameters<typeof updateGraphRelationship>[1] }) =>
      updateGraphRelationship(edgeKey, updates),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['graph', 'full'] });
    },
  });
}

export function useDeleteGraphRelationship() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (edgeKey: string) => deleteGraphRelationship(edgeKey),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['graph', 'full'] });
    },
  });
}

export function useGraphAnalysis(enabled: boolean) {
  return useQuery({
    queryKey: ['graph', 'analysis'],
    queryFn: fetchGraphAnalysis,
    enabled,
    staleTime: 60_000,
  });
}

export function useGraphInsights() {
  return useMutation({
    mutationFn: fetchGraphInsights,
  });
}

export function useEntityImpact(id: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['graph', 'impact', id],
    queryFn: () => fetchEntityImpact(id!),
    enabled: !!id && enabled,
    staleTime: 60_000,
  });
}
