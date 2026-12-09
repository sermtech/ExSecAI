import { useContext } from 'react';
import { WorkspaceAgentContext, type WorkspaceAgentSocketValue } from '../components/workspace/workspace-agent-context-value';

/** Fail fast: any consumer rendered outside WorkspaceAgentProvider is a wiring
 *  bug, not a recoverable state -- surface it immediately instead of silently
 *  falling back to a second, un-shared socket. */
export function useWorkspaceAgent(): WorkspaceAgentSocketValue {
  const ctx = useContext(WorkspaceAgentContext);
  if (!ctx) {
    throw new Error('useWorkspaceAgent must be used within WorkspaceAgentProvider');
  }
  return ctx;
}
