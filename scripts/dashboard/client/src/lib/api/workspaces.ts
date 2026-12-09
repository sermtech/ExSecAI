import type {
  Workspace,
  CreateWorkspaceInput,
  WorkspaceScheduleEntry,
} from '../types/workspace';
import type { FileTreeNode } from '../types/content';
import type { UploadResult } from './content';
import type { WorkspaceChanges } from '../types/thread';
import { fetchJSON, BASE, JSON_HEADERS, ApiError } from './base';
import { readFileContent } from '../file-types';

const wsUrl = (id: string, suffix = '') =>
  `${BASE}/workspaces/${encodeURIComponent(id)}${suffix}`;

// --- CRUD ---

export const fetchWorkspaces = () =>
  fetchJSON<Workspace[]>(`${BASE}/workspaces`);

export const fetchWorkspace = (id: string) =>
  fetchJSON<Workspace>(wsUrl(id));

export const createWorkspace = (data: CreateWorkspaceInput) =>
  fetchJSON<Workspace>(`${BASE}/workspaces`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

export const updateWorkspace = (id: string, data: Partial<Workspace>) =>
  fetchJSON<Workspace>(wsUrl(id), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

/**
 * Set (slug) or clear (null) the workspace's owner agent. A refused slug (400)
 * rejects with the server's own error text, not the `400: {json}` wrapper.
 */
export const setWorkspaceOwner = (id: string, owner: string | null) =>
  updateWorkspace(id, { owner } as Partial<Workspace>).catch((err: unknown) => {
    if (err instanceof ApiError && typeof err.body?.error === 'string') throw new Error(err.body.error);
    throw err;
  });

export const deleteWorkspace = (id: string) =>
  fetchJSON<{ ok: boolean }>(wsUrl(id), { method: 'DELETE' });

// --- Files ---

export const fetchWorkspaceFileTree = (id: string, dirPath = '', showHidden = false) =>
  fetchJSON<FileTreeNode>(wsUrl(id, `/files/tree?path=${encodeURIComponent(dirPath)}&showHidden=${showHidden}`));

export const fetchWorkspaceFileContent = (id: string, filePath: string) =>
  fetchJSON<unknown>(wsUrl(id, `/files/content?path=${encodeURIComponent(filePath)}`)).then(readFileContent);

export const saveWorkspaceFileContent = (
  id: string, filePath: string, content: string, expectedModified?: string,
) =>
  fetchJSON<{ ok: boolean; path: string; modified?: string }>(wsUrl(id, '/files/content'), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ path: filePath, content, expectedModified }),
  });

export const createWorkspaceFileOrDir = (id: string, filePath: string, type: 'file' | 'directory', content = '') =>
  fetchJSON<{ ok: boolean; path: string }>(wsUrl(id, '/files/create'), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ path: filePath, type, content }),
  });

export const renameWorkspaceFile = (id: string, oldPath: string, newPath: string) =>
  fetchJSON<{ ok: boolean; newPath: string }>(wsUrl(id, '/files/rename'), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ oldPath, newPath }),
  });

export const deleteWorkspaceFile = (id: string, filePath: string) =>
  fetchJSON<{ ok: boolean }>(wsUrl(id, `/files?path=${encodeURIComponent(filePath)}`), {
    method: 'DELETE',
  });

/**
 * Upload files into a workspace directory. Mirrors `uploadFiles` (the project
 * route) exactly: multipart, the target directory in the `path` form field, the
 * files under `files`, and the server's own error message on a non-2xx so a
 * 413/400 surfaces verbatim instead of a generic "upload failed".
 */
export const uploadWorkspaceFiles = async (id: string, dir: string, files: File[]): Promise<UploadResult> => {
  const form = new FormData();
  form.append('path', dir);
  for (const file of files) form.append('files', file);
  const res = await fetch(wsUrl(id, '/files/upload'), { method: 'POST', body: form });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || `Upload failed (${res.status})`);
  }
  return res.json();
};

/** Absolute URL for downloading a workspace file (used as a direct <a href>). */
export const workspaceFileDownloadUrl = (id: string, filePath: string) =>
  wsUrl(id, `/files/download?path=${encodeURIComponent(filePath)}`);

/**
 * A workspace file's raw bytes inline (`?raw=1`: real MIME, HTTP Range), what
 * FileViewer plays image, pdf, video and audio from. The same route without
 * `raw` answers JSON -- text, or metadata with no bytes.
 */
export const workspaceFileRawUrl = (id: string, filePath: string) =>
  wsUrl(id, `/files/content?path=${encodeURIComponent(filePath)}&raw=1`);

/** Absolute URL streaming a zip of a workspace directory (direct <a href>). */
export const workspaceDirZipUrl = (id: string, dirPath: string) =>
  wsUrl(id, `/files/download-zip?path=${encodeURIComponent(dirPath)}`);

// --- Live changes (Agent panel) ---

/**
 * The Changes panel payload: a scoped git diff for a 'code' workspace; for a
 * 'documents' one no git runs and `files` is empty here (its touched-files list
 * arrives only on the live `changes` event).
 */
export const fetchWorkspaceChanges = (id: string) =>
  fetchJSON<WorkspaceChanges>(wsUrl(id, '/changes'));

/** Revert a single file in the workspace working tree back to HEAD. */
export const revertWorkspaceFile = (id: string, filePath: string) =>
  fetchJSON<{ path: string; reverted: 'restored' | 'deleted' }>(wsUrl(id, '/revert'), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ path: filePath }),
  });

// --- Context ---

export const fetchWorkspaceContext = (id: string) =>
  fetchJSON<{ content: string }>(wsUrl(id, '/context'));

export const updateWorkspaceContext = (id: string, content: string) =>
  fetchJSON<{ ok: boolean }>(wsUrl(id, '/context'), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ content }),
  });

// --- Browse directories ---

export const browseDirectories = (browsePath = '') =>
  fetchJSON<{ current: string; parent: string | null; dirs: { name: string; path: string }[] }>(
    `${BASE}/workspaces/browse?path=${encodeURIComponent(browsePath)}`,
  );

// --- Schedule ---

export const listWorkspaceSchedule = (id: string) =>
  fetchJSON<{ entries: WorkspaceScheduleEntry[] }>(wsUrl(id, '/schedule'));

export const createWorkspaceScheduleEntry = (
  id: string,
  data: { cron: string; prompt: string; title?: string; mode?: 'local' | 'worktree' },
) =>
  fetchJSON<WorkspaceScheduleEntry>(wsUrl(id, '/schedule'), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

export const deleteWorkspaceScheduleEntry = (id: string, entryId: string) =>
  fetchJSON<{ ok: boolean }>(wsUrl(id, `/schedule/${encodeURIComponent(entryId)}`), {
    method: 'DELETE',
  });
