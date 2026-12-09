import { useContext } from 'react';
import { ChatViewContext, type ChatViewValue } from '../contexts/chat-view-context-value';

/**
 * The chat window's view state, from the provider in Layout.
 *
 * Fail fast: a consumer outside `ChatViewProvider` is a wiring mistake, and a
 * silent local default would mean two view states that can disagree about
 * which conversation is on screen -- the same posture as useSharedChatSocket.
 */
export function useChatView(): ChatViewValue {
  const value = useContext(ChatViewContext);
  if (!value) {
    throw new Error('useChatView must be used within ChatViewProvider');
  }
  return value;
}
