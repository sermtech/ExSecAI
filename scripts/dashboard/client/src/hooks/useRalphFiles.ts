import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { FileTreeNode, FileContent } from '../lib/types';

const BASE = '/api';
const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;

async function fetchJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${res.status}: ${body}`);
  }
  return res.json();
}

function ralphFilesUrl(loopId: string, suffix: string) {
  return `${BASE}/ralph-loops/${encodeURIComponent(loopId)}/files${suffix}`;
}

export function useRalphFileTree(loopId: string, dirPath: string, showHidden = false) {
  return useQuery({
    queryKey: ['ralphFileTree', loopId, dirPath, showHidden],
    queryFn: () => {
      const params = new URLSearchParams({ path: dirPath });
      if (showHidden) params.set('showHidden', 'true');
      return fetchJSON<FileTreeNode>(ralphFilesUrl(loopId, `/tree?${params.toString()}`));
    },
    enabled: !!loopId,
    staleTime: 10000,
  });
}

export function useRalphFileContent(loopId: string, filePath: string | null) {
  return useQuery({
    queryKey: ['ralphFileContent', loopId, filePath],
    queryFn: () =>
      fetchJSON<FileContent>(ralphFilesUrl(loopId, `/content?path=${encodeURIComponent(filePath!)}`)),
    enabled: !!filePath && !!loopId,
    staleTime: 60000,
  });
}

function useInvalidateRalphFiles(loopId: string, { includeContent = false } = {}) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['ralphFileTree', loopId] });
    if (includeContent) {
      qc.invalidateQueries({ queryKey: ['ralphFileContent', loopId] });
    }
  };
}

export function useSaveRalphFile(loopId: string) {
  const invalidate = useInvalidateRalphFiles(loopId, { includeContent: true });
  return useMutation({
    mutationFn: ({ path, content }: { path: string; content: string }) =>
      fetchJSON<{ ok: boolean; path: string }>(ralphFilesUrl(loopId, '/content'), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ path, content }),
      }),
    onSuccess: invalidate,
  });
}

export function useDeleteRalphFile(loopId: string) {
  const invalidate = useInvalidateRalphFiles(loopId);
  return useMutation({
    mutationFn: (filePath: string) =>
      fetchJSON<{ ok: boolean }>(ralphFilesUrl(loopId, `?path=${encodeURIComponent(filePath)}`), {
        method: 'DELETE',
      }),
    onSuccess: invalidate,
  });
}

export function useCreateRalphFile(loopId: string) {
  const invalidate = useInvalidateRalphFiles(loopId);
  return useMutation({
    mutationFn: ({ path, type, content }: { path: string; type: 'file' | 'directory'; content?: string }) =>
      fetchJSON<{ ok: boolean; path: string }>(ralphFilesUrl(loopId, '/create'), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ path, type, content }),
      }),
    onSuccess: invalidate,
  });
}

export function useRenameRalphFile(loopId: string) {
  const invalidate = useInvalidateRalphFiles(loopId);
  return useMutation({
    mutationFn: ({ oldPath, newPath }: { oldPath: string; newPath: string }) =>
      fetchJSON<{ ok: boolean; newPath: string }>(ralphFilesUrl(loopId, '/rename'), {
        method: 'PUT',
        headers: JSON_HEADERS,
        body: JSON.stringify({ oldPath, newPath }),
      }),
    onSuccess: invalidate,
  });
}
