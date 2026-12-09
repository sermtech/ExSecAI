/**
 * The client half of "Stop really stops". Shared by useChatSocket and
 * useWorkspaceAgentSocket, which speak the same abort contract:
 *
 *   client -> server  { type: 'abort' } | { type: 'abort', force: true }
 *   server -> client  { type: 'turn_stopped', chatId, restored, cancelled }
 *                     (once per abort, even when the agent was idle)
 *
 * `restored` are prompts that were queued and never reached the agent, so the
 * server never persisted them: the client takes their bubbles off the screen
 * and returns their words to the composer. `cancelled` counts queued messages
 * that WERE already in the transcript and were dropped before the agent read them.
 */

/** How long a stop may go unanswered before the UI stops waiting for the server. */
export const STOP_CONFIRM_TIMEOUT_MS = 10_000;

export const STOP_UNCONFIRMED_TEXT =
  'Stop was sent but the server did not confirm; the agent may still be running.';

export interface RestoredPrompt {
  messageId: string | null;
  text: string;
}

export interface TurnStopped {
  chatId: string | null;
  restored: RestoredPrompt[];
  cancelled: number;
}

/** Read a `turn_stopped` frame; malformed parts degrade to "nothing restored". */
export function parseTurnStopped(msg: Record<string, unknown>): TurnStopped {
  const restored: RestoredPrompt[] = [];
  if (Array.isArray(msg.restored)) {
    for (const item of msg.restored as Array<Record<string, unknown> | null>) {
      if (!item || typeof item.text !== 'string' || !item.text) continue;
      restored.push({ messageId: typeof item.messageId === 'string' ? item.messageId : null, text: item.text });
    }
  }
  return {
    chatId: typeof msg.chatId === 'string' ? msg.chatId : null,
    restored,
    cancelled: typeof msg.cancelled === 'number' && msg.cancelled > 0 ? Math.floor(msg.cancelled) : 0,
  };
}

/** The words to put back in the composer, or null when nothing was restored. */
export function restoredDraftText(restored: RestoredPrompt[]): string | null {
  return restored.length > 0 ? restored.map((r) => r.text).join('\n\n') : null;
}

export function cancelledNoticeText(count: number): string {
  return count === 1
    ? '1 queued message was cancelled before the agent read it.'
    : `${count} queued messages were cancelled before the agent read them.`;
}

/** Add restored words to a composer without touching what is already typed. */
export function appendRestoredDraft(current: string, restored: string): string {
  return current ? `${current}\n${restored}` : restored;
}
