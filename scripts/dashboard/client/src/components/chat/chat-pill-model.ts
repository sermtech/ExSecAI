import type { ChatActivityMap } from '../../hooks/useChatActivity';
import { isFullBleedRoute } from '../../lib/full-bleed-routes';

/**
 * What the desktop chat pill and the phone Chat tab say about the chats
 * (calm redesign D10, mock `docs/design/mockups/2026-10-27-calm-revisions/chat.html`).
 * Read ONLY from the `chat-activity` topic (`hooks/useChatActivity`), the same
 * state the navigator's dots show -- no new server state. The mock's fourth
 * state, "Needs your reply", has no data behind it (there is no "needs you"
 * chat state, components/chat/AGENTS.md), so it is not drawn.
 */
export type ChatPillState =
  | { kind: 'idle' }
  | { kind: 'working'; count: number; startedAt: number | null }
  | { kind: 'unread'; count: number };

/**
 * One rule for both surfaces. Unread outranks working: a reply waiting for the
 * owner is something to act on, a running agent needs nothing from him.
 * Working is timed from the LONGEST-running chat. `queued` and `error` are
 * left to the navigator's dots: the mock gives the pill no word for either.
 */
export function chatPillState(activity: ChatActivityMap): ChatPillState {
  let unread = 0;
  let running = 0;
  let startedAt: number | null = null;
  for (const row of Object.values(activity)) {
    if (row.state === 'unread') unread += 1;
    else if (row.state === 'running') {
      running += 1;
      if (row.startedAt !== null && (startedAt === null || row.startedAt < startedAt)) startedAt = row.startedAt;
    }
  }
  if (unread > 0) return { kind: 'unread', count: unread };
  if (running > 0) return { kind: 'working', count: running, startedAt };
  return { kind: 'idle' };
}

/** "1 new reply" / "2 new replies". */
export function newRepliesWord(count: number): string {
  return count === 1 ? '1 new reply' : `${count} new replies`;
}

/** The pill's accessible name: the same words as its glyph and label, plus the shortcut. */
export function chatPillName(state: ChatPillState, elapsed: string): string {
  if (state.kind === 'unread') return `Open chat. ${newRepliesWord(state.count)} (Ctrl+J)`;
  if (state.kind === 'working') {
    const who = state.count === 1 ? 'A chat is working' : `${state.count} chats are working`;
    return `Open chat. ${who}${elapsed ? `, ${elapsed}` : ''} (Ctrl+J)`;
  }
  return 'Open chat (Ctrl+J)';
}

/** The phone Chat tab's label: "Chat 2" while replies wait (with a dot), else "Chat". */
export function chatTabLabel(state: ChatPillState): string {
  return state.kind === 'unread' ? `Chat ${state.count}` : 'Chat';
}

/**
 * Routes where the pill would sit on the page's own bottom-right controls:
 * a workspace page (its composer's Send -- the old floating button was
 * suppressed there for the same reason) and the full-bleed routes, which draw
 * their own chrome to the window edge and have no scroll lane to give it
 * (Layout `fullBleed`). The header's chat button still opens the panel there.
 */
export function chatPillHiddenOn(pathname: string): boolean {
  return /^\/workspaces\/[^/]+/.test(pathname) || isFullBleedRoute(pathname);
}
