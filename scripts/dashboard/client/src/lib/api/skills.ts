import type { Skill, SkillSummary } from '../types';
import { fetchJSON, BASE, JSON_HEADERS, triggerDownload } from './base';

// Skills
export const fetchSkills = async () => {
  const response = await fetchJSON<{ skills: SkillSummary[]; warnings?: string[] }>(`${BASE}/skills`);
  return response.skills;
};
export const fetchSkill = (name: string) => fetchJSON<Skill>(`${BASE}/skills/${encodeURIComponent(name)}`);
export const updateSkill = (name: string, data: { content: string }) =>
  fetchJSON<Skill>(`${BASE}/skills/${encodeURIComponent(name)}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(data) });
export const deleteSkill = (name: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/skills/${encodeURIComponent(name)}`, { method: 'DELETE' });

// Download a skill's folder as a zip, or every skill as one zip.
export const downloadSkill = (name: string) =>
  triggerDownload(`${BASE}/skills/${encodeURIComponent(name)}/download`);
export const downloadAllSkills = () => triggerDownload(`${BASE}/skills/download-all`);

// Soft-delete trash: list quarantined skills and restore one.
export interface TrashItem { name: string; stamp: string; at: string; }
export const fetchSkillTrash = () =>
  fetchJSON<{ items: TrashItem[] }>(`${BASE}/skills/trash`).then(r => r.items);
export const restoreSkill = (name: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/skills/${encodeURIComponent(name)}/restore`, { method: 'POST' });
