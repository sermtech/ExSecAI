import { useCallback, useState, type ReactNode } from 'react';
import { useAgents } from '../../hooks/useAgents';
import { useCreateRoom, useRestoreRoom, useRoomTrash, useRooms } from '../../hooks/useRooms';
import { refusalText } from './refusal-text';
import type { RoomSummary, TrashedRoom } from '../../lib/types';
import NewRoomDialog from './NewRoomDialog';
import RoomPane from './RoomPane';

/** The props the chat navigator takes for its ROOMS group. */
export interface RoomsNavProps {
  rooms: RoomSummary[];
  selectedRoomSlug: string | null;
  onSelectRoom: (slug: string) => void;
  onNewRoom: () => void;
  /** Deleted rooms, and Restore for one (by trash name); `restoreRoomError` is the server's refusal text. */
  trashedRooms: TrashedRoom[];
  onRestoreRoom: (name: string) => void;
  restoringRoom: boolean;
  restoreRoomError?: string;
}

/**
 * Everything the chat panel needs for rooms, in one hook: the navigator's ROOMS props, and an
 * `overlay` to render over the centre column (the open room, or the New room dialog).
 * `onPicked` runs when a room is chosen (a phone sheet closes itself).
 */
export function useRoomsHost({ onPicked }: { onPicked?: () => void } = {}): { navProps: RoomsNavProps; overlay: ReactNode; onRoomGone: (slug: string) => void } {
  const { data: rooms } = useRooms();
  const [openSlug, setOpenSlug] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const agents = useAgents(creating);
  const create = useCreateRoom();
  const { data: trash } = useRoomTrash();
  const restore = useRestoreRoom();

  const select = useCallback((slug: string) => { setOpenSlug(slug); onPicked?.(); }, [onPicked]);
  const options = (agents.data ?? [])
    .filter((a) => !a.external)
    .map((a) => ({ slug: a.name, label: a.name, role: a.role }));

  const overlay = (
    <>
      {openSlug && (
        <div className="absolute inset-0 z-sticky bg-bg" data-testid="room-overlay">
          <RoomPane slug={openSlug} onBack={() => setOpenSlug(null)} />
        </div>
      )}
      {creating && (
        <NewRoomDialog
          agents={options}
          busy={create.isPending}
          error={refusalText(create.error)}
          onClose={() => setCreating(false)}
          onCreate={(input) => create.mutate(input, {
            onSuccess: (room) => { setCreating(false); select(room.slug); },
          })}
        />
      )}
    </>
  );

  return {
    // A deleted room's pane closes if it is the one open (its stream would only report "not found").
    onRoomGone: (slug: string) => setOpenSlug((cur) => (cur === slug ? null : cur)),
    navProps: { rooms: rooms ?? [], selectedRoomSlug: openSlug, onSelectRoom: select, onNewRoom: () => { create.reset(); setCreating(true); },
      trashedRooms: trash ?? [], onRestoreRoom: (name) => restore.mutate(name), restoringRoom: restore.isPending, restoreRoomError: refusalText(restore.error),
    },
    overlay,
  };
}
