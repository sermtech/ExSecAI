import { describe, it, expect } from 'vitest';
import type { NavChat, NavProject } from './types';
import type { RoomSummary } from '../../../lib/types';
import {
  NAV_SCOPES, STATE_CHIPS, NO_CHIPS, DAY_MS, chipChats, scopeGroups, scopeRooms, recencyBucket, activeChipCount, nextScope,
} from './scope-model';

const NOW = 100 * DAY_MS;
const chat = (o: Partial<NavChat> & Pick<NavChat, 'key'>): NavChat => ({
  chatId: o.key, projectId: 'p', title: o.key, harness: 'pi', state: 'idle', updatedAt: NOW - 1000, ...o,
});
const project = (o: Partial<NavProject> & Pick<NavProject, 'id'>): NavProject => ({ name: o.id, kind: 'workspace', chats: [], ...o });
const room = (o: Partial<RoomSummary>): RoomSummary => ({
  slug: 'r', title: 'Room', owner: 'o', participants: [], mode: 'normal', status: 'open', opened: '1970-01-01', ...o,
});

describe('scope tables', () => {
  it('has the four scopes in the mock order', () => {
    expect(NAV_SCOPES.map((s) => s.key)).toEqual(['chats', 'agents', 'rooms', 'workspaces']);
  });
  it('lists the state chips of each scope as briefed', () => {
    const labels = (k: keyof typeof STATE_CHIPS) => STATE_CHIPS[k].map((c) => c.label);
    expect(labels('chats')).toEqual(['Running', 'Pinned', 'Archived']);
    expect(labels('agents')).toEqual(['Running', 'Paused']);
    expect(labels('rooms')).toEqual(['Open', 'Closed', 'Archived']);
    expect(labels('workspaces')).toEqual(['Quiet 7d', 'Private', 'Hidden']);
  });
  it('nextScope wraps around and Home/End jump', () => {
    expect(nextScope('chats', 'ArrowRight')).toBe('agents');
    expect(nextScope('workspaces', 'ArrowRight')).toBe('chats');
    expect(nextScope('chats', 'ArrowLeft')).toBe('workspaces');
    expect(nextScope('agents', 'End')).toBe('workspaces');
    expect(nextScope('agents', 'Home')).toBe('chats');
    expect(nextScope('agents', 'x')).toBeNull();
    expect(nextScope('agents', 'ArrowRight', ['chats', 'agents', 'workspaces'])).toBe('workspaces');
  });
});

describe('chipChats', () => {
  const chats = [
    chat({ key: 'a', state: 'unread' }),
    chat({ key: 'b', harness: 'claude-code', updatedAt: NOW - 3 * DAY_MS }),
    chat({ key: 'c', updatedAt: NOW - 20 * DAY_MS }),
    chat({ key: 'd', state: 'unread', archived: true }),
    chat({ key: 't', harness: 'terminal', updatedAt: undefined }),
  ];
  const keys = (cs: NavChat[]) => cs.map((c) => c.key);
  it('Needs me keeps unread chats, never an archived one', () => {
    expect(keys(chipChats(chats, { ...NO_CHIPS, needs: true }, NOW))).toEqual(['a']);
  });
  it('harness keeps one harness', () => {
    expect(keys(chipChats(chats, { ...NO_CHIPS, harness: 'claude-code' }, NOW))).toEqual(['b']);
  });
  it('recency: today, this week, quiet 7d', () => {
    expect(keys(chipChats(chats, { ...NO_CHIPS, recency: 'today' }, NOW))).toEqual(['a', 'd']);
    expect(keys(chipChats(chats, { ...NO_CHIPS, recency: 'week' }, NOW))).toEqual(['a', 'b', 'd']);
    expect(keys(chipChats(chats, { ...NO_CHIPS, recency: 'quiet' }, NOW))).toEqual(['c']);
  });
  it('no chips keeps everything', () => {
    expect(chipChats(chats, NO_CHIPS, NOW)).toHaveLength(5);
  });
});

describe('recencyBucket', () => {
  it('names Today / This week / Earlier', () => {
    expect(recencyBucket(NOW - 1000, NOW)).toBe('Today');
    expect(recencyBucket(NOW - 2 * DAY_MS, NOW)).toBe('This week');
    expect(recencyBucket(NOW - 9 * DAY_MS, NOW)).toBe('Earlier');
    expect(recencyBucket(undefined, NOW)).toBe('Earlier');
  });
});

describe('scopeGroups', () => {
  const base = { filter: 'all' as const, query: '', openKeys: new Set<string>(), now: NOW, keepKeys: new Set<string>() };
  const builder = project({ id: 'builder', name: 'Builder', kind: 'agent', chats: [chat({ key: 'b1', state: 'unread' })] });
  const writer = project({ id: 'writer', name: 'Writer', kind: 'agent', chats: [] });
  const ws = project({ id: 'w1', name: 'Alpha', chats: [chat({ key: 'w1a', updatedAt: NOW - 30 * DAY_MS })] });
  const ids = (ps: NavProject[]) => ps.map((p) => p.id);

  it('unnarrowed keeps every group, even one with no chats', () => {
    expect(ids(scopeGroups([builder, writer], NO_CHIPS, base))).toEqual(['builder', 'writer']);
  });
  it('a query that names an agent keeps it even with no chats', () => {
    expect(ids(scopeGroups([builder, writer], NO_CHIPS, { ...base, query: 'writ' }))).toEqual(['writer']);
  });
  it('Needs me drops groups with nothing unread', () => {
    expect(ids(scopeGroups([builder, writer], { ...NO_CHIPS, needs: true }, base))).toEqual(['builder']);
  });
  it('Running keeps groups with a running chat', () => {
    const runner = project({ id: 'runner', name: 'Runner', kind: 'agent', chats: [chat({ key: 'r1', state: 'running' })] });
    expect(ids(scopeGroups([builder, runner], { ...NO_CHIPS, state: 'running' }, base))).toEqual(['runner']);
  });
  it('Paused keeps only the paused ids', () => {
    expect(ids(scopeGroups([builder, writer], { ...NO_CHIPS, state: 'paused' }, { ...base, pausedIds: new Set(['writer']) }))).toEqual(['writer']);
  });
  it('Quiet 7d keeps only quiet workspaces; Private only private ones', () => {
    const fresh = project({ id: 'w2', name: 'Beta', chats: [chat({ key: 'w2a' })] });
    expect(ids(scopeGroups([ws, fresh], { ...NO_CHIPS, state: 'quiet' }, base))).toEqual(['w1']);
    expect(ids(scopeGroups([ws, fresh], { ...NO_CHIPS, state: 'private' }, { ...base, privateIds: new Set(['w2']) }))).toEqual(['w2']);
  });
  it('recency works on the group last activity', () => {
    expect(ids(scopeGroups([ws, builder], { ...NO_CHIPS, recency: 'quiet' }, base))).toEqual(['w1']);
  });
});

describe('scopeRooms', () => {
  const rooms = [
    room({ slug: 'a', title: 'Budget talk', opened: '1970-04-10' }),
    room({ slug: 'b', title: 'Old budget', status: 'closed', opened: '1970-01-01' }),
  ];
  const slugs = (rs: RoomSummary[]) => rs.map((r) => r.slug);
  const now = Date.parse('1970-04-10T12:00:00Z');
  it('narrows by title, case-insensitively', () => {
    expect(slugs(scopeRooms(rooms, 'BUDGET', NO_CHIPS, now))).toEqual(['a', 'b']);
    expect(slugs(scopeRooms(rooms, 'old', NO_CHIPS, now))).toEqual(['b']);
  });
  it('Open and Closed chips', () => {
    expect(slugs(scopeRooms(rooms, '', { ...NO_CHIPS, state: 'closed' }, now))).toEqual(['b']);
    expect(slugs(scopeRooms(rooms, '', { ...NO_CHIPS, state: 'open' }, now))).toEqual(['a']);
  });
  it('Needs me shows no room (a room has no unread state)', () => {
    expect(scopeRooms(rooms, '', { ...NO_CHIPS, needs: true }, now)).toEqual([]);
  });
  it('recency by the opened date', () => {
    expect(slugs(scopeRooms(rooms, '', { ...NO_CHIPS, recency: 'week' }, now))).toEqual(['a']);
  });
});

describe('activeChipCount', () => {
  it('counts the harness and recency chips (the ones behind the sliders)', () => {
    expect(activeChipCount(NO_CHIPS)).toBe(0);
    expect(activeChipCount({ ...NO_CHIPS, needs: true, state: 'running', harness: 'pi', recency: 'today' })).toBe(2);
  });
});
