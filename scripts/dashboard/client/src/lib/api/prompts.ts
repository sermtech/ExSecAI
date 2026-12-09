import { fetchJSON, BASE, JSON_HEADERS } from './base';
import type { Prompt, PromptRun } from '../types';

export const fetchPrompts = () =>
  fetchJSON<Prompt[]>(`${BASE}/prompts`);

export const createPrompt = (data: Omit<Prompt, 'id' | 'variables' | 'createdAt' | 'updatedAt'>) =>
  fetchJSON<Prompt>(`${BASE}/prompts`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(data) });

export const updatePrompt = (id: string, data: Partial<Prompt>) =>
  fetchJSON<Prompt>(`${BASE}/prompts/${id}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(data) });

export const deletePrompt = (id: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/prompts/${id}`, { method: 'DELETE' });

export const schedulePrompt = (id: string, schedule: string) =>
  fetchJSON<Prompt>(`${BASE}/prompts/${id}/schedule`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ schedule }) });

export const unschedulePrompt = (id: string) =>
  fetchJSON<Prompt>(`${BASE}/prompts/${id}/schedule`, { method: 'DELETE' });

export const markPromptUsed = (id: string) =>
  fetchJSON<Prompt>(`${BASE}/prompts/${id}/use`, { method: 'POST' });

export const getPromptRuns = (id: string) =>
  fetchJSON<PromptRun[]>(`${BASE}/prompts/${id}/runs`);

export async function getPromptRunFile(id: string, date: string, name: string): Promise<string> {
  const url = `${BASE}/prompts/${encodeURIComponent(id)}/runs/${encodeURIComponent(date)}/file?name=${encodeURIComponent(name)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${res.status}: ${body}`);
  }
  return res.text();
}
