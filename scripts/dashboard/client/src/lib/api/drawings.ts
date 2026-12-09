import { fetchJSON, JSON_HEADERS, idUrl } from './base';
import type { DrawingScene } from '../types/lesson';

// Workspace Excalidraw drawings (<ws>/.exsecai/drawings/<name>.excalidraw).
export interface DrawingSummary { name: string; file: string; updatedAt: string; bytes: number; }
export interface DrawingWriteResult { name: string; file: string; updatedAt: string; bytes: number; }

const drawingsUrl = (wsId: string, suffix = '') => idUrl('workspaces', wsId, `/drawings${suffix}`);
const nameUrl = (wsId: string, name: string) => drawingsUrl(wsId, `/${encodeURIComponent(name)}`);

export const listDrawings = (wsId: string) =>
  fetchJSON<{ drawings: DrawingSummary[] }>(drawingsUrl(wsId)).then((r) => r.drawings);

export const getDrawing = (wsId: string, name: string) =>
  fetchJSON<{ name: string; scene: DrawingScene }>(nameUrl(wsId, name));

// Upsert. On a name collision the server auto-suffixes unless overwrite is set;
// the returned `name` is the FINAL name used (may differ from the requested one).
export const saveDrawing = (wsId: string, name: string, scene: DrawingScene, overwrite = false) =>
  fetchJSON<DrawingWriteResult>(nameUrl(wsId, name), {
    method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ scene, overwrite }),
  });

export const deleteDrawing = (wsId: string, name: string) =>
  fetchJSON<{ ok: boolean }>(nameUrl(wsId, name), { method: 'DELETE' });
