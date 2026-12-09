import { useCloseRoom, useDeliberateRoom, usePostRoomMessage, useRoom } from '../../hooks/useRooms';
import { refusalText } from './refusal-text';
import RoomView from './RoomView';

/** One open room, wired to the server: the messages ride the `room:<slug>` stream topic. */
export default function RoomPane({ slug, onBack }: { slug: string; onBack: () => void }) {
  const { data: room, error } = useRoom(slug);
  const post = usePostRoomMessage(slug);
  const deliberate = useDeliberateRoom(slug);
  const close = useCloseRoom(slug);
  if (!room) {
    return (
      <div className="h-full bg-bg p-4 text-body text-fg-muted" role="status">
        {error ? `Could not open the room: ${refusalText(error)}` : 'Opening the room...'}
      </div>
    );
  }
  return (
    <RoomView
      room={room}
      onPost={(text) => post.mutate(text)}
      onDeliberate={() => deliberate.mutate(undefined)}
      onCloseRoom={(outcome) => close.mutate(outcome)}
      onBack={onBack}
      postError={refusalText(post.error)}
      busy={deliberate.isPending || close.isPending}
    />
  );
}
