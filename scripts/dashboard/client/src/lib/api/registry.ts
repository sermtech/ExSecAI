import type { RegistrySkillDetails, RegistrySearchResult, InstalledRegistrySkill, SkillVersion } from '../types';
import { fetchJSON, BASE, JSON_HEADERS } from './base';

// Registry - Search & Browse
export const searchRegistry = (query: string, limit = 20, registry: 'clawhub' | 'clawhub-core' = 'clawhub') =>
  fetchJSON<RegistrySearchResult>(`${BASE}/registry/search?q=${encodeURIComponent(query)}&limit=${limit}&registry=${registry}`);

export const browseRegistry = (params: { limit?: number; cursor?: string; sort?: string; registry?: string }) => {
  const qs = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])
  ).toString();
  return fetchJSON<RegistrySearchResult>(`${BASE}/registry/browse?${qs}`);
};

/**
 * How a per-skill call names a skill: its `@owner/slug` ref when it has one,
 * because several ClawHub owners may publish one slug and ClawHub refuses the
 * bare slug (409 AMBIGUOUS_SKILL_SLUG). A ClawHub-core skill, and a lock entry
 * written before refs existed, has no ref: its slug IS its reference.
 */
export const registryRef = (skill: { slug: string; ref?: string | null }): string => skill.ref || skill.slug;

// Per-skill reads take a ref (`registryRef`), sent as ONE encoded path segment.
export const fetchRegistrySkill = (ref: string, registry = 'clawhub') =>
  fetchJSON<RegistrySkillDetails>(`${BASE}/registry/skills/${encodeURIComponent(ref)}?registry=${registry}`);

export const fetchSkillVersions = (ref: string) =>
  fetchJSON<{ versions: SkillVersion[] }>(`${BASE}/registry/skills/${encodeURIComponent(ref)}/versions`);

export const previewSkillContent = (ref: string, registry = 'clawhub') =>
  fetchJSON<{ content: string }>(`${BASE}/registry/skills/${encodeURIComponent(ref)}/preview?registry=${registry}`);

// Registry - Installation. The body field is named `slug` but takes a ref.
export const installRegistrySkill = (ref: string, version?: string, registry = 'clawhub') =>
  fetchJSON<{ ok: boolean; skill: InstalledRegistrySkill }>(`${BASE}/registry/install`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ slug: ref, version, registry }),
  });

// Uninstall and update are keyed by the installed skill's folder: the slug.

export const uninstallRegistrySkill = (slug: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/registry/uninstall/${encodeURIComponent(slug)}`, { method: 'DELETE' });

export const updateRegistrySkill = (slug: string, version?: string) =>
  fetchJSON<{ ok: boolean; skill: InstalledRegistrySkill }>(`${BASE}/registry/update/${encodeURIComponent(slug)}`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ version }),
  });

export const fetchInstalledRegistrySkills = () =>
  fetchJSON<{ skills: InstalledRegistrySkill[] }>(`${BASE}/registry/installed`).then(d => d.skills);

export const checkSkillUpdates = () =>
  fetchJSON<{ updates: Array<{ slug: string; name: string; installed: string; latest: string }> }>(`${BASE}/registry/updates`).then(d => d.updates);
