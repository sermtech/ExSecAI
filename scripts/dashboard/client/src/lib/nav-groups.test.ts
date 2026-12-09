import { describe, it, expect } from 'vitest';
import { navGroups, allPages, filterNavGroups, HIDEABLE_PAGES, PROTECTED_PAGES, MORE_SECTIONS, PHONE_TAB_PATHS, visibleNav, onPhonePageTab, isMorePage } from './nav-groups';
import { SIDEBAR_PAGES, MORE_ONLY_PAGES } from './sidebar-layout';

const paths = (groups: typeof navGroups) => groups.flatMap(g => g.items.map(i => i.to));

describe('filterNavGroups', () => {
  it('returns every page when nothing is hidden', () => {
    const out = filterNavGroups(navGroups, []);
    expect(paths(out)).toEqual(paths(navGroups));
  });

  it('drops hidden pages from the sidebar groups', () => {
    const out = filterNavGroups(navGroups, ['/analytics', '/agents', '/skills']);
    const p = paths(out);
    expect(p).not.toContain('/analytics');
    expect(p).not.toContain('/agents');
    expect(p).not.toContain('/skills');
    // untouched pages remain
    expect(p).toContain('/tasks');
    expect(p).toContain('/automations');
  });

  it('never hides protected pages even if they are listed', () => {
    const out = filterNavGroups(navGroups, ['/', '/settings', '/tasks']);
    const p = paths(out);
    expect(p).toContain('/');
    expect(p).toContain('/settings');
    expect(p).not.toContain('/tasks');
  });

  it('drops groups that become empty after filtering', () => {
    // The Settings group holds only '/settings' (protected) so it always stays;
    // hiding every item of a non-protected group removes that group entirely.
    const out = filterNavGroups(navGroups, ['/ralph-loops', '/automations', '/councils']);
    expect(out.some(g => g.items.length === 0)).toBe(false);
    expect(paths(out)).not.toContain('/automations');
  });

  it('exposes the protected set as / and /settings', () => {
    expect([...PROTECTED_PAGES].sort()).toEqual(['/', '/settings']);
  });
});

describe('the flow surfaces have ONE door', () => {
  /**
   * `/automations` and `/workflows` sat adjacent in the sidebar, rendering the
   * same engine through two words, and the owner could not tell which was
   * which. `/automations` already lists BOTH -- it fetches `useAutomations()`
   * and `useWorkflows()` -- so it is the index, and `/workflows` is the
   * workspace you open FROM it.
   *
   * The ROUTE stays. A deep link, a bookmark and every in-app link to
   * `/workflows/:id` keep working; what goes is the second sidebar entry.
   */
  it('lists /automations in the sidebar and not /workflows', () => {
    const p = paths(navGroups);
    expect(p).toContain('/automations');
    expect(p).not.toContain('/workflows');
  });

  /**
   * LEAVING THE SIDEBAR IS NOT LEAVING THE APP, and `allPages` is read for two
   * things that have nothing to do with the sidebar: `Layout.tsx` looks up the
   * HEADER TITLE by `location.pathname`, and `CommandPalette.tsx` builds its
   * jump list from it. Dropping `/workflows` out of both would blank the header
   * on that page and delete the only keyboard route to it -- the visual
   * duplicate is what the owner could not tell apart, not a palette entry.
   */
  it('still knows /workflows, so the header has a title and the palette can reach it', () => {
    const page = allPages.find(p => p.to === '/workflows');
    expect(page?.label).toBe('Workflows');
  });

  /**
   * The calm shell lists /workflows in More (sidebar and /more) and the palette,
   * and the hide setting applies to all three, so it is hideable like any other
   * More page (SHELL-19). It is still not a SECOND sidebar door: navGroups above
   * does not list it.
   */
  it('offers /workflows as hideable now that More lists it', () => {
    expect(HIDEABLE_PAGES.map(p => p.to)).toContain('/workflows');
    expect(HIDEABLE_PAGES.map(p => p.to)).toContain('/automations');
  });
});

describe('calm shell navigation (2026-10-27)', () => {
  it('every page the app knows is reachable on desktop (menu + grid, Workspaces pane, Settings gear, More-only) and on a phone (tabs + More)', () => {
    const inMore = MORE_SECTIONS.flatMap(s => s.items).flatMap(i => (i.kind === 'page' ? [i.to] : []));
    // The desktop sidebar has no "More" (owner, mock round 2): a page is a menu
    // row or a grid tile (SIDEBAR_PAGES), the Workspaces pane, the Settings gear,
    // or More-only -- and a More-only page must still be in the palette's list.
    const desktop = new Set([...SIDEBAR_PAGES.map(p => p.to), '/workspaces', '/settings', ...MORE_ONLY_PAGES]);
    const phone = new Set([...PHONE_TAB_PATHS, ...inMore]);
    for (const page of allPages) {
      expect(desktop.has(page.to), `desktop cannot reach ${page.to}`).toBe(true);
      expect(phone.has(page.to), `phone cannot reach ${page.to}`).toBe(true);
    }
    for (const to of MORE_ONLY_PAGES) {
      expect(allPages.map(p => p.to), `${to} is More-only but not in the palette`).toContain(to);
      expect(inMore, `${to} is More-only but not in More`).toContain(to);
    }
  });

  it('lists Workflows and Voice diagnostics in More and the palette (were unlisted)', () => {
    const inMore = MORE_SECTIONS.flatMap(s => s.items).flatMap(i => (i.kind === 'page' ? [i.to] : []));
    expect(inMore).toContain('/workflows');
    expect(inMore).toContain('/voice-diagnostics');
    expect(allPages.map(p => p.to)).toContain('/voice-diagnostics');
  });

  it('applies the hidden-pages setting to More, never to protected pages', () => {
    const v = visibleNav(['/schedule', '/youtube', '/settings']);
    expect(Object.keys(v)).toEqual(['more']);
    const more = v.more.flatMap(s => s.items).flatMap(i => (i.kind === 'page' ? [i.to] : []));
    expect(more).not.toContain('/schedule');
    expect(more).not.toContain('/youtube');
    expect(more).toContain('/settings');
    expect(v.more.some(s => s.items.length === 0)).toBe(false);
  });

  it('every listed page but Home and Settings is hideable, /voice-diagnostics included (SHELL-19)', () => {
    expect(HIDEABLE_PAGES.map(p => p.to)).toContain('/voice-diagnostics');
    expect(HIDEABLE_PAGES.map(p => p.to).sort()).toEqual(allPages.map(p => p.to).filter(to => !PROTECTED_PAGES.has(to)).sort());
  });

  it('hiding /workflows removes it from More', () => {
    const more = visibleNav(['/workflows']).more.flatMap(s => s.items).flatMap(i => (i.kind === 'page' ? [i.to] : []));
    expect(more).not.toContain('/workflows');
  });
});

describe('onPhonePageTab', () => {
  it('is true for the page tabs and their nested routes, false for More destinations', () => {
    expect(onPhonePageTab('/')).toBe(true);
    expect(onPhonePageTab('/tasks/abc')).toBe(true);
    expect(onPhonePageTab('/live-assist')).toBe(true);
    expect(onPhonePageTab('/councils')).toBe(false);
    expect(onPhonePageTab('/more')).toBe(false);
    expect(onPhonePageTab('/tasksx')).toBe(false);
  });
});

describe('isMorePage', () => {
  it('is every page reached through More: not a tab page, not the list itself', () => {
    expect(isMorePage('/memory')).toBe(true);
    expect(isMorePage('/workflows/abc')).toBe(true);
    expect(isMorePage('/more')).toBe(false);
    expect(isMorePage('/')).toBe(false);
    expect(isMorePage('/tasks/abc')).toBe(false);
    expect(isMorePage('/live-assist')).toBe(false);
  });
});
