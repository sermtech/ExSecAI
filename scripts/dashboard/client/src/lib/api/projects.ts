import type { Project } from '../types';
import { fetchJSON, BASE, JSON_HEADERS } from './base';

// Projects
export const fetchProjects = () => fetchJSON<Project[]>(`${BASE}/projects`);
export const createProject = (name: string) =>
  fetchJSON<Project>(`${BASE}/projects`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ name }) });
export const updateProject = (name: string, data: { enabled?: boolean; order?: number }) =>
  fetchJSON<{ ok: boolean; project: Project }>(`${BASE}/projects/${encodeURIComponent(name)}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const deleteProject = (name: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/projects/${encodeURIComponent(name)}`, { method: 'DELETE' });
export const pauseProject = (name: string) =>
  fetchJSON<{ ok: boolean; paused: number }>(`${BASE}/projects/${encodeURIComponent(name)}/pause`, { method: 'POST' });
export const resumeProject = (name: string) =>
  fetchJSON<{ ok: boolean; resumed: number }>(`${BASE}/projects/${encodeURIComponent(name)}/resume`, { method: 'POST' });
export const runProject = (name: string) =>
  fetchJSON<{ ok: boolean; set: number }>(`${BASE}/projects/${encodeURIComponent(name)}/run`, { method: 'POST' });
