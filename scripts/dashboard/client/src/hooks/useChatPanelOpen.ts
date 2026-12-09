import { useSyncExternalStore } from 'react';
import { getChatPanelOpen, subscribeChatPanelOpen } from '../lib/chat-open';

/** Whether the global chat panel is open (published by ChatPanel). */
export function useChatPanelOpen(): boolean {
  return useSyncExternalStore(subscribeChatPanelOpen, getChatPanelOpen, () => false);
}
