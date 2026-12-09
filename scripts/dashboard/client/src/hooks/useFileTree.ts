import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchFileTree, createFileOrDir, renameFile, deleteFileOrDir, searchFiles,
  fetchWorkspaceFileTree, createWorkspaceFileOrDir, renameWorkspaceFile, deleteWorkspaceFile,
} from '../lib/api';

/**
 * File-tree + CRUD hooks. With no `workspaceId` they operate on the global
 * project files (`/api/files/*`, default -- unchanged). With a `workspaceId`
 * they operate on that workspace's directory (`/api/workspaces/:id/files/*`),
 * so the same FileTreePanel can browse either scope.
 */

export function useFileTree(dirPath: string, showHidden = false, workspaceId?: string) {
  return useQuery({
    queryKey: ['fileTree', workspaceId ?? 'global', dirPath, showHidden],
    queryFn: () => (workspaceId
      ? fetchWorkspaceFileTree(workspaceId, dirPath, showHidden)
      : fetchFileTree(dirPath, showHidden)),
    staleTime: 10000,
  });
}

/**
 * Whole-tree name search (global project scope). Disabled for empty queries so
 * an idle search box costs nothing.
 */
export function useFileSearch(query: string, showHidden = false) {
  const q = query.trim();
  return useQuery({
    queryKey: ['fileSearch', q, showHidden],
    queryFn: () => searchFiles(q, showHidden),
    enabled: q.length > 0,
    staleTime: 5000,
  });
}

export function useCreateFile(workspaceId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ path, type, content }: { path: string; type: 'file' | 'directory'; content?: string }) =>
      (workspaceId ? createWorkspaceFileOrDir(workspaceId, path, type, content) : createFileOrDir(path, type, content)),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['fileTree'] }); },
  });
}

export function useRenameFile(workspaceId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ oldPath, newPath }: { oldPath: string; newPath: string }) =>
      (workspaceId ? renameWorkspaceFile(workspaceId, oldPath, newPath) : renameFile(oldPath, newPath)),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['fileTree'] }); },
  });
}

export function useDeleteFile(workspaceId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ path }: { path: string }) =>
      (workspaceId ? deleteWorkspaceFile(workspaceId, path) : deleteFileOrDir(path)),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['fileTree'] }); },
  });
}
