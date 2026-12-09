import type { NoticeAction, NoticeType } from '../hooks/useNoticeQueue';

/**
 * A NOTICE ABOUT A CHAT IS SHOWN IN THE CHAT (2026-11-09). The toast region
 * sits under the app header, and on a phone the full-width chat sheet draws its
 * own header -- the chat switcher and the menu -- in exactly that place, so a
 * toast about a chat covered the controls needed next (the voice send's "Sent
 * to X - Undo" did it on every send). Chat notices ride this event to
 * ChatPanel, which draws them on a line under the chat (`chat/ChatNotices`).
 * An event, as `lib/chat-open` is, because the senders include Layout, which
 * renders ChatPanel and so cannot read a context ChatPanel provides; ChatPanel
 * is never unmounted, so the listener is always there.
 */
export const CHAT_NOTICE_EVENT = 'exsecai:chat-notice';

export interface ChatNoticeDetail {
  type: NoticeType;
  message: string;
  duration?: number;
  action?: NoticeAction;
}

/** Same arguments as `showToast`; shown on the chat panel's notice line. */
export function showChatNotice(type: NoticeType, message: string, duration?: number, action?: NoticeAction): void {
  const detail: ChatNoticeDetail = { type, message, duration, action };
  window.dispatchEvent(new CustomEvent(CHAT_NOTICE_EVENT, { detail }));
}
