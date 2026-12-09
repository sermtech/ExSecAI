import type { SystemStatus, ScheduleEntry, SchedulerStatus, SettingsConfig, HeartbeatStatus, HeartbeatConfig, ModelInfo } from '../types';
import { fetchJSON, BASE, JSON_HEADERS } from './base';

// System
export const fetchStatus = () => fetchJSON<SystemStatus>(`${BASE}/status`);
export const fetchSchedule = () => fetchJSON<ScheduleEntry[]>(`${BASE}/schedule`);
export const triggerSupervisor = () =>
  fetchJSON<{ ok: boolean; message: string }>(`${BASE}/scheduler/run-now`, { method: 'POST' });

// Scheduler
export const fetchSchedulerStatus = () => fetchJSON<SchedulerStatus>(`${BASE}/scheduler/status`);
export const startScheduler = () => fetchJSON<{ ok: boolean }>(`${BASE}/scheduler/start`, { method: 'POST' });
export const stopScheduler = () => fetchJSON<{ ok: boolean }>(`${BASE}/scheduler/stop`, { method: 'POST' });
export const reloadScheduler = () => fetchJSON<{ ok: boolean }>(`${BASE}/scheduler/reload`, { method: 'POST' });

export const rescheduleTask = (taskName: string, newSchedule: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/scheduler/reschedule`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ taskName, newSchedule }),
  });

// Settings (formerly Guardrails)
export const fetchSettings = () => fetchJSON<SettingsConfig>(`${BASE}/settings`);
export const updateSettings = (config: Partial<SettingsConfig>) =>
  fetchJSON<{ ok: boolean; config: SettingsConfig }>(`${BASE}/settings`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(config),
  });

// Thinking level (Pi SDK)
export const fetchThinkingLevel = () => fetchJSON<{ level: string; available: string[] }>(`${BASE}/settings/thinking-level`);
export const updateThinkingLevel = (level: string) =>
  fetchJSON<{ ok: boolean; level: string }>(`${BASE}/settings/thinking-level`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ level }),
  });

// Heartbeat
export const fetchHeartbeatStatus = () => fetchJSON<HeartbeatStatus>(`${BASE}/heartbeat/status`);
export const fetchHeartbeatConfig = () => fetchJSON<HeartbeatConfig>(`${BASE}/heartbeat/config`);
export const updateHeartbeatConfig = (config: Partial<HeartbeatConfig>) =>
  fetchJSON<HeartbeatConfig>(`${BASE}/heartbeat/config`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(config) });

// Models
export const fetchModels = () =>
  fetchJSON<{ models: ModelInfo[] }>(`${BASE}/models`);

// What a pi chat with no model of its own runs on (chat UX F): the Settings
// default_model, else pi's ~/.pi/agent/settings.json default, which only the
// server can read. Null = nothing configured anywhere.
export const fetchChatDefaultModels = () =>
  fetchJSON<{ pi: string | null }>(`${BASE}/chat/default-models`);

// Rebuild the server's model registry against the world as it is now. A
// provider that discovers its models over the network registers NOTHING when
// that service is not listening, and the server builds its registry once at
// boot -- so a dashboard started before such a service holds an empty provider
// until it is restarted or this is called.
export const refreshModels = () =>
  fetchJSON<{ all: number; available: number }>(`${BASE}/models/refresh`, { method: 'POST' });

// Reveal in Windows Explorer on the host. A FILE is selected inside its folder,
// a DIRECTORY is opened -- the server derives that from the path, so callers do
// not choose. Containment is FileService's, scoped to whichever root the
// endpoint belongs to, so `path` is always relative to THAT scope.
export interface RevealResult { revealed: string; mode: 'open' | 'select' }

export const revealPath = (endpoint: string, relativePath: string) =>
  fetchJSON<RevealResult>(`${BASE}${endpoint}`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ path: relativePath }),
  });

// Task and prompt output folders are addressed BY IDENTIFIER, because those two
// callers have no path -- the server resolves it and delegates to the same
// FileService.revealPath everything else uses.
export const revealOutputs = (kind: 'task' | 'prompt', name: string) =>
  fetchJSON<RevealResult>(`${BASE}/reveal-outputs`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ kind, name }),
  });

export const fetchGlobalGuardrails = () =>
  fetchJSON<{ content: string }>(`${BASE}/settings/global-guardrails`);
export const updateGlobalGuardrails = (content: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/settings/global-guardrails`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ content }) });

// Location heartbeat: latest phone position, saved server-side for scheduled prompts.
export const postLocation = (reading: { latitude: number; longitude: number; accuracy: number }) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/location`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      latitude: reading.latitude,
      longitude: reading.longitude,
      accuracy: reading.accuracy,
    }),
  });
