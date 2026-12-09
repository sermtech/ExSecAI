import type { FullGraph, GraphStats, GraphEntity, GraphPath, GraphSearchResult, GraphAnalysis, GraphImpact } from '../types/graph';
import { fetchJSON, BASE } from './base';

export const fetchGraphStats = () =>
  fetchJSON<GraphStats>(`${BASE}/memory/graph/stats`);

export const fetchFullGraph = (minMentionCount = 0, includeSuperseded = true) =>
  fetchJSON<FullGraph>(
    `${BASE}/memory/graph/full?min_mention_count=${minMentionCount}&include_superseded=${includeSuperseded}`,
  );

export const fetchGraphEntity = (id: string) =>
  fetchJSON<GraphEntity>(`${BASE}/memory/graph/entity/${encodeURIComponent(id)}`);

export const fetchGraphPath = (from: string, to: string) =>
  fetchJSON<GraphPath>(`${BASE}/memory/graph/path?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);

export const fetchGraphSearch = (query: string, mode: 'local' | 'global' | 'hybrid' = 'hybrid', maxResults = 10) =>
  fetchJSON<GraphSearchResult>(
    `${BASE}/memory/graph/search?query=${encodeURIComponent(query)}&mode=${mode}&max_results=${maxResults}`,
  );

export const triggerGraphEnrich = (file?: string, all?: boolean) =>
  fetchJSON<{ totalEntities?: number; totalRelationships?: number; filesProcessed?: number }>(
    `${BASE}/memory/graph/enrich`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(file ? { file } : { all }),
    },
  );

function assertOk<T extends { ok: boolean }>(res: T): T {
  if (!res.ok) throw new Error((res as { error?: string }).error || 'Operation failed');
  return res;
}

export const updateGraphEntity = (id: string, updates: { entity_name?: string; entity_type?: string; description?: string; mention_count?: number }) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/memory/graph/entity/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  }).then(assertOk);

export const deleteGraphEntity = (id: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/memory/graph/entity/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(assertOk);

export const supersedeGraphEntity = (id: string, byEntityId?: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/memory/graph/entity/${encodeURIComponent(id)}/supersede`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ byEntityId: byEntityId || '' }),
  }).then(assertOk);

export const createGraphRelationship = (source_id: string, target_id: string, attrs: { keywords?: string; description?: string; weight?: number }) =>
  fetchJSON<{ ok: boolean; edgeKey: string }>(`${BASE}/memory/graph/relationship`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source_id, target_id, ...attrs }),
  }).then(assertOk);

export const updateGraphRelationship = (edgeKey: string, updates: { keywords?: string; description?: string; weight?: number }) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/memory/graph/relationship/${encodeURIComponent(edgeKey)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  }).then(assertOk);

export const deleteGraphRelationship = (edgeKey: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/memory/graph/relationship/${encodeURIComponent(edgeKey)}`, { method: 'DELETE' }).then(assertOk);

export const fetchGraphAnalysis = () =>
  fetchJSON<GraphAnalysis>(`${BASE}/memory/graph/analysis`);

export const fetchEntityImpact = (id: string) =>
  fetchJSON<GraphImpact>(`${BASE}/memory/graph/entity/${encodeURIComponent(id)}/impact`);

export const explainGraphPath = (path: GraphPath) =>
  fetchJSON<{ explanation: string }>(`${BASE}/memory/graph/path/explain`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });

export const fetchGraphInsights = (body: { nodeCount: number; edgeCount: number; communities: unknown[]; gaps: unknown[]; bridges: unknown[] }) =>
  fetchJSON<{ insights: string }>(`${BASE}/memory/graph/insights`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
