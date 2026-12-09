import { useContext } from 'react';
import { ChatTriggerContext } from '../contexts/chat-trigger-context-value';
import type { ChatTriggerContextValue } from '../contexts/chat-trigger-context-value';

export function useChatTrigger(): ChatTriggerContextValue {
  const ctx = useContext(ChatTriggerContext);
  if (!ctx) throw new Error('useChatTrigger must be used within ChatTriggerProvider');
  return ctx;
}
