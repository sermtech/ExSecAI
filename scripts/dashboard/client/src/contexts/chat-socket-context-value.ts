import { createContext } from 'react';
import type { useChatSocket } from '../hooks/useChatSocket';

/** The raw context object lives in its own non-component file so
 *  ChatSocketContext.tsx can export only components
 *  (satisfies react-refresh/only-export-components). Mirrors
 *  components/workspace/workspace-agent-context-value.ts. */
export type ChatSocketValue = ReturnType<typeof useChatSocket>;

export const ChatSocketContext = createContext<ChatSocketValue | null>(null);
