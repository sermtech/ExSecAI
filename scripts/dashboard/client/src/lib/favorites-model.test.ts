import { describe, it, expect } from 'vitest';
import {
  ALL_TAB, GROUP_MAX, groupsOf, isInAppRoute, hotkeyFor, normalizeUrlInput, reorderWithin, slotForKey, suggestPageLabel, visibleFavorites,
} from './favorites-model';
import type { Favorite } from './types/favorite';

const fav = (id: string, over: Partial<Favorite> = {}): Favorite => ({
  id, type: 'file', ref: `MEMORY/${id}.md`, label: id, order: 0, addedAt: 1, ...over,
});

describe('hotkey slots', () => {
  it('maps the first ten positions to 1-9 then 0, and nothing after', () => {
    expect([0, 8, 9, 10].map(hotkeyFor)).toEqual(['1', '9', '0', null]);
  });
  it('is the inverse for slot keys and -1 otherwise', () => {
    expect(['1', '0', 'a'].map(slotForKey)).toEqual([0, 9, -1]);
  });
});

describe('groups and tabs', () => {
  const list = [fav('a', { group: 'Church' }), fav('b'), fav('c', { group: 'Notes' }), fav('d', { group: 'Church' })];

  it('lists distinct groups in first-appearance order', () => {
    expect(groupsOf(list)).toEqual(['Church', 'Notes']);
  });
  it('All shows ungrouped favorites; a group tab shows only its members', () => {
    expect(visibleFavorites(list, ALL_TAB, '').map((f) => f.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(visibleFavorites(list, 'Church', '').map((f) => f.id)).toEqual(['a', 'd']);
  });
  it('search matches the group name too', () => {
    expect(visibleFavorites(list, ALL_TAB, 'notes').map((f) => f.id)).toEqual(['c']);
  });
});

describe('reorderWithin', () => {
  const list = [fav('a'), fav('x'), fav('b'), fav('y'), fav('c')];

  it('moves inside a filtered view without moving items outside it', () => {
    // Visible: a, b, c (x and y belong to another tab). Move c to the top.
    expect(reorderWithin(list, ['a', 'b', 'c'], 2, 0)).toEqual(['c', 'x', 'a', 'y', 'b']);
  });
  it('is a no-op for an out-of-range or same-place move', () => {
    const ids = list.map((f) => f.id);
    expect(reorderWithin(list, ['a', 'b'], 0, 0)).toEqual(ids);
    expect(reorderWithin(list, ['a', 'b'], 0, 5)).toEqual(ids);
  });
});

describe('suggestPageLabel', () => {
  const pages = [{ to: '/', label: 'Dashboard' }, { to: '/workspaces', label: 'Workspaces' }, { to: '/schedule', label: 'Schedule' }];
  it('uses the nav name for a nav page and parent + tail for a nested route', () => {
    expect(suggestPageLabel('/schedule', pages)).toBe('Schedule');
    expect(suggestPageLabel('/workspaces/church%20work', pages)).toBe('Workspaces: church work');
  });
  it('never treats the root page as everyone\'s parent', () => {
    expect(suggestPageLabel('/unknown/thing', pages)).toBe('thing');
  });
});

describe('normalizeUrlInput', () => {
  it('adds https:// to a bare host and leaves a scheme alone', () => {
    expect(normalizeUrlInput(' example.com/a ')).toBe('https://example.com/a');
    expect(normalizeUrlInput('http://x.org')).toBe('http://x.org');
    expect(normalizeUrlInput('javascript:alert(1)')).toBe('javascript:alert(1)');
  });
});

describe('isInAppRoute', () => {
  it('rejects refs a browser resolves off-origin', () => {
    for (const ref of ['/\\evil.com','/\t/evil.com', '/\n/evil.com', '//evil.com', 'https://evil.com', 'rel', '/a\x00b']) {
      expect(isInAppRoute(ref), JSON.stringify(ref)).toBe(false);
    }
  });
  it('accepts ordinary in-app paths, including an encoded double slash', () => {
    for (const ref of ['/', '/workspaces/abc?x=1', '/%2F%2Fevil.com']) {
      expect(isInAppRoute(ref), ref).toBe(true);
    }
  });
});

describe('group limit and safe labels', () => {
  it('GROUP_MAX matches the server cap of 40', () => {
    expect(GROUP_MAX).toBe(40);
  });
  it('suggestPageLabel keeps the raw segment when it is not valid percent-encoding', () => {
    expect(suggestPageLabel('/files/100%', [])).toBe('100%');
  });
});
