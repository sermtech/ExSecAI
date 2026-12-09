import type { Task, TaskSummary, OutputFile, TraceEvent } from '../types';
import { fetchJSON, resourceUrl, BASE, JSON_HEADERS } from './base';

// Tasks - use generic resource URL builder
const taskUrl = (name: string, suffix = '') => resourceUrl('tasks', name, suffix);

export const fetchTasks = (project?: string) => {
  const qs = project ? `?project=${encodeURIComponent(project)}` : '';
  return fetchJSON<TaskSummary[]>(`${BASE}/tasks${qs}`);
};
export const fetchTask = (name: string) => fetchJSON<Task>(taskUrl(name));
export const createTask = (data: { name: string; content: string; project?: string }) =>
  fetchJSON<Task>(`${BASE}/tasks`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const updateTask = (name: string, data: Record<string, unknown>) =>
  fetchJSON<Task>(taskUrl(name), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const deleteTask = (name: string) =>
  fetchJSON<{ ok: boolean }>(taskUrl(name), { method: 'DELETE' });
export const deleteTaskPermanently = (name: string) =>
  fetchJSON<{ ok: boolean; deleted: boolean }>(taskUrl(name, '/permanent'), { method: 'DELETE' });
export const runTask = (name: string) =>
  fetchJSON<{ ok: boolean; message: string }>(taskUrl(name, '/run'), { method: 'POST' });
export const abortTask = (name: string) =>
  fetchJSON<{ ok: boolean; killed: boolean }>(taskUrl(name, '/abort'), { method: 'POST' });
export const fetchOutputFiles = (name: string) =>
  fetchJSON<OutputFile[]>(taskUrl(name, '/outputs'));
export const fetchTaskTrace = (name: string) =>
  fetchJSON<{ events: TraceEvent[]; tracePath: string | null }>(taskUrl(name, '/trace'));
export const moveTask = (name: string, targetProject: string) =>
  fetchJSON<{ ok: boolean; task: Task; oldName: string; newName: string }>(`${BASE}/tasks/by-name/${name}/move`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ targetProject }),
  });
export const resumeTask = (name: string, data?: { tokenId?: string; response?: string }) =>
  fetchJSON<{ ok: boolean }>(taskUrl(name, '/resume'), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(data || {}),
  });

// Subagent kill
export const killSubagent = (runId: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/tasks/subagents/${encodeURIComponent(runId)}/kill`, { method: 'POST' });
export const steerTask = (name: string, guidance: string) =>
  fetchJSON<{ ok: boolean }>(taskUrl(name, '/steer'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ guidance }) });

// Output file preview (partial content)
export const fetchOutputFilePreview = (taskName: string, filePath: string, lines = 12) =>
  fetchJSON<{ path: string; fileType: string; content: string | null; truncated?: boolean; linesReturned?: number }>(
    resourceUrl('tasks', taskName, `/output-content/${encodeURIComponent(filePath)}`, { lines })
  );
