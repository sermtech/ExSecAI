import { createContext } from 'react';
import type { useWorkspaceAgentSocket } from '../../hooks/useWorkspaceAgentSocket';

/** The raw context object lives in its own non-component file so
 *  WorkspaceAgentContext.tsx can export only components/hooks (satisfies
 *  react-refresh/only-export-components). */
export type WorkspaceAgentSocketValue = ReturnType<typeof useWorkspaceAgentSocket> & {
  /** Show (and bind the socket to) another chat of this workspace. */
  openChat: (chatId: string) => void;
};

export const WorkspaceAgentContext = createContext<WorkspaceAgentSocketValue | null>(null);
