import type { MemoryFile, KnowledgeDomain, FileTreeNode, TaskTemplate, Event, DailyCost, CostSummary, Analytics, Activity } from '../types';
import { fetchJSON, resourceUrl, BASE, JSON_HEADERS } from './base';
import { readFileContent } from '../file-types';

// Memory
export const fetchMemoryFiles = () => fetchJSON<MemoryFile[]>(`${BASE}/memory`);
export const fetchMemoryFile = (file: string) => fetchJSON<MemoryFile>(`${BASE}/memory/${encodeURIComponent(file)}`);
export const updateMemoryFile = (file: string, content: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/memory/${encodeURIComponent(file)}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ content }) });

// Knowledge domains: the listing is metadata only, and each file is read on
// demand through the same memory wildcard. `fetchMemoryFile` cannot serve that
// read -- it encodes the whole name, so the slashes become %2F -- so the path
// is encoded one segment at a time here.
export const fetchKnowledgeDomain = (domain: string) =>
  fetchJSON<KnowledgeDomain>(`${BASE}/memory/knowledge/${encodeURIComponent(domain)}`);
export const fetchKnowledgeFile = (memoryPath: string) =>
  fetchJSON<{ name: string; type: string; content: string }>(
    `${BASE}/memory/${memoryPath.split('/').map(encodeURIComponent).join('/')}`,
  );

// Memory index sync controls (Phase 2A toggle + on-demand sync)
export interface MemorySyncStatus {
  initialized: boolean;
  syncing: boolean;
  lastSyncCompletedAt: number;
  filesIndexed: number;
  autoSyncEnabled: boolean;
  watcherActive: boolean;
}
export const fetchMemorySyncStatus = () =>
  fetchJSON<MemorySyncStatus>(`${BASE}/memory/sync/status`);
export const triggerMemorySync = () =>
  fetchJSON<{ ok: boolean; elapsedMs: number; filesIndexed: number }>(`${BASE}/memory/sync`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: '{}',
  });
export const toggleMemoryAutoSync = (enabled: boolean) =>
  fetchJSON<{ ok: boolean; autoSyncEnabled: boolean; status: MemorySyncStatus }>(
    `${BASE}/memory/sync/toggle`,
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ enabled }) },
  );

// Files
export const fetchFileTree = (dirPath = '', showHidden = false) => {
  const params = new URLSearchParams({ path: dirPath });
  if (showHidden) params.set('showHidden', 'true');
  return fetchJSON<FileTreeNode>(`${BASE}/files/tree?${params.toString()}`);
};

export interface FileSearchResult { query: string; results: FileTreeNode[]; truncated: boolean }
export const searchFiles = (query: string, showHidden = false) => {
  const params = new URLSearchParams({ q: query });
  if (showHidden) params.set('showHidden', 'true');
  return fetchJSON<FileSearchResult>(`${BASE}/files/search?${params.toString()}`);
};

/** A project file's content route: JSON text, or metadata for every other kind. */
export const projectFileContentUrl = (filePath: string) =>
  `${BASE}/files/content?path=${encodeURIComponent(filePath)}`;

export const fetchFileContent = (filePath: string) =>
  fetchJSON<unknown>(projectFileContentUrl(filePath)).then(readFileContent);

/**
 * A project file's raw bytes inline, with its real MIME and HTTP Range (so a
 * video can seek): what <img>, <video>, <audio> and the pdf viewer load.
 */
export const projectFileRawUrl = (filePath: string) =>
  `${projectFileContentUrl(filePath)}&raw=1`;

/**
 * Saves a file. With `expectedModified` the write is conditional: the server
 * answers 409 if the file moved since it was read, rather than overwriting
 * whatever an agent put there while the editor was open.
 */
export const saveFileContent = (filePath: string, content: string, expectedModified?: string) =>
  fetchJSON<{ ok: boolean; path: string; modified?: string }>(`${BASE}/files/content`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ path: filePath, content, expectedModified }),
  });

/** `size` is present on the workspace upload route; the project route omits it. */
export interface UploadResult { ok?: boolean; saved: { path: string; name: string; size?: number }[] }
export const uploadFiles = async (dir: string, files: File[]): Promise<UploadResult> => {
  const form = new FormData();
  form.append('path', dir);
  for (const file of files) form.append('files', file);
  const res = await fetch(`${BASE}/files/upload`, { method: 'POST', body: form });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || `Upload failed (${res.status})`);
  }
  return res.json();
};

/** Absolute URL for downloading one project file (direct <a href>). */
export const projectFileDownloadUrl = (filePath: string) =>
  `${BASE}/files/download?path=${encodeURIComponent(filePath)}`;

/** Absolute URL streaming a zip of a project directory (direct <a href>). */
export const projectDirZipUrl = (dirPath: string) =>
  `${BASE}/files/download-zip?path=${encodeURIComponent(dirPath)}`;

export const createFileOrDir = (filePath: string, type: 'file' | 'directory', content = '') =>
  fetchJSON<{ ok: boolean; path: string }>(`${BASE}/files/create`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ path: filePath, type, content }),
  });

export const renameFile = (oldPath: string, newPath: string) =>
  fetchJSON<{ ok: boolean; newPath: string }>(`${BASE}/files/rename`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ oldPath, newPath }),
  });

export const deleteFileOrDir = (filePath: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/files?path=${encodeURIComponent(filePath)}`, {
    method: 'DELETE',
  });

// Templates
export const fetchTemplates = () => fetchJSON<{ templates: TaskTemplate[] }>(`${BASE}/templates`).then(data => data.templates);

// Logs
export const fetchSupervisorLog = (lines = 500) => fetchJSON<{ lines: string[] }>(`${BASE}/logs/supervisor?lines=${lines}`);
export const fetchTaskLog = (name: string, lines = 500) =>
  fetchJSON<{ lines: string[] }>(resourceUrl('logs/task', name, '', { lines }));

// Events
export const fetchEvents = (params?: Record<string, string>) => {
  const qs = params ? '?' + new URLSearchParams(params).toString() : '';
  return fetchJSON<Event[]>(`${BASE}/events${qs}`);
};
export const fetchDailyCosts = (days = 30) => fetchJSON<DailyCost[]>(`${BASE}/events/costs/daily?days=${days}`);
export const fetchCostSummary = () => fetchJSON<CostSummary>(`${BASE}/events/costs/summary`);
export const fetchAnalytics = (days = 30) => fetchJSON<Analytics>(`${BASE}/events/analytics?days=${days}`);

// Activities
export const fetchActivities = (limit = 20) => fetchJSON<Activity[]>(`${BASE}/events/activities?limit=${limit}`);
