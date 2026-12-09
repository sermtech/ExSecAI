import { BASE, fetchJSON, JSON_HEADERS, idUrl } from './base';
import type { Favorite, FavoriteCreate, FavoritePatch } from '../types/favorite';

export const listFavorites = () => fetchJSON<Favorite[]>(`${BASE}/favorites`);

export const createFavorite = (fav: FavoriteCreate) =>
  fetchJSON<Favorite>(`${BASE}/favorites`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(fav),
  });

export const updateFavorite = (id: string, patch: FavoritePatch) =>
  fetchJSON<Favorite>(idUrl('favorites', id), {
    method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(patch),
  });

export const deleteFavorite = (id: string) =>
  fetchJSON<{ removed: boolean }>(idUrl('favorites', id), { method: 'DELETE' });

export const reorderFavorites = (ids: string[]) =>
  fetchJSON<Favorite[]>(`${BASE}/favorites/order`, {
    method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ ids }),
  });
