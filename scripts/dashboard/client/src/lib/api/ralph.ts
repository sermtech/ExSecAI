import type { RalphLoop, RalphLoopDetail, RalphLoopPrd, RalphTemplate, CreateRalphLoopInput, RalphLoopGrouped, EvolveState, EvolveDetail } from '../types';
import { fetchJSON, idUrl, BASE, JSON_HEADERS } from './base';

// Ralph Loops
const ralphUrl = (id: string, suffix = '') => idUrl('ralph-loops', id, suffix);

// A loop's working-directory files. `content` answers JSON (text, or metadata
// with no bytes); `?raw=1` on the same route is the bytes inline.
const ralphFileQuery = (filePath: string) => `?path=${encodeURIComponent(filePath)}`;
export const ralphFileContentUrl = (id: string, filePath: string) =>
  ralphUrl(id, `/files/content${ralphFileQuery(filePath)}`);
export const ralphFileRawUrl = (id: string, filePath: string) =>
  ralphUrl(id, `/files/content${ralphFileQuery(filePath)}&raw=1`);
export const ralphFileDownloadUrl = (id: string, filePath: string) =>
  ralphUrl(id, `/files/download${ralphFileQuery(filePath)}`);

export const fetchRalphLoops = () => fetchJSON<RalphLoop[]>(`${BASE}/ralph-loops`);
export const fetchRalphLoop = (id: string) => fetchJSON<RalphLoopDetail>(ralphUrl(id));
export const createRalphLoop = (data: CreateRalphLoopInput) =>
  fetchJSON<RalphLoop>(`${BASE}/ralph-loops`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const updateRalphLoop = (id: string, data: Partial<RalphLoop>) =>
  fetchJSON<RalphLoop>(ralphUrl(id), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const deleteRalphLoop = (id: string) =>
  fetchJSON<{ ok: boolean }>(ralphUrl(id), { method: 'DELETE' });
export const startRalphLoop = (id: string) =>
  fetchJSON<{ ok: boolean }>(ralphUrl(id, '/start'), { method: 'POST' });
export const stopRalphLoop = (id: string) =>
  fetchJSON<{ ok: boolean }>(ralphUrl(id, '/stop'), { method: 'POST' });
export const resetRalphLoop = (id: string) =>
  fetchJSON<{ ok: boolean }>(ralphUrl(id, '/reset'), { method: 'POST' });
export const duplicateRalphLoop = (id: string, data: { name: string; directory: string; copyMode: 'content' | 'full' }) =>
  fetchJSON<RalphLoop>(ralphUrl(id, '/duplicate'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const fetchRalphLoopOutput = (id: string) =>
  fetchJSON<{ lines: string[] }>(ralphUrl(id, '/output'));
export const fetchRalphLoopPrd = (id: string) =>
  fetchJSON<RalphLoopPrd>(ralphUrl(id, '/prd'));
export const updateRalphLoopPrd = (id: string, content: string) =>
  fetchJSON<{ ok: boolean }>(ralphUrl(id, '/prd'), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ content }) });
export const fetchRalphLoopProgress = (id: string) =>
  fetchJSON<{ content: string }>(ralphUrl(id, '/progress'));
export const fetchRalphLoopTemplates = () =>
  fetchJSON<RalphTemplate[]>(`${BASE}/ralph-loops/templates`);
export const fetchRalphLoopsGrouped = () =>
  fetchJSON<RalphLoopGrouped>(`${BASE}/ralph-loops/grouped`);

// Evolve mode endpoints
export const fetchRalphEvolveState = (id: string) =>
  fetchJSON<EvolveState>(ralphUrl(id, '/evolve-state'));
export const fetchRalphEvolve = (id: string) =>
  fetchJSON<EvolveDetail>(ralphUrl(id, '/evolve'));
export const updateRalphEvolve = (id: string, content: string) =>
  fetchJSON<{ ok: boolean }>(ralphUrl(id, '/evolve'), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ content }) });

export const fetchRalphSteering = (id: string) =>
  fetchJSON<{ content: string }>(ralphUrl(id, '/steering'));
export const updateRalphSteering = (id: string, content: string) =>
  fetchJSON<{ ok: boolean }>(ralphUrl(id, '/steering'), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ content }) });

// GAN mode endpoints
export const skipCriticNextIter = (id: string) =>
  fetchJSON<{ ok: boolean }>(ralphUrl(id, '/skip-critic'), { method: 'POST' });
export const clearStuckCritic = (id: string) =>
  fetchJSON<{ ok: boolean }>(ralphUrl(id, '/stuck-critic'), { method: 'DELETE' });

// SSE URL builders (EventSource targets, not fetch)
export const ralphLoopOutputStreamUrl = (id: string) => ralphUrl(id, '/output/stream');
