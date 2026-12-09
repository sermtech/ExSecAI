import { createContext, useContext } from 'react';

/**
 * The folder selected in the workspace file rail ('' = workspace root), lifted
 * to WorkspaceMissionPage so surfaces OUTSIDE the rail can read it -- an OS file
 * dropped on a composer is saved into this folder.
 *
 * The rail is rendered inside WorkspaceExplorer, which wraps the Agent and
 * Terminal surfaces, while the Lessons dock reads the value too; a prop chain
 * would thread through every surface in between, so the context is the seam. Consumers
 * of the VALUE (composers) and the SETTER (the rail) sit on opposite sides of
 * that tree.
 */
export interface WorkspaceFolderValue {
  selectedDir: string;
  setSelectedDir: (dir: string) => void;
}

export const WorkspaceFolderContext = createContext<WorkspaceFolderValue | null>(null);

/** Fail fast: rendering a consumer outside the provider is a wiring bug. */
export function useWorkspaceFolder(): WorkspaceFolderValue {
  const ctx = useContext(WorkspaceFolderContext);
  if (!ctx) {
    throw new Error('useWorkspaceFolder must be used within WorkspaceFolderContext.Provider');
  }
  return ctx;
}
