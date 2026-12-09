/**
 * The client half of QUEUED MESSAGES (chat UX plan L, 2026-10-29). Shared by
 * useChatSocket and useWorkspaceAgentSocket, which speak the same contract:
 *
 *   server -> client  { type: 'prompt_queued', chatId, messageId, text, position }
 *                       a prompt sent while the chat was busy is HELD, unpersisted
 *                     { type: 'prompt_dequeued', chatId, messageId }
 *                       it is starting (user_message_received follows)
 *                     { type: 'prompt_dequeued', chatId, messageId, cancelled: true, text }
 *                       it was taken back (cancel_queued), never ran
 *                     { type: 'prompt_dequeued', chatId, messageId, cancelled: false }
 *                       the asker's cancel found nothing held (it already started)
 *                     chat_history.queued / agent_history.queued: [{messageId, text, position}]
 *   client -> server  { type: 'cancel_queued', messageId, chatId? }
 *
 * A queued bubble is drawn AFTER the running turn's activity and reply, never above
 * them (finding P-1), and moves to the end of the transcript when its turn starts.
 */

export interface HeldPrompt {
  messageId: string;
  text: string;
}

export type DequeueOutcome = 'started' | 'cancelled' | 'not_held';

export interface PromptDequeued {
  messageId: string;
  outcome: DequeueOutcome;
  /** The prompt's words when it was taken back; null otherwise. */
  text: string | null;
}

/** Read a `prompt_queued` frame; null when it names no message. */
export function parsePromptQueued(msg: Record<string, unknown>): HeldPrompt | null {
  if (typeof msg.messageId !== 'string' || !msg.messageId) return null;
  return { messageId: msg.messageId, text: typeof msg.text === 'string' ? msg.text : '' };
}

/** Read a `prompt_dequeued` frame; null when it names no message. */
export function parsePromptDequeued(msg: Record<string, unknown>): PromptDequeued | null {
  if (typeof msg.messageId !== 'string' || !msg.messageId) return null;
  if (msg.cancelled === true) {
    return { messageId: msg.messageId, outcome: 'cancelled', text: typeof msg.text === 'string' ? msg.text : '' };
  }
  return { messageId: msg.messageId, outcome: msg.cancelled === false ? 'not_held' : 'started', text: null };
}

/** Read a snapshot's `queued` list, oldest first. Absent = nothing held. */
export function parseQueuedSnapshot(value: unknown): HeldPrompt[] {
  if (!Array.isArray(value)) return [];
  const out: HeldPrompt[] = [];
  for (const item of value as Array<Record<string, unknown> | null>) {
    const held = item && typeof item === 'object' ? parsePromptQueued(item) : null;
    if (held) out.push(held);
  }
  return out;
}

/**
 * Split a transcript for drawing: `settled` keeps its order, `queued` lists the
 * queued messages in QUEUE order (which is the order the server will run them).
 */
export function splitQueued<M extends { id: string }>(messages: M[], queuedIds: readonly string[]): { settled: M[]; queued: M[] } {
  if (queuedIds.length === 0) return { settled: messages, queued: [] };
  const ids = new Set(queuedIds);
  const byId = new Map(messages.filter((m) => ids.has(m.id)).map((m) => [m.id, m]));
  return {
    settled: messages.filter((m) => !ids.has(m.id)),
    queued: queuedIds.map((id) => byId.get(id)).filter((m): m is M => m !== undefined),
  };
}

/**
 * A held message's turn started: it now follows the reply it waited behind, so it
 * moves to the end of the transcript. The same array when it is not there.
 */
export function moveToEnd<M extends { id: string }>(messages: M[], id: string): M[] {
  const i = messages.findIndex((m) => m.id === id);
  if (i < 0) return messages;
  return [...messages.slice(0, i), ...messages.slice(i + 1), messages[i]];
}

/** Add a user bubble for every held prompt the transcript does not show yet (a snapshot, another tab's prompt). */
export function withQueuedBubbles<M extends { id: string }>(
  messages: M[], held: HeldPrompt[], now: number,
): Array<M | { id: string; role: 'user'; content: string; timestamp: number }> {
  const shown = new Set(messages.map((m) => m.id));
  const added = held.filter((h) => !shown.has(h.messageId))
    .map((h) => ({ id: h.messageId, role: 'user' as const, content: h.text, timestamp: now }));
  return added.length > 0 ? [...messages, ...added] : messages;
}

/** The chip's words: "Queued", or "Queued 2 of 3" when more than one prompt waits. */
export function queuedChipText(index: number, count: number): string {
  return count > 1 ? `Queued ${index + 1} of ${count}` : 'Queued';
}
