import { useContext } from 'react';
import { ChatSocketContext, type ChatSocketValue } from '../contexts/chat-socket-context-value';

/**
 * The ONE chat socket, from the provider in Layout.
 *
 * Fail fast: a consumer rendered outside `ChatSocketProvider` is a wiring
 * mistake, and the alternative -- silently calling `useChatSocket()` itself --
 * is exactly the second hidden connection this phase removed.
 */
export function useSharedChatSocket(): ChatSocketValue {
  const socket = useContext(ChatSocketContext);
  if (!socket) {
    throw new Error('useSharedChatSocket must be used within ChatSocketProvider');
  }
  return socket;
}
