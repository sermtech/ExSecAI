import type { WorkflowSummary, WorkflowDetail, Workflow, WorkflowBranchDetail, WorkflowAgent, WorkflowTemplate, CreateWorkflowInput } from '../types';
import { fetchJSON, idUrl, BASE, JSON_HEADERS } from './base';

// Workflows
const wfUrl = (id: string, suffix = '') => idUrl('workflows', id, suffix);
export const fetchWorkflows = () => fetchJSON<WorkflowSummary[]>(`${BASE}/workflows`);
export const fetchWorkflow = (id: string) => fetchJSON<WorkflowDetail>(wfUrl(id));
export const createWorkflow = (data: CreateWorkflowInput) =>
  fetchJSON<Workflow>(`${BASE}/workflows`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const updateWorkflow = (id: string, data: Partial<Workflow>) =>
  fetchJSON<Workflow>(wfUrl(id), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const deleteWorkflow = (id: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(id), { method: 'DELETE' });
export const duplicateWorkflow = (id: string, data: { name: string }) =>
  fetchJSON<Workflow>(wfUrl(id, '/duplicate'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const generateWorkflow = (id: string, opts?: { force?: boolean }) =>
  fetchJSON<Workflow>(wfUrl(id, '/generate'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(opts || {}) });
/** A workflow output file's content route: JSON (text, or metadata with no bytes). */
export const workflowOutputContentUrl = (id: string, filePath: string) =>
  wfUrl(id, `/output-content/${filePath.split('/').map(encodeURIComponent).join('/')}`);
/** The same file's raw bytes inline (real MIME, HTTP Range). */
export const workflowOutputRawUrl = (id: string, filePath: string) =>
  `${workflowOutputContentUrl(id, filePath)}?raw=1`;
export const fetchWorkflowOutputContent = (id: string, filePath: string) =>
  fetchJSON<{ content: string }>(workflowOutputContentUrl(id, filePath));
export const updateWorkflowOutputContent = (id: string, filePath: string, content: string) =>
  fetchJSON<{ ok: boolean }>(workflowOutputContentUrl(id, filePath), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ content }) });
export const startWorkflow = (id: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(id, '/start'), { method: 'POST' });
export const stopWorkflow = (id: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(id, '/stop'), { method: 'POST' });
export const resetWorkflow = (id: string, scope?: 'failed' | 'all') =>
  fetchJSON<{ ok: boolean }>(wfUrl(id, '/reset'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ scope }) });
export const rebuildWorkflow = (id: string, opts?: { preserveGuardrails?: boolean }) =>
  fetchJSON<Workflow>(wfUrl(id, '/rebuild'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(opts || {}) });
export const updateWorkflowSteering = (id: string, content: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(id, '/steering'), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ content }) });
export const updateWorkflowGuardrails = (id: string, content: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(id, '/guardrails'), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ content }) });
export const fetchWorkflowBranches = (id: string) =>
  fetchJSON<WorkflowBranchDetail[]>(wfUrl(id, '/branches'));
export const fetchWorkflowAgents = (id: string) =>
  fetchJSON<WorkflowAgent[]>(wfUrl(id, '/agents'));
export const updateWorkflowAgent = (id: string, agentName: string, content: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(id, `/agents/${encodeURIComponent(agentName)}`), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ content }) });
export const fetchWorkflowTemplates = () =>
  fetchJSON<WorkflowTemplate[]>(`${BASE}/workflows/templates`);
// --- Context documents -----------------------------------------------------
// `path` is relative to the workflow's context directory (or
// `branches/<b>/context` when a branch is given), so the same value feeds the
// list, the download and the delete.

export interface WorkflowContextFile {
  name: string;
  path: string;
  size: number;
}

export interface WorkflowContextUpload {
  ok: boolean;
  uploaded: Array<{ ok: boolean; path: string; name: string }>;
}

const contextQuery = (params: Record<string, string | undefined>) => {
  const qs = new URLSearchParams(
    Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined),
  ).toString();
  return qs ? `?${qs}` : '';
};

export const fetchWorkflowContext = (id: string, branch?: string) =>
  fetchJSON<WorkflowContextFile[]>(wfUrl(id, `/context${contextQuery({ branch })}`));
export const uploadWorkflowContext = (id: string, files: File[], branch?: string) => {
  const form = new FormData();
  for (const file of files) form.append('files', file);
  // No Content-Type header -- the browser must set the multipart boundary.
  return fetchJSON<WorkflowContextUpload>(
    wfUrl(id, `/context/upload${contextQuery({ branch })}`),
    { method: 'POST', body: form },
  );
};
export const workflowContextDownloadUrl = (id: string, filePath: string, branch?: string) =>
  wfUrl(id, `/context/download${contextQuery({ path: filePath, branch })}`);
export const deleteWorkflowContext = (id: string, filePath: string, branch?: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(id, `/context${contextQuery({ path: filePath, branch })}`), { method: 'DELETE' });
export const fetchWorkflowLog = (id: string) =>
  fetchJSON<{ lines: string[] }>(wfUrl(id, '/log'));
export const fetchWorkflowBranchLog = (id: string, branchId: string) =>
  fetchJSON<{ lines: string[] }>(wfUrl(id, `/branches/${encodeURIComponent(branchId)}/log`));
export const fetchWorkflowOutput = (id: string) =>
  fetchJSON<Array<{ name: string; path: string; size: number; modified: string; source: string }>>(wfUrl(id, '/output'));
export const updateWorkflowBrief = (id: string, content: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(id, '/brief'), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ content }) });
/**
 * `workflow-layout.json`. `sizes` (each phase box) and `direction` are written by
 * the editor's Tidy since 2026-10-18; an older file has positions only.
 */
export interface WorkflowLayoutFile {
  positions: Record<string, { x: number; y: number }>;
  sizes?: Record<string, { width: number; height: number }>;
  direction?: 'DOWN' | 'RIGHT';
  viewport?: { x: number; y: number; zoom: number } | null;
}
export const fetchWorkflowLayout = (id: string) =>
  fetchJSON<WorkflowLayoutFile>(wfUrl(id, '/layout'));
export const saveWorkflowLayout = (id: string, data: WorkflowLayoutFile) =>
  fetchJSON<{ ok: boolean }>(wfUrl(id, '/layout'), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const pauseWorkflowBranch = (wfId: string, branchId: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(wfId, `/branches/${encodeURIComponent(branchId)}/pause`), { method: 'POST' });
export const stopWorkflowBranch = (wfId: string, branchId: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(wfId, `/branches/${encodeURIComponent(branchId)}/stop`), { method: 'POST' });
export const playWorkflowBranch = (wfId: string, branchId: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(wfId, `/branches/${encodeURIComponent(branchId)}/play`), { method: 'POST' });
export const skipWorkflowBranch = (wfId: string, branchId: string) =>
  fetchJSON<{ ok: boolean }>(wfUrl(wfId, `/branches/${encodeURIComponent(branchId)}/skip`), { method: 'POST' });
export const resetWorkflowBranch = (wfId: string, branchId: string, opts?: { clearLog?: boolean }) =>
  fetchJSON<{ ok: boolean }>(wfUrl(wfId, `/branches/${encodeURIComponent(branchId)}/reset`), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(opts || {}),
  });
