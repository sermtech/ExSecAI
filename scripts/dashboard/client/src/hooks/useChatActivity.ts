import { useSSESnapshot } from './useSSESnapshot';
import { STREAM_TOPICS } from '../lib/stream-topics';
import type { ChatState } from '../components/chat/nav/types';

/**
 * One chat's live state, as the server's `chat-activity` topic sends it
 * (server: lib/chat-activity.js). Keyed `<workspaceId>/<chatId>`; the General
 * project reports with workspaceId 'general'.
 */
export interface ChatActivityRow {
  workspaceId: string;
  chatId: string;
  state: Exclude<ChatState, 'idle'>;
  /** Epoch ms the running turn began; null when not running. */
  startedAt: number | null;
  /** Latest tool + short argument, e.g. "Bash npx tsx --test ...". */
  lastAction: string | null;
  harness: string | null;
  title: string | null;
  errorText: string | null;
}

export type ChatActivityMap = Record<string, ChatActivityRow>;

/**
 * Which chats are running / queued / errored / unread, off the app's ONE
 * multiplexed SSE connection (never a new EventSource -- six per origin is the
 * whole budget). Same reading rule as `useWorkspaceActivity`: in-memory server
 * state with no REST twin, so until the first snapshot the map is empty, and an
 * ABSENT chat is idle (the server omits idle chats; nothing sends a stop event).
 */
export function useChatActivity(): { activity: ChatActivityMap; connected: boolean } {
  const { data, connected } = useSSESnapshot<{ chats?: ChatActivityMap }>(STREAM_TOPICS.chatActivity);
  return { activity: data?.chats ?? EMPTY, connected };
}

const EMPTY: ChatActivityMap = {};
