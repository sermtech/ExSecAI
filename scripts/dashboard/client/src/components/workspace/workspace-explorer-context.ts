import { createContext, useContext } from 'react';

/**
 * What a workspace surface may ask of the page's ONE file explorer -- the left
 * file rail, the right Changes panel, the editor modal and the Ctrl+P palette,
 * all mounted by WorkspaceExplorer around the Agent and Terminal surfaces.
 *
 * Surfaces get controls, never the pieces: AgentLane's header and dock call
 * these, and nothing below the provider mounts a rail or a panel of its own.
 * Split from WorkspaceExplorer.tsx because that file may export only components
 * (react-refresh/only-export-components).
 */
export interface WorkspaceExplorerValue {
  filesOpen: boolean;
  toggleFiles: () => void;
  changesOpen: boolean;
  toggleChanges: () => void;
  /** Files in the live diff from the workspace-agent socket. */
  changedCount: number;
  openPalette: () => void;
}

export const WorkspaceExplorerContext = createContext<WorkspaceExplorerValue | null>(null);

/** Fail fast: a surface rendered outside WorkspaceExplorer is a wiring bug. */
export function useWorkspaceExplorer(): WorkspaceExplorerValue {
  const ctx = useContext(WorkspaceExplorerContext);
  if (!ctx) {
    throw new Error('useWorkspaceExplorer must be used within WorkspaceExplorer');
  }
  return ctx;
}
