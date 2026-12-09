/**
 * favorites.js -- ordered pinned quick-launch favorites at CONFIG/favorites.json.
 *
 * A single ordered JSON array (NOT jsonl): ordering and reorder are a rewritten
 * array. Each record is { id, type, ref, label, order, addedAt, group? } where type is
 * one of prompt | task | file | page | url and group is an optional trimmed label of
 * at most 40 chars (the key is absent when there is no group). The configDir
 * parameter is the CONFIG directory (tests pass a temp dir).
 *
 * Fail-fast: validation and not-found conditions throw; callers translate them.
 */
import path from 'path';
import { readJsonFile, atomicWrite, ensureDir } from './file-ops.js';

const TYPES = new Set(['prompt', 'task', 'file', 'page', 'url']);
// Mirrors GROUP_MAX in client/src/lib/favorites-model.ts (the client caps its inputs at the same number).
const MAX_GROUP = 40;

// Returns the trimmed group, or undefined when there is none (absent, null, blank).
function normalizeGroup(group) {
  if (group === undefined || group === null) return undefined;
  if (typeof group !== 'string') throw new Error('group must be a string');
  const g = group.trim();
  if (g.length > MAX_GROUP) throw new Error(`group must be at most ${MAX_GROUP} characters`);
  return g || undefined;
}

// Trust boundary: a favorite ref is opened by the client, so reject anything that is not
// an internal route (page) or an http(s) URL (url).
// A page ref must stay on this origin. Browsers treat a backslash like a slash and strip tab
// and newline while parsing, so "/\\evil.com" and "/<TAB>/evil.com" both resolve to
// https://evil.com/; the URL parse below is the check that matches what the browser does.
function isSameOriginPath(ref) {
  if (!ref.startsWith('/') || ref.startsWith('//')) return false;
  if (ref.includes('\\') || /[\x00-\x1f\x7f]/.test(ref)) return false;
  try {
    return new URL(ref, 'http://app.invalid').origin === 'http://app.invalid';
  } catch {
    return false;
  }
}

function validateRef(type, ref) {
  if (type === 'page' && !isSameOriginPath(ref)) {
    throw new Error('page ref must be an internal route starting with a single "/"');
  }
  if (type === 'url') {
    let u;
    try {
      u = new URL(ref);
    } catch {
      throw new Error('url ref must be a valid http or https URL');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error('url ref must be a valid http or https URL');
    }
  }
}

export function filePath(configDir) {
  return path.join(configDir, 'favorites.json');
}

function readAll(configDir) {
  const list = readJsonFile(filePath(configDir), []);
  return Array.isArray(list) ? list : [];
}

function writeAll(configDir, list) {
  ensureDir(configDir);
  atomicWrite(filePath(configDir), JSON.stringify(list, null, 2));
}

export function listFavorites(configDir) {
  return readAll(configDir).slice().sort((a, b) => a.order - b.order);
}

export function addFavorite(configDir, { type, ref, label, group } = {}) {
  if (!TYPES.has(type)) throw new Error(`invalid favorite type: ${type}`);
  if (typeof ref !== 'string' || !ref.trim()) throw new Error('ref must be a non-empty string');
  if (typeof label !== 'string' || !label.trim()) throw new Error('label must be a non-empty string');
  validateRef(type, ref);
  const g = normalizeGroup(group);
  const list = readAll(configDir);
  const existing = list.find((f) => f.type === type && f.ref === ref);
  if (existing) return existing;
  const nextOrder = list.reduce((max, f) => Math.max(max, f.order), -1) + 1;
  const rec = {
    id: `fav-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    type,
    ref,
    label,
    order: nextOrder,
    addedAt: Date.now(),
  };
  if (g !== undefined) rec.group = g;
  list.push(rec);
  writeAll(configDir, list);
  return rec;
}

export function updateFavorite(configDir, id, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('patch must be an object');
  }
  for (const key of Object.keys(patch)) {
    if (key !== 'label' && key !== 'group') throw new Error(`unknown field: ${key}`);
  }
  if ('label' in patch && (typeof patch.label !== 'string' || !patch.label.trim())) {
    throw new Error('label must be a non-empty string');
  }
  const g = 'group' in patch ? normalizeGroup(patch.group) : undefined;
  const list = readAll(configDir);
  const idx = list.findIndex((f) => f.id === id);
  if (idx === -1) throw new Error(`favorite not found: ${id}`);
  const rec = { ...list[idx] };
  if ('label' in patch) rec.label = patch.label;
  if ('group' in patch) {
    if (g === undefined) delete rec.group;
    else rec.group = g;
  }
  list[idx] = rec;
  writeAll(configDir, list);
  return rec;
}

export function removeFavorite(configDir, id) {
  const list = readAll(configDir);
  const next = list.filter((f) => f.id !== id);
  if (next.length === list.length) throw new Error(`favorite not found: ${id}`);
  writeAll(configDir, next);
  return { removed: true };
}

export function reorderFavorites(configDir, orderedIds) {
  const list = readAll(configDir);
  const byId = new Map(list.map((f) => [f.id, f]));
  for (const id of orderedIds) {
    if (!byId.has(id)) throw new Error(`reorder contains unknown id: ${id}`);
  }
  const rank = new Map(orderedIds.map((id, i) => [id, i]));
  const listedCount = orderedIds.length;
  // Listed ids take their index; unlisted keep a stable order after the listed set.
  const withRank = list.map((f, i) => ({
    f,
    rank: rank.has(f.id) ? rank.get(f.id) : listedCount + i,
  }));
  withRank.sort((a, b) => a.rank - b.rank);
  const next = withRank.map(({ f }, i) => ({ ...f, order: i }));
  writeAll(configDir, next);
  return next;
}
