import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchModels, refreshModels } from '../lib/api';
import type { ModelInfo } from '../lib/types';

const MODELS_KEY = ['models'] as const;

export interface UseModelsResult {
  models: ModelInfo[];
  isLoading: boolean;
  /** Rebuild the SERVER's registry, then refetch. See `refreshModels` in lib/api. */
  refresh: () => void;
  isRefreshing: boolean;
  /** Counts from the last successful refresh -- what the rebuild actually found. */
  lastRefresh: { all: number; available: number } | null;
  refreshError: Error | null;
}

export function useModels(): UseModelsResult {
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: [...MODELS_KEY],
    queryFn: fetchModels,
    staleTime: 5 * 60 * 1000,
    select: (d) => d.models,
  });

  // Refetching alone cannot fix a stale list: the server builds its registry
  // once at boot, so the same GET returns the same models however often it is
  // asked. The rebuild has to happen server-side first, then the refetch.
  const mutation = useMutation({
    mutationFn: refreshModels,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...MODELS_KEY] });
    },
  });

  return {
    models: data ?? [],
    isLoading,
    refresh: () => mutation.mutate(),
    isRefreshing: mutation.isPending,
    lastRefresh: mutation.data ?? null,
    refreshError: (mutation.error as Error) ?? null,
  };
}
