import { useContext } from 'react';
import { ChatNoticeScope } from '../contexts/chat-notice-scope';
import { showChatNotice } from '../lib/chat-notice';
import { useToast } from './useToast';

/**
 * `showToast`'s signature, shown where the caller lives: on the chat panel's
 * notice line inside the panel (`ChatNoticeScope`), as a toast elsewhere. For
 * code mounted on both; code that only ever lives in the panel calls
 * `showChatNotice` directly.
 */
export function useSurfaceNotice() {
  const inChatPanel = useContext(ChatNoticeScope);
  const { showToast } = useToast();
  return inChatPanel ? showChatNotice : showToast;
}
