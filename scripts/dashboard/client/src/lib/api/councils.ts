import type {
  Council, CouncilSummary, CouncilTemplate, CreateCouncilInput, UpdateCouncilInput, CouncilSeatDraft,
} from '../types';
import { fetchJSON, idUrl, BASE, JSON_HEADERS } from './base';

const councilUrl = (id: string, suffix = '') => idUrl('councils', id, suffix);
const post = <T>(url: string, body?: unknown) =>
  fetchJSON<T>(url, { method: 'POST', headers: JSON_HEADERS, body: body ? JSON.stringify(body) : undefined });

export const fetchCouncils = () => fetchJSON<CouncilSummary[]>(`${BASE}/councils`);
export const fetchCouncil = (id: string) => fetchJSON<Council>(councilUrl(id));
export const fetchCouncilTemplates = () => fetchJSON<CouncilTemplate[]>(`${BASE}/councils/templates`);

export const createCouncil = (data: CreateCouncilInput) => post<Council>(`${BASE}/councils`, data);
export const createCouncilFromConfig = (config: unknown) => post<Council>(`${BASE}/councils/from-config`, config);
// Whitelisted merge. `backend` + `model` are the council-level tier of the
// harness/model cascade (null = inherit); the server refuses the whole PUT with
// 409 while the council is running, since the engine re-saves after every turn.
export const updateCouncil = (id: string, patch: UpdateCouncilInput) =>
  fetchJSON<Council>(councilUrl(id), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(patch) });
export const deleteCouncil = (id: string) => fetchJSON<{ ok: boolean }>(councilUrl(id), { method: 'DELETE' });

export const startCouncil = (id: string) => post<{ id: string; status: string }>(councilUrl(id, '/start'));
export const stopCouncil = (id: string) => post<{ id: string; status: string }>(councilUrl(id, '/stop'));
export const continueCouncil = (id: string, message: string, rounds: number) =>
  post<{ id: string; status: string }>(councilUrl(id, '/continue'), { message, rounds });
export const injectCouncil = (id: string, content: string, sender?: string) =>
  post<{ ok: boolean }>(councilUrl(id, '/inject'), { content, sender });

export const suggestCouncilPanel = (question: string) =>
  post<{ panel: CouncilSeatDraft[] }>(`${BASE}/councils/suggest-panel`, { question });
export const saveCouncilAsTemplate = (id: string, name: string) =>
  post<CouncilTemplate>(councilUrl(id, '/save-as-template'), { name });
export const exportCouncilVerdict = (id: string) =>
  post<{ file: string; name: string }>(councilUrl(id, '/verdict/export'));
export const scheduleCouncil = (id: string, schedule: string) =>
  post<Council>(councilUrl(id, '/schedule'), { schedule });
export const unscheduleCouncil = (id: string) =>
  fetchJSON<Council>(councilUrl(id, '/schedule'), { method: 'DELETE' });

// SSE endpoint (consumed by EventSource, not fetch). The council LIST rides the
// multiplexed hub instead (lib/stream-topics.ts 'councils').
export const councilEventsUrl = (id: string) => `${BASE}/councils/${encodeURIComponent(id)}/stream-events`;
