import type { NewRoomInput, Room, RoomMessage, RoomSummary, TrashedRoom } from '../types';
import { fetchJSON, idUrl, BASE, JSON_HEADERS } from './base';

const roomUrl = (slug: string, suffix = '') => idUrl('rooms', slug, suffix);
const post = <T>(url: string, body?: unknown) =>
  fetchJSON<T>(url, { method: 'POST', headers: JSON_HEADERS, body: body ? JSON.stringify(body) : undefined });

export const fetchRooms = () => fetchJSON<RoomSummary[]>(`${BASE}/rooms`);
export const fetchRoom = (slug: string) => fetchJSON<Room>(roomUrl(slug));
export const createRoom = (input: NewRoomInput) => post<RoomSummary>(`${BASE}/rooms`, input);

/** 202: the @mentioned agents' replies are queued and arrive on the room stream. */
export const postRoomMessage = (slug: string, text: string) =>
  post<{ message: RoomMessage; mentions: string[] }>(roomUrl(slug, '/messages'), { text });
export const deliberateRoom = (slug: string) => post<{ started: boolean }>(roomUrl(slug, '/deliberate'));
/** With `outcome` text the room closes at once (200 `{ room }`); without, the owner agent writes it (202 `{ started }`). */
/** Rename (`title`) or archive / unarchive (`archived`; only a closed room archives). 409 while agents are answering. */
export const updateRoom = (slug: string, patch: { title?: string; archived?: boolean }) =>
  fetchJSON<{ room: RoomSummary }>(roomUrl(slug), { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(patch) });
/** Moves the room to ROOMS_DELETED/ on the server (restorable there). 409 while agents are answering. */
export const deleteRoom = (slug: string) => fetchJSON<{ ok: boolean; trashed: string }>(roomUrl(slug), { method: 'DELETE' });
/** The deleted rooms, newest first. */
export const fetchRoomTrash = () => fetchJSON<{ items: TrashedRoom[] }>(`${BASE}/rooms/trash`).then((r) => r.items);
/** Moves a deleted room back (`name` = its trash folder). 409 when a room of that slug exists: the body's `error` says so. */
export const restoreRoom = (name: string) => post<{ room: RoomSummary }>(`${BASE}/rooms/trash/${encodeURIComponent(name)}/restore`);
export const closeRoom = (slug: string, outcome?: string) =>
  post<{ room?: RoomSummary; started?: boolean }>(roomUrl(slug, '/close'), outcome ? { outcome } : undefined);
