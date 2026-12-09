import { useQuery } from '@tanstack/react-query';
import { fetchWorkspaceFileTree } from '../lib/api';

/**
 * A flat, capped list of workspace files used to power `@file:` mentions in the
 * Agent composer (fed into useSlashMentions). Breadth-first crawl of the tree,
 * bounded by MAX_DEPTH + MAX_PATHS so it stays cheap. Fetched lazily (only when
 * `enabled`, e.g. once the user types an `@`) and cached by React Query.
 */

export interface WorkspaceFileEntry {
  /** Relative path, forward slashes (from FileTreeNode.path). */
  path: string;
  /** Basename for display. */
  name: string;
}

const EXCLUDED_DIRS = new Set(['.exsecai', '.worktrees', 'node_modules', '.git']);
const MAX_DEPTH = 2; // root fetch + one level of child-dir fetches = 2 file levels
const MAX_PATHS = 500;

async function buildFileList(workspaceId: string): Promise<WorkspaceFileEntry[]> {
  const out: WorkspaceFileEntry[] = [];
  let frontier: { dir: string; depth: number }[] = [{ dir: '', depth: 0 }];
  while (frontier.length > 0 && out.length < MAX_PATHS) {
    const next: { dir: string; depth: number }[] = [];
    for (const { dir, depth } of frontier) {
      if (out.length >= MAX_PATHS) break;
      const tree = await fetchWorkspaceFileTree(workspaceId, dir, false);
      for (const node of tree.children || []) {
        if (out.length >= MAX_PATHS) break;
        if (node.type === 'directory') {
          if (EXCLUDED_DIRS.has(node.name)) continue;
          if (depth + 1 < MAX_DEPTH) next.push({ dir: node.path, depth: depth + 1 });
        } else {
          out.push({ path: node.path, name: node.name });
        }
      }
    }
    frontier = next;
  }
  return out;
}

export function useWorkspaceFileList(workspaceId: string | null | undefined, enabled: boolean): WorkspaceFileEntry[] {
  const { data = [] } = useQuery({
    queryKey: ['workspace-file-list', workspaceId],
    queryFn: () => buildFileList(workspaceId!),
    enabled: !!workspaceId && enabled,
    staleTime: 30000,
  });
  return data;
}
