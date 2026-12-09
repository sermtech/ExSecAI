// Rooms: shared conversations of real agents (server: core/room-store.js, routes/orchestration/rooms.js).

export type RoomMode = 'normal' | 'deliberate';
export type RoomStatus = 'open' | 'closed';

/** One row of `GET /api/rooms` and the `rooms` stream topic. `owner` is an agent slug, or `owner` for the human. */
export interface RoomSummary {
  slug: string;
  title: string;
  owner: string;
  participants: string[];
  mode: RoomMode;
  status: RoomStatus;
  /** YYYY-MM-DD */
  opened: string;
  /** Present (true) only on an archived room; absent = not archived. */
  archived?: boolean;
}

/** One row of `GET /api/rooms/trash`: `name` is the trash folder (`<slug>__<stamp>`), what Restore takes. */
export interface TrashedRoom {
  name: string;
  slug: string;
  /** Null when the trashed room's room.md cannot be read. */
  title: string | null;
}

/** `from` is `owner` (the human), an agent slug, or `system` (a note the server wrote). */
export interface RoomMessage {
  at: string;
  from: string;
  text: string;
}

/** Display name and colour of a seated agent, from its agent.md. */
export interface RoomAgentInfo {
  name: string;
  color: string | null;
  /** True when the pack is gone: the slug is shown as its name. */
  missing?: boolean;
}

/** `GET /api/rooms/:slug` and the `room:<slug>` stream topic. */
export interface Room extends RoomSummary {
  messages: RoomMessage[];
  /** outcome.md text once the room is closed, else null. */
  outcome: string | null;
  agents: Record<string, RoomAgentInfo>;
}

export interface NewRoomInput {
  title: string;
  owner: string;
  participants: string[];
  mode: RoomMode;
}
