// Pure logic of the navigator's scope tabs (Chats / Agents / Rooms / Workspaces), their
// chips and counts (docs/plans/2026-11-18-left-panel-tabs-plan.md, phase 1). No React import,
// like nav-model.ts. The chat row rules (matchChat, filterChats, isQuietProject) stay in
// nav-model.ts and are reused here, never copied.
import type { NavChat, NavFilter, NavProject, Harness } from './types';
import type { RoomSummary } from '../../../lib/types';
import { filterProjects, isQuietProject, matchProjectName } from './nav-model';

export type NavScope = 'chats' | 'agents' | 'rooms' | 'workspaces';

export const NAV_SCOPES: readonly { key: NavScope; label: string }[] = [
  { key: 'chats', label: 'Chats' },
  { key: 'agents', label: 'Agents' },
  { key: 'rooms', label: 'Rooms' },
  { key: 'workspaces', label: 'Workspaces' },
];

export const isNavScope = (value: unknown): value is NavScope => NAV_SCOPES.some((s) => s.key === value);

export type RecencyChip = 'today' | 'week' | 'quiet';
export type StateChip = 'running' | 'pinned' | 'archived' | 'paused' | 'open' | 'closed' | 'quiet' | 'private' | 'hidden';

/** The state chips of each tab. Chats' three ARE the navigator's NavFilter values ('running', 'pinned', 'archived'). */
export const STATE_CHIPS: Record<NavScope, readonly { key: StateChip; label: string }[]> = {
  chats: [{ key: 'running', label: 'Running' }, { key: 'pinned', label: 'Pinned' }, { key: 'archived', label: 'Archived' }],
  agents: [{ key: 'running', label: 'Running' }, { key: 'paused', label: 'Paused' }],
  rooms: [{ key: 'open', label: 'Open' }, { key: 'closed', label: 'Closed' }, { key: 'archived', label: 'Archived' }],
  workspaces: [{ key: 'quiet', label: 'Quiet 7d' }, { key: 'private', label: 'Private' }, { key: 'hidden', label: 'Hidden' }],
};

/** Harness chips apply to chats and workspaces; a room or an agent has no harness. */
export const HARNESS_SCOPES: readonly NavScope[] = ['chats', 'workspaces'];
export const HARNESS_CHIPS: readonly { key: Harness; label: string }[] = [
  { key: 'pi', label: 'Pi' },
  { key: 'claude-code', label: 'Claude Code' },
  { key: 'terminal', label: 'Terminal' },
];
export const RECENCY_CHIPS: readonly { key: RecencyChip; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'quiet', label: 'Quiet 7d' },
];

export interface ScopeChips {
  /** Unread, or an agent's ASK waiting. Kept when the tab changes. */
  needs: boolean;
  state: StateChip | null;
  harness: Harness | null;
  recency: RecencyChip | null;
}

export const NO_CHIPS: ScopeChips = { needs: false, state: null, harness: null, recency: null };

export const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/** What the "Needs me" chip keeps: a chat the panel marks unread (an agent's ASK arrives as one). */
export function needsMe(chat: NavChat): boolean {
  return !chat.archived && chat.state === 'unread';
}

function inRecency(at: number | undefined, recency: RecencyChip, now: number): boolean {
  if (at === undefined || Number.isNaN(at)) return false;
  const age = now - at;
  if (recency === 'today') return age < DAY_MS;
  if (recency === 'week') return age < WEEK_MS;
  return age >= WEEK_MS;
}

/** The chip rules that act on one chat: Needs me, harness, recency. (State and search stay with nav-model#filterChats.) */
export function chipChats(chats: NavChat[], chips: ScopeChips, now: number): NavChat[] {
  return chats.filter((c) => {
    if (chips.needs && !needsMe(c)) return false;
    if (chips.harness && c.harness !== chips.harness) return false;
    if (chips.recency && !inRecency(c.updatedAt, chips.recency, now)) return false;
    return true;
  });
}

/** The heading a chat sits under in the Chats tab's list. */
export function recencyBucket(at: number | undefined, now: number): 'Today' | 'This week' | 'Earlier' {
  if (at === undefined) return 'Earlier';
  const age = now - at;
  if (age < DAY_MS) return 'Today';
  if (age < WEEK_MS) return 'This week';
  return 'Earlier';
}

/** Harness and recency chips that are ON: what the sliders button counts while it is closed. */
export function activeChipCount(chips: ScopeChips): number {
  return (chips.harness ? 1 : 0) + (chips.recency ? 1 : 0);
}

/** The newest activity of a group's chats (archived ones never count), or undefined for a group with none. */
export function lastActivity(project: NavProject): number | undefined {
  let last: number | undefined;
  for (const c of project.chats) {
    if (c.archived || c.updatedAt === undefined) continue;
    if (last === undefined || c.updatedAt > last) last = c.updatedAt;
  }
  return last;
}

export interface ScopeGroupsInput {
  filter: NavFilter;
  query: string;
  openKeys: ReadonlySet<string>;
  now: number;
  /** Chats on screen or open: a project holding one is never "quiet". */
  keepKeys: ReadonlySet<string>;
  /** Agent slugs whose wake-ups are paused (GET /api/agents/wake-state). */
  pausedIds?: ReadonlySet<string>;
  /** Workspace ids marked private. */
  privateIds?: ReadonlySet<string>;
  /** Workspace ids hidden from the panel (the workspace record's `hidden` flag). Absent = none hidden. */
  hiddenIds?: ReadonlySet<string>;
}

/**
 * The groups of the Agents and Workspaces tabs: the shared filter and search of nav-model
 * (`filterProjects`) plus the tab's chips. A group whose NAME matches the search stays
 * with all its chats even when it has none; a chip that is about chats (Needs me, harness,
 * Running) drops a group left with no such chat. A HIDDEN workspace is listed only under the
 * Hidden chip -- not by default and not by a search -- and that chip lists nothing else.
 */
export function scopeGroups(projects: NavProject[], chips: ScopeChips, input: ScopeGroupsInput): NavProject[] {
  const query = input.query.trim();
  const rowChips: ScopeChips = { ...NO_CHIPS, needs: chips.needs, harness: chips.harness };
  const aboutChats = chips.needs || chips.harness !== null || chips.state === 'running';
  const result: NavProject[] = [];
  for (const project of projects) {
    const hidden = input.hiddenIds?.has(project.id) ?? false;
    if (chips.state === 'hidden' ? !hidden : hidden) continue;
    if (chips.state === 'paused' && !input.pausedIds?.has(project.id)) continue;
    if (chips.state === 'private' && !input.privateIds?.has(project.id)) continue;
    if (chips.state === 'quiet' && !isQuietProject(project, input.now, input.keepKeys)) continue;
    if (chips.recency && !inRecency(lastActivity(project), chips.recency, input.now)) continue;
    const nameHit = query !== '' && matchProjectName(query, project.name);
    const kept = filterProjects([project], input.filter, nameHit ? '' : input.query, input.openKeys)[0];
    if (!kept) continue;
    const chats = chipChats(kept.chats, rowChips, input.now).filter((c) => chips.state !== 'running' || c.state === 'running');
    if (aboutChats && chats.length === 0) continue;
    result.push({ ...project, chats });
  }
  return result;
}

/**
 * The workspaces a chat row may move to ("Move to workspace"): every OTHER workspace, and only for
 * a workspace chat. General and agent chats (both carry the General project id) live in a different
 * store with a different id shape, so the server refuses them; a terminal row is not a chat.
 */
export function moveTargetsOf(chat: NavChat, projects: readonly NavProject[]): { id: string; name: string }[] {
  if (chat.harness === 'terminal') return [];
  if (projects.find((p) => p.id === chat.projectId)?.kind !== 'workspace') return [];
  return projects.filter((p) => p.kind === 'workspace' && p.id !== chat.projectId).map((p) => ({ id: p.id, name: p.name }));
}

/** The pinned projects first, each part in the order it came in (a stable partition). No ids = unchanged. */
export function pinnedFirst(projects: NavProject[], pinnedIds: ReadonlySet<string> | undefined): NavProject[] {
  if (!pinnedIds || pinnedIds.size === 0) return projects;
  return [...projects.filter((p) => pinnedIds.has(p.id)), ...projects.filter((p) => !pinnedIds.has(p.id))];
}

/**
 * The Rooms tab's list: title search plus Open / Closed and recency (by the day the room opened). A room has
 * no unread state, so Needs me shows none. An ARCHIVED room is listed only under the Archived chip.
 */
export function scopeRooms(rooms: RoomSummary[], query: string, chips: ScopeChips, now: number): RoomSummary[] {
  if (chips.needs) return [];
  const q = query.trim().toLowerCase();
  return rooms.filter((r) => {
    if (q && !r.title.toLowerCase().includes(q)) return false;
    if (chips.state === 'archived' ? !r.archived : r.archived) return false;
    if (chips.state && chips.state !== 'archived' && r.status !== chips.state) return false;
    if (chips.recency && !inRecency(Date.parse(r.opened), chips.recency, now)) return false;
    return true;
  });
}

/** Arrow-key movement along the tab row (wrapping), Home and End; null for any other key. */
export function nextScope(current: NavScope, key: string, scopes: readonly NavScope[] = NAV_SCOPES.map((s) => s.key)): NavScope | null {
  const i = scopes.indexOf(current);
  if (key === 'Home') return scopes[0];
  if (key === 'End') return scopes[scopes.length - 1];
  if (key === 'ArrowRight') return scopes[(i + 1) % scopes.length];
  if (key === 'ArrowLeft') return scopes[(i - 1 + scopes.length) % scopes.length];
  return null;
}
