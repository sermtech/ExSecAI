import { useState, useCallback } from 'react';
import { loadSelectedDir, saveSelectedDir } from './drop-target';

/**
 * The folder an upload targets when the drop did not name one itself (the
 * toolbar button, empty panel space, and every chat composer drop).
 *
 * Owns one thing a lazy `useState(() => loadSelectedDir(id))` cannot: the
 * selection must follow the SCOPE, and the scope can change without a remount.
 * React Router does not remount /workspaces/:id when only the param changes --
 * the route carries no `key` and the sidebar's recent-workspace links navigate
 * straight from one id to another -- so an initializer that runs once would
 * keep the previous workspace's folder. A drop would then land somewhere the
 * user never selected here, and if a folder of that name happens to exist in
 * the new workspace it would succeed silently, which is the one failure this
 * whole feature must not have.
 *
 * The compare-with-previous-render pattern (rather than an effect) is
 * deliberate: it re-derives DURING the render that first sees the new scope, so
 * no render ever observes the stale value.
 *
 * @param scopeId Workspace id, or undefined for the project-global browser.
 */
export function useSelectedDir(scopeId?: string) {
  const [selectedDir, setSelectedDir] = useState(() => loadSelectedDir(scopeId));
  const [prevScopeId, setPrevScopeId] = useState(scopeId);

  if (scopeId !== prevScopeId) {
    setPrevScopeId(scopeId);
    setSelectedDir(loadSelectedDir(scopeId));
  }

  const selectDir = useCallback((dir: string) => {
    saveSelectedDir(dir, scopeId);
    setSelectedDir(dir);
  }, [scopeId]);

  // Only the PERSISTING setter is exposed: a caller that set the value without
  // writing it through would lose the selection on the next reload.
  return { selectedDir, selectDir };
}
