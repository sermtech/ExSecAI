import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchFileContent, saveFileContent,
  fetchWorkspaceFileContent, saveWorkspaceFileContent,
} from '../lib/api';
import { ApiError } from '../lib/api/base';
import type { FileContent } from '../lib/types';

/**
 * File content read/save hooks. With no `workspaceId` they operate on the
 * global project files (`/api/files/*`, default -- unchanged). With a
 * `workspaceId` they operate on that workspace's directory
 * (`/api/workspaces/:id/files/*`), mirroring useFileTree's split.
 *
 * Both answer the one content contract, checked by `readFileContent`: the
 * server's `fileType`, plus the text of an editable kind (never bytes).
 */

export function useFileContent(filePath: string | null, workspaceId?: string) {
  return useQuery({
    queryKey: ['fileContent', workspaceId ?? 'global', filePath],
    queryFn: (): Promise<FileContent> => (workspaceId
      ? fetchWorkspaceFileContent(workspaceId, filePath!)
      : fetchFileContent(filePath!)),
    enabled: !!filePath,
    staleTime: 60000,
  });
}

/**
 * Saves a file, conditionally when the caller knows what it was based on.
 *
 * `expectedModified` makes the server refuse a write to a file that moved
 * since it was read, instead of overwriting it. That matters here because the
 * editor auto-saves two seconds after you stop typing, so a file an agent
 * touched while you had it open used to be destroyed with no action from you
 * at all. Both scopes are guarded: /ide and the workspace file browser share
 * FileViewerPanel, so leaving the workspace route unconditional would have
 * meant the shared component promising a guarantee only half its callers got.
 */
export function useSaveFile(workspaceId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ path, content, expectedModified }: {
      path: string; content: string; expectedModified?: string;
    }) => (workspaceId
      ? saveWorkspaceFileContent(workspaceId, path, content, expectedModified)
      : saveFileContent(path, content, expectedModified)),
    onSuccess: (_, variables) => {
      qc.invalidateQueries({ queryKey: ['fileContent', workspaceId ?? 'global', variables.path] });
    },
  });
}

/** The file's state on disk when a conditional save was refused. */
export function readSaveConflict(err: unknown): { content: string; modified: string } | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const current = err.body?.current as { content?: string; modified?: string } | undefined;
  if (typeof current?.content !== 'string' || typeof current?.modified !== 'string') return null;
  return { content: current.content, modified: current.modified };
}
