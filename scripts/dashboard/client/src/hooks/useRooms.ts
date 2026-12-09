import { useQuery } from '@tanstack/react-query';
import { useSSEBackedQuery } from './useSSESnapshot';
import { useDomainMutation } from './useDomainMutation';
import { STREAM_TOPICS, roomTopic } from '../lib/stream-topics';
import { fetchRoom, fetchRooms, createRoom, postRoomMessage, deliberateRoom, closeRoom, updateRoom, deleteRoom, fetchRoomTrash, restoreRoom } from '../lib/api/rooms';
import type { Room, RoomSummary } from '../lib/types';

const ROOMS_KEY = ['rooms'] as const;
const ROOM_KEY = ['room'] as const;

/** Every room, newest first. Pushed on `/api/stream?topics=rooms`; the query is the fallback. */
export function useRooms() {
  return useSSEBackedQuery<RoomSummary[]>({
    queryKey: [...ROOMS_KEY],
    queryFn: fetchRooms,
    topic: STREAM_TOPICS.rooms,
  });
}

/** One room with its messages, pushed on `room:<slug>` as the agents reply. Null slug = nothing open. */
export function useRoom(slug: string | null) {
  return useSSEBackedQuery<Room>({
    queryKey: [...ROOM_KEY, slug ?? ''],
    queryFn: () => fetchRoom(slug as string),
    topic: slug ? roomTopic(slug) : null,
    enabled: !!slug,
  });
}

export function useCreateRoom() {
  return useDomainMutation(createRoom, {
    invalidate: [ROOMS_KEY], successMsg: 'Room opened', errorMsg: 'Failed to open the room', errorToast: false,
  });
}

/** A refused post (an unknown @name) is shown by the composer itself, so no toast repeats it. */
export function usePostRoomMessage(slug: string) {
  return useDomainMutation((text: string) => postRoomMessage(slug, text), {
    invalidate: [[...ROOM_KEY, slug]], successMsg: 'Sent', errorMsg: 'Failed to send', errorToast: false,
  });
}

export function useDeliberateRoom(slug: string) {
  return useDomainMutation(() => deliberateRoom(slug), {
    invalidate: [[...ROOM_KEY, slug]], successMsg: 'Deliberating: each seat will answer once', successType: 'info', errorMsg: 'Failed to start',
  });
}

/** Rename, archive or unarchive a room. */
export function useUpdateRoom(slug: string) {
  return useDomainMutation((patch: { title?: string; archived?: boolean }) => updateRoom(slug, patch), {
    invalidate: [[...ROOM_KEY, slug], ROOMS_KEY],
    successMsg: (r) => (r.room.archived ? 'Room archived' : 'Room updated'),
    errorMsg: 'Could not change the room',
  });
}

/**
 * Delete a room: the server moves it to its trash folder. `onDeleted` runs on success even when the
 * menu that started it has closed (a per-call callback would not: its component is gone by then).
 */
export function useDeleteRoom(slug: string, onDeleted?: (slug: string) => void) {
  return useDomainMutation(() => deleteRoom(slug), {
    invalidate: [ROOMS_KEY], successMsg: 'Room moved to the trash (ROOMS_DELETED)', errorMsg: 'Could not delete the room',
    onSuccess: () => onDeleted?.(slug),
  });
}

/** The deleted rooms. Under the rooms key, so a delete or a restore refreshes it with the list. */
export function useRoomTrash() {
  return useQuery({ queryKey: [...ROOMS_KEY, 'trash'], queryFn: fetchRoomTrash });
}

/** Restore a deleted room. The refusal (409: a room of that slug exists) is shown by the Rooms list itself, so no toast repeats it. */
export function useRestoreRoom() {
  return useDomainMutation(restoreRoom, {
    invalidate: [ROOMS_KEY], successMsg: (r) => `Restored ${r.room.title}`, errorMsg: 'Could not restore the room', errorToast: false,
  });
}

export function useCloseRoom(slug: string) {
  return useDomainMutation((outcome: string | undefined) => closeRoom(slug, outcome), {
    invalidate: [[...ROOM_KEY, slug], ROOMS_KEY], successMsg: 'Closing the room', successType: 'info', errorMsg: 'Failed to close',
  });
}
