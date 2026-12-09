import type { SessionMeta, LiveAssistSession } from '../types';
import { fetchJSON, BASE, JSON_HEADERS } from './base';

// Live Assist Sessions
export const fetchLiveAssistSessions = () =>
  fetchJSON<{ sessions: SessionMeta[] }>(`${BASE}/live-assist/sessions`).then(d => d.sessions);
export const fetchLiveAssistSession = (id: string) =>
  fetchJSON<LiveAssistSession>(`${BASE}/live-assist/sessions/${encodeURIComponent(id)}`);
export const deleteLiveAssistSession = (id: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/live-assist/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const updateLiveAssistSessionLabel = (id: string, label: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/live-assist/sessions/${encodeURIComponent(id)}/label`, {
    method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ label }),
  });
export const deleteLiveAssistRun = (sessionId: string, runId: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/live-assist/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}`, { method: 'DELETE' });
export const updateLiveAssistChunk = (sessionId: string, runId: string, chunkId: string, text: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/live-assist/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/chunks/${encodeURIComponent(chunkId)}`, {
    method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ text }),
  });
export const deleteLiveAssistChunk = (sessionId: string, runId: string, chunkId: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/live-assist/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/chunks/${encodeURIComponent(chunkId)}`, { method: 'DELETE' });
export const updateLiveAssistCard = (sessionId: string, runId: string, cardId: string, updates: { title?: string; summary?: string; fullContent?: string }) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/live-assist/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/cards/${encodeURIComponent(cardId)}`, {
    method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(updates),
  });
export const deleteLiveAssistCard = (sessionId: string, runId: string, cardId: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/live-assist/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/cards/${encodeURIComponent(cardId)}`, { method: 'DELETE' });
export const fetchSttStatus = () =>
  fetchJSON<{ available: boolean }>(`${BASE}/live-assist/stt-status`);
