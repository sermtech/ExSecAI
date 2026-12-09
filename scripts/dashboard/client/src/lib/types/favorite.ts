/**
 * A pinned quick-launch shortcut. `page` is an in-app route (`/schedule`,
 * `/workspaces/<id>`), `url` an external http(s) address. `group` is optional;
 * an ungrouped favorite shows only under the All tab.
 */
export type FavoriteType = 'prompt' | 'task' | 'file' | 'page' | 'url';

export interface Favorite {
  id: string;
  type: FavoriteType;
  ref: string;
  label: string;
  order: number;
  addedAt: number;
  group?: string;
}

export interface FavoriteCreate {
  type: FavoriteType;
  ref: string;
  label: string;
  group?: string;
}

/** `group: null` (or '') removes the favorite from its group. */
export interface FavoritePatch {
  label?: string;
  group?: string | null;
}
