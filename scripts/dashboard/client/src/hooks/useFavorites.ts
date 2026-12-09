import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  listFavorites,
  createFavorite,
  deleteFavorite,
  reorderFavorites,
  updateFavorite,
} from '../lib/api/favorites';
import type { Favorite, FavoriteCreate, FavoritePatch, FavoriteType } from '../lib/types/favorite';
import { useToast } from './useToast';

export function useFavorites() {
  return useQuery({ queryKey: ['favorites'], queryFn: listFavorites });
}

export function useFavoriteCommands() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const invalidate = () => qc.invalidateQueries({ queryKey: ['favorites'] });
  const errToast = (action: string) => (err: unknown) =>
    showToast('error', `${action} failed: ${(err as Error).message || 'Unknown error'}`);

  const add = useMutation({
    mutationFn: (data: FavoriteCreate) => createFavorite(data),
    onSettled: invalidate,
    onError: errToast('Add favorite'),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteFavorite(id),
    onSettled: invalidate,
    onError: errToast('Remove favorite'),
  });

  const reorder = useMutation({
    mutationFn: (ids: string[]) => reorderFavorites(ids),
    // Optimistic: each arrow click computes its move from the cached list, so
    // the cache must already hold the previous move or quick clicks undo each other.
    // Cancel in-flight refetches first: the previous click's invalidate may still be
    // loading the OLD order and would land on top of this optimistic write.
    onMutate: async (ids: string[]) => {
      await qc.cancelQueries({ queryKey: ['favorites'] });
      const prev = qc.getQueryData<Favorite[]>(['favorites']);
      if (prev) {
        const byId = new Map(prev.map((f) => [f.id, f]));
        qc.setQueryData<Favorite[]>(['favorites'], ids.flatMap((id) => byId.get(id) ?? []));
      }
    },
    onSettled: invalidate,
    onError: errToast('Reorder favorites'),
  });

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: FavoritePatch }) => updateFavorite(id, patch),
    onSettled: invalidate,
    onError: errToast('Update favorite'),
  });

  return { add, remove, reorder, update };
}

/** Derive whether a (type, ref) pair is already favorited from the cached list. */
export function useIsFavorited(type: FavoriteType, ref: string): Favorite | undefined {
  const { data } = useFavorites();
  return (data || []).find((f) => f.type === type && f.ref === ref);
}

/**
 * Convenience toggle: add when absent, remove the matching favorite when present.
 * Reads the live list via useIsFavorited so callers pass only the identity.
 */
export function useToggleFavorite() {
  const { add, remove } = useFavoriteCommands();
  return (create: FavoriteCreate, existing: Favorite | undefined) => {
    if (existing) remove.mutate(existing.id);
    else add.mutate(create);
  };
}
