import { useState, useCallback, useMemo } from 'react';
import type { ReactNode } from 'react';
import { ChatTriggerContext } from './chat-trigger-context-value';
import type { ChatTriggerContextValue, ChatTriggerOpts } from './chat-trigger-context-value';
import type { ChatDestination } from '../lib/prompt-run-target';

export function ChatTriggerProvider({ children }: { children: ReactNode }) {
  const [pendingTrigger, setPendingTrigger] = useState<ChatTriggerContextValue['pendingTrigger']>(null);
  const [destination, setDestination] = useState<ChatDestination | null>(null);

  const triggerChat = useCallback((message: string, opts?: ChatTriggerOpts) => {
    setPendingTrigger({ message, autoSend: opts?.autoSend, append: opts?.append, target: opts?.target, workspace: opts?.workspace });
  }, []);

  const clearTrigger = useCallback(() => {
    setPendingTrigger(null);
  }, []);

  const value = useMemo(
    () => ({ triggerChat, pendingTrigger, clearTrigger, destination, setDestination }),
    [triggerChat, pendingTrigger, clearTrigger, destination],
  );

  return (
    <ChatTriggerContext.Provider value={value}>
      {children}
    </ChatTriggerContext.Provider>
  );
}
