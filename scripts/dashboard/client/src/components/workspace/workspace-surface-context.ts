import { createContext, useContext } from 'react';

/**
 * What anything on a workspace page may ask of the page's SURFACE switch.
 * Today one request: show a terminal -- switch to the Terminal surface and
 * bring that terminal to the front. The file tree's "Open terminal here" and the
 * history pane's terminal rows both call it, so neither reaches into the page's
 * state (docs/plans/2026-10-14-workspace-explorer-and-terminal-rows-spec.md).
 *
 * The request is held by the page until the user moves to another terminal, then
 * cleared, because ProjectTerminals applies a focus request only when the id
 * CHANGES -- without the clear, asking for the same terminal twice would do
 * nothing the second time.
 */
export interface WorkspaceSurfaceValue {
  showTerminal: (terminalId: string) => void;
}

export const WorkspaceSurfaceContext = createContext<WorkspaceSurfaceValue | null>(null);

/** Fail fast: a caller rendered outside the workspace page is a wiring bug. */
export function useWorkspaceSurface(): WorkspaceSurfaceValue {
  const ctx = useContext(WorkspaceSurfaceContext);
  if (!ctx) {
    throw new Error('useWorkspaceSurface must be used within WorkspaceMissionPage');
  }
  return ctx;
}
