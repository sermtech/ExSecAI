import { useMemo } from 'react';
import { useRalphLoops } from '../../hooks/useRalphLoops';
import { loopInWorkspace } from '../../lib/thread-utils';
import type { RalphLoop } from '../../lib/types';
import type { Workspace } from '../../lib/types/workspace';

/** Returns the count of Ralph loops whose directory is under the workspace directory.
 *  Accepts undefined/null so callers can invoke it unconditionally before workspace
 *  data has loaded (returns 0 in that case). */
export function useWorkspaceRalphCount(workspace: Workspace | undefined | null): number {
  const { data: allLoops } = useRalphLoops();
  return useMemo(() => {
    if (!allLoops || !workspace) return 0;
    return allLoops.filter((loop: RalphLoop) =>
      loopInWorkspace(loop.directory || '', workspace.directory)
    ).length;
  }, [allLoops, workspace]);
}
