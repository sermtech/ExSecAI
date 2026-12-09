import type { AgentSummary, Agent, AgentInsights, AgentFinding, AgentSkill, AgentMemory, RunNowState, WakeAgentState, WakeChangeResult } from '../types';
import { fetchJSON, BASE, JSON_HEADERS, triggerDownload, ApiError } from './base';

/** `POST /agents` and `PUT /agents/:name` on success: the pack's findings (warnings only). */
export interface AgentSaveResult { name: string; findings: AgentFinding[] }

/** The findings a refused save (400) carries, or [] for any other failure. */
export function findingsOf(err: unknown): AgentFinding[] {
  if (err instanceof ApiError && Array.isArray(err.body?.findings)) return err.body.findings as AgentFinding[];
  return [];
}

// Agents
export const fetchAgents = () => fetchJSON<AgentSummary[]>(`${BASE}/agents`);
export const fetchAgent = (name: string) => fetchJSON<Agent>(`${BASE}/agents/${encodeURIComponent(name)}`);
export const fetchAgentInsights = (name: string) =>
  fetchJSON<AgentInsights>(`${BASE}/agents/${encodeURIComponent(name)}/insights`);
export const fetchAgentSkills = (name: string) =>
  fetchJSON<{ agent: string; skills: AgentSkill[] }>(`${BASE}/agents/${encodeURIComponent(name)}/skills`);
/** The owner's decision on a proposed skill: approve keeps it (status approved), reject deletes the proposal. */
export const decideAgentSkill = ({ name, skill, decision }: { name: string; skill: string; decision: 'approve' | 'reject' }) =>
  fetchJSON<{ name?: string; ok?: boolean }>(`${BASE}/agents/${encodeURIComponent(name)}/skills/${encodeURIComponent(skill)}/${decision}`, { method: 'POST' });
// A 400 (pack refused, nothing written) rejects with an ApiError whose `body` is
// `{ error, findings }`; read it with `findingsOf`.
export const createAgent = (data: { name: string; content: string }) =>
  fetchJSON<AgentSaveResult>(`${BASE}/agents`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const updateAgent = (name: string, data: { content: string }) =>
  fetchJSON<AgentSaveResult>(`${BASE}/agents/${encodeURIComponent(name)}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const deleteAgent = (name: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/agents/${encodeURIComponent(name)}`, { method: 'DELETE' });
export const hardDeleteAgent = (name: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/agents/${encodeURIComponent(name)}/delete-permanent`, { method: 'DELETE' });

// Download an agent as a raw .md (by id: app agent = name, global = source:name),
// or every agent as one zip.
export const downloadAgent = (id: string) =>
  triggerDownload(`${BASE}/agents/${encodeURIComponent(id)}/download`);
export const downloadAllAgents = () => triggerDownload(`${BASE}/agents/download-all`);

// Soft-delete trash: list quarantined agents and restore one.
export const fetchAgentTrash = () =>
  fetchJSON<{ items: { name: string; stamp: string; at: string }[] }>(`${BASE}/agents/trash`).then(r => r.items);
export const restoreAgent = (name: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/agents/${encodeURIComponent(name)}/restore`, { method: 'POST' });

// Wake-ups: pause an agent's automatic runs until Play. Play restores each task's recorded status and
// never runs the agent. `slug` omitted = every agent.
// Run now: ONE wake run of an agent, started by the owner (a model call). It works while the agent is
// paused and changes none of its scheduled wake-ups. 409: already running, over budget, or no wake-ups.
export const fetchRunNowState = () => fetchJSON<RunNowState[]>(`${BASE}/agents/run-now-state`);
export const runAgentNow = (slug: string) =>
  fetchJSON<{ started: boolean; task: string }>(`${BASE}/agents/${encodeURIComponent(slug)}/wake/run-now`, { method: 'POST' });
/** The agent's memory, read only. Never cached to disk or logged by the client. */
export const fetchAgentMemory = (slug: string) => fetchJSON<AgentMemory>(`${BASE}/agents/${encodeURIComponent(slug)}/memory`);
export const fetchWakeState = () => fetchJSON<WakeAgentState[]>(`${BASE}/agents/wake-state`);
export const changeAgentWake = ({ slug, action }: { slug?: string; action: 'pause' | 'play' }) =>
  fetchJSON<WakeChangeResult>(
    slug === undefined ? `${BASE}/agents/wake/${action}-all` : `${BASE}/agents/${encodeURIComponent(slug)}/wake/${action}`,
    { method: 'POST' },
  );
