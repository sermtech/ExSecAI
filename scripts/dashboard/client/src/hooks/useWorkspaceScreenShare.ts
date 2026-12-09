import { useContext } from 'react';
import { WorkspaceScreenShareContext } from '../components/workspace/workspace-screen-share-context';
import type { ComposerScreenShare } from './useComposerScreenShare';

/**
 * The workspace's shared live screen share.
 *
 * Returns null OUTSIDE a WorkspaceAgentProvider -- a composer with no workspace
 * (the AgentDock mounted without one) then renders no share control at all,
 * rather than one bound to nothing.
 */
export function useWorkspaceScreenShare(): ComposerScreenShare | null {
  return useContext(WorkspaceScreenShareContext);
}
