/**
 * Phase 4 list rules of the scope tabs: an archived room and a hidden workspace leave their tab
 * and come back under their own chip; a pinned workspace sorts first. A room or workspace record
 * with no flag (every record from before the flags) is not archived, not hidden, not pinned.
 */
import { describe, it, expect } from 'vitest';
import { NO_CHIPS, STATE_CHIPS, moveTargetsOf, pinnedFirst, scopeGroups, scopeRooms, type ScopeChips } from './scope-model';
import type { NavChat } from './types';
import type { NavProject } from './types';
import type { RoomSummary } from '../../../lib/types';

const NOW = Date.parse('2026-11-18T12:00:00Z');
const room = (slug: string, over: Partial<RoomSummary> = {}): RoomSummary => ({
  slug, title: slug, owner: 'owner', participants: ['money'], mode: 'normal', status: 'open', opened: '2026-11-18', ...over,
});
const ws = (id: string): NavProject => ({ id, name: id, kind: 'workspace', chats: [] });
const chips = (over: Partial<ScopeChips> = {}): ScopeChips => ({ ...NO_CHIPS, ...over });
const input = (over: object = {}) => ({ filter: 'all' as const, query: '', openKeys: new Set<string>(), now: NOW, keepKeys: new Set<string>(), ...over });

describe('rooms: Archived chip', () => {
  const rooms = [room('open'), room('closed', { status: 'closed' }), room('old', { status: 'closed', archived: true })];

  it('the Rooms tab offers an Archived chip, and the Workspaces tab a Hidden chip', () => {
    expect(STATE_CHIPS.rooms.map((c) => c.key)).toEqual(['open', 'closed', 'archived']);
    expect(STATE_CHIPS.workspaces.map((c) => c.key)).toEqual(['quiet', 'private', 'hidden']);
  });

  it('an archived room is not listed without the chip, nor under Closed, nor by a title search', () => {
    expect(scopeRooms(rooms, '', chips(), NOW).map((r) => r.slug)).toEqual(['open', 'closed']);
    expect(scopeRooms(rooms, '', chips({ state: 'closed' }), NOW).map((r) => r.slug)).toEqual(['closed']);
    expect(scopeRooms(rooms, 'old', chips(), NOW)).toEqual([]);
  });

  it('the Archived chip lists only the archived rooms', () => {
    expect(scopeRooms(rooms, '', chips({ state: 'archived' }), NOW).map((r) => r.slug)).toEqual(['old']);
    expect(scopeRooms(rooms, 'ol', chips({ state: 'archived' }), NOW).map((r) => r.slug)).toEqual(['old']);
  });
});

describe('workspaces: Hidden chip and pinned first', () => {
  const list = [ws('a'), ws('b'), ws('c')];

  it('a hidden workspace leaves the list; the Hidden chip lists only the hidden ones', () => {
    const hiddenIds = new Set(['b']);
    expect(scopeGroups(list, chips(), input({ hiddenIds })).map((p) => p.id)).toEqual(['a', 'c']);
    expect(scopeGroups(list, chips({ state: 'hidden' }), input({ hiddenIds })).map((p) => p.id)).toEqual(['b']);
    // A search by its name does not bring it back: the chip is the one way in.
    expect(scopeGroups(list, chips(), input({ hiddenIds, query: 'b' })).map((p) => p.id)).toEqual([]);
  });

  it('no hiddenIds (the Agents tab, or flags not loaded yet) hides nothing', () => {
    expect(scopeGroups(list, chips(), input()).map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(scopeGroups(list, chips({ state: 'hidden' }), input()).map((p) => p.id)).toEqual([]);
  });

  it('pinnedFirst moves the pinned workspaces to the top and keeps the order within each part', () => {
    expect(pinnedFirst(list, new Set(['c'])).map((p) => p.id)).toEqual(['c', 'a', 'b']);
    expect(pinnedFirst(list, new Set(['c', 'b'])).map((p) => p.id)).toEqual(['b', 'c', 'a']);
    expect(pinnedFirst(list, new Set())).toEqual(list);
    expect(pinnedFirst(list, undefined)).toEqual(list);
  });
});

describe('moveTargetsOf: where a chat row may move', () => {
  const chat = (projectId: string, over: Partial<NavChat> = {}): NavChat => ({ key: projectId + '/c1', projectId, chatId: 'c1', title: 'T', harness: 'pi', state: 'idle', ...over });
  const projects: NavProject[] = [
    { id: 'general', name: 'General', kind: 'general', chats: [] },
    { id: 'ministry', name: 'Ministry', kind: 'agent', chats: [] },
    ws('a'), ws('b'), ws('c'),
  ];

  it('a workspace chat may move to every OTHER workspace -- never General, never an agent', () => {
    expect(moveTargetsOf(chat('a'), projects)).toEqual([{ id: 'b', name: 'b' }, { id: 'c', name: 'c' }]);
  });

  it('a General chat and an agent chat (both carry the General project id) have nowhere to move', () => {
    expect(moveTargetsOf(chat('general'), projects)).toEqual([]);
  });

  it('a terminal row is not a chat; a chat of an unknown project has no targets', () => {
    expect(moveTargetsOf(chat('a', { harness: 'terminal' }), projects)).toEqual([]);
    expect(moveTargetsOf(chat('gone'), projects)).toEqual([]);
  });

  it('with one workspace there is nothing to offer', () => {
    expect(moveTargetsOf(chat('a'), [ws('a')])).toEqual([]);
  });
});
