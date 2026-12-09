import type { ThreadStatus } from '../../lib/types/thread';
import { ApiError } from '../../lib/api/base';
import { EMPTY_CHAT_TITLE } from '../chat/nav/nav-model';

/** A spaced middle dot between facts. Built at runtime so the source stays ASCII. */
export const DOT = ` ${String.fromCharCode(183)} `;

/*
 * Titles the stores give a chat before anyone names it. Every workspace chat is
 * "Agent chat" and a fork is "Branch from ...", so a sidebar of titles would read
 * "Agent chat" three times; the first message is what tells them apart.
 */
const GENERIC_TITLE = /^(agent chat|new chat|untitled|branch from\b)/i;
/** The generic titles that mean "never named": shown as the one empty-chat name. */
const UNNAMED_TITLE = /^(agent chat|new chat|untitled)/i;

/** What a chat row in the sidebar says: its title, or its first message when the title is generic. */
export function sidebarChatLabel(chat: { title: string | null; preview: string | null }): string {
  const title = chat.title?.trim() ?? '';
  const preview = chat.preview?.replace(/\s+/g, ' ').trim() ?? '';
  if (title && !GENERIC_TITLE.test(title)) return title;
  if (preview) return preview;
  return title && !UNNAMED_TITLE.test(title) ? title : EMPTY_CHAT_TITLE;
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "09:05" today, "Sun" within the last six days, else "Oct 1". Empty when unknown. */
export function shortWhen(iso: string | undefined | null, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (days >= 0 && days < 6) return WEEKDAY[d.getDay()];
  return `${MONTH[d.getMonth()]} ${d.getDate()}`;
}

/** A thread the owner has to act on: a plan to approve or a result to review. */
export function threadNeedsYou(thread: { status: ThreadStatus | string }): boolean {
  return thread.status === 'needs_review' || thread.status === 'awaiting_approval';
}

/** Most recently opened first (ISO timestamps compare as strings); for the sidebar's workspace tree. */
export function byRecentlyOpened(a: { lastOpenedAt?: string }, b: { lastOpenedAt?: string }): number {
  return (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? '');
}

/** A 404 from a per-workspace route: the workspace no longer exists, so polling it again is pointless. */
export function isGoneError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}
