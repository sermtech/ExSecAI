import { createContext } from 'react';
import type { ChatDestination, PromptRunTarget } from '../lib/prompt-run-target';

export interface ChatTriggerOpts {
  autoSend?: boolean;
  append?: boolean;
  /**
   * Where an autoSend lands (lib/prompt-run-target.ts#planPromptRun). Absent
   * means the General main chat -- what every caller got before targets existed.
   */
  target?: PromptRunTarget;
  /** The project a prompt is bound to; an autoSend then lands in a chat there (planPromptRun's third argument). */
  workspace?: string;
}

export interface ChatTriggerContextValue {
  triggerChat: (message: string, opts?: ChatTriggerOpts) => void;
  pendingTrigger: ({ message: string } & ChatTriggerOpts) | null;
  clearTrigger: () => void;
  /**
   * The chat panel's ACTIVE tab, published by ChatPanel (always mounted), so a
   * Run button anywhere can say where 'current' and 'new' would land. Null
   * only before the panel has rendered.
   */
  destination: ChatDestination | null;
  setDestination: (destination: ChatDestination) => void;
}

export const ChatTriggerContext = createContext<ChatTriggerContextValue | null>(null);
