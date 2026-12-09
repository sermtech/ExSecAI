import { describe, it, expect } from 'vitest';
import { allPages } from './nav-groups';
import {
  DEFAULT_HIDDEN_PAGES, DEFAULT_SIDEBAR_LAYOUT, MORE_ONLY_PAGES, SIDEBAR_PAGES,
  normalizeSidebarLayout, resolveSidebar, workspacesShown, menuLimit,
  moveToGrid, moveToMenu, moveInMenu, hidePage, showPage, resetSidebar, setWorkspaces, setSplit,
  type SidebarState,
} from './sidebar-layout';
// The server's own default, imported rather than restated: Reset writes the
// client's copy, so the two must not drift.
// @ts-expect-error -- untyped server module, imported for comparison only
import { DEFAULT_SETTINGS } from '../../../../core/default-settings.js';

const tos = (pages: { to: string }[]) => pages.map((p) => p.to);
const base = (): SidebarState => ({ layout: normalizeSidebarLayout(null), hidden: [...DEFAULT_HIDDEN_PAGES] });

describe('defaults', () => {
  it('the default menu is the six daily pages, workspaces shown, 8 of them, default split', () => {
    expect(DEFAULT_SIDEBAR_LAYOUT.menu).toEqual(['/', '/tasks', '/projects', '/schedule', '/automations', '/ralph-loops']);
    expect(DEFAULT_SIDEBAR_LAYOUT.workspaces).toEqual({ show: true, max: 8, split: null });
  });

  it('the client default hidden list equals the server default', () => {
    expect([...DEFAULT_HIDDEN_PAGES]).toEqual(DEFAULT_SETTINGS.hidden_pages);
  });

  it('every page is a menu row or tile, the Workspaces pane, the Settings gear or More-only -- nothing falls through', () => {
    const placed = new Set([...tos(SIDEBAR_PAGES), '/workspaces', '/settings', ...MORE_ONLY_PAGES]);
    expect(allPages.filter((p) => !placed.has(p.to))).toEqual([]);
    expect(tos(SIDEBAR_PAGES)).not.toContain('/workspaces');
    expect(tos(SIDEBAR_PAGES)).not.toContain('/settings');
    expect([...MORE_ONLY_PAGES]).toEqual(['/workflows', '/voice-diagnostics']);
  });
});

describe('normalizeSidebarLayout (absent, null and malformed all mean a usable layout)', () => {
  it('absent or null is the default', () => {
    expect(normalizeSidebarLayout(undefined)).toEqual(DEFAULT_SIDEBAR_LAYOUT);
    expect(normalizeSidebarLayout(null)).toEqual(DEFAULT_SIDEBAR_LAYOUT);
  });

  it('drops unknown, More-only, pane and duplicate routes, and keeps Home first', () => {
    const got = normalizeSidebarLayout({
      menu: ['/memory', '/nope', '/workflows', '/workspaces', '/settings', '/memory', '/'],
      workspaces: { show: false, max: 5, split: 0.4 },
    });
    expect(got.menu).toEqual(['/', '/memory']);
    expect(got.workspaces).toEqual({ show: false, max: 5, split: 0.4 });
  });

  it('clamps max to 3..15 and split to 0.05..0.95', () => {
    expect(normalizeSidebarLayout({ menu: ['/'], workspaces: { show: true, max: 99, split: 2 } }).workspaces).toEqual({ show: true, max: 15, split: 0.95 });
    expect(normalizeSidebarLayout({ menu: ['/'], workspaces: { show: true, max: 1, split: 0 } }).workspaces).toEqual({ show: true, max: 3, split: 0.05 });
  });
});

describe('resolveSidebar', () => {
  it('default: six menu rows, then every other visible page as a tile, in allPages order', () => {
    const { menu, grid } = resolveSidebar(base());
    expect(tos(menu)).toEqual(['/', '/tasks', '/projects', '/schedule', '/automations', '/ralph-loops']);
    expect(tos(grid)).toEqual(['/bench', '/flows', '/councils', '/memory', '/prompts', '/captures', '/youtube', '/ide', '/files', '/live-assist']);
  });

  it('a hidden page appears nowhere, even if it is still listed in the menu', () => {
    const s = base();
    s.hidden = ['/tasks', '/memory'];
    const { menu, grid } = resolveSidebar(s);
    expect(tos(menu)).not.toContain('/tasks');
    expect(tos(grid)).not.toContain('/memory');
  });

  it('Home cannot be hidden', () => {
    const s = base();
    s.hidden = ['/'];
    expect(tos(resolveSidebar(s).menu)[0]).toBe('/');
  });

  it('workspaces show only when switched on AND the Workspaces page is not hidden', () => {
    const s = base();
    expect(workspacesShown(s)).toBe(true);
    expect(workspacesShown(setWorkspaces(s, { show: false }))).toBe(false);
    expect(workspacesShown({ ...s, hidden: [...s.hidden, '/workspaces'] })).toBe(false);
  });
});

describe('operations (pure; each returns the next state)', () => {
  it('moveToGrid and moveToMenu move a page between the lists; a moved-in page goes last', () => {
    const s1 = moveToGrid(base(), '/tasks');
    expect(tos(resolveSidebar(s1).menu)).not.toContain('/tasks');
    expect(tos(resolveSidebar(s1).grid)).toContain('/tasks');
    const s2 = moveToMenu(s1, '/memory');
    expect(tos(resolveSidebar(s2).menu).at(-1)).toBe('/memory');
  });

  it('Home never leaves the first menu row', () => {
    expect(moveToGrid(base(), '/')).toEqual(base());
    expect(tos(resolveSidebar(moveInMenu(base(), '/tasks', -1)).menu)[0]).toBe('/');
    expect(moveInMenu(base(), '/', 1)).toEqual(base());
  });

  it('moveInMenu swaps with the neighbour and stops at the ends', () => {
    const s = moveInMenu(base(), '/projects', -1);
    expect(tos(resolveSidebar(s).menu).slice(0, 3)).toEqual(['/', '/projects', '/tasks']);
    expect(moveInMenu(base(), '/ralph-loops', 1)).toEqual(base());
  });

  it('hidePage removes the page from the menu too, and showPage brings it back in the grid', () => {
    const hid = hidePage(base(), '/tasks');
    expect(hid.hidden).toContain('/tasks');
    expect(hid.layout.menu).not.toContain('/tasks');
    const shown = showPage(hid, '/tasks');
    expect(shown.hidden).not.toContain('/tasks');
    expect(tos(resolveSidebar(shown).grid)).toContain('/tasks');
  });

  it('protected pages cannot be hidden', () => {
    expect(hidePage(base(), '/')).toEqual(base());
    expect(hidePage(base(), '/settings')).toEqual(base());
  });

  it('resetSidebar restores the default menu, workspaces and hidden list', () => {
    const messy = setSplit(setWorkspaces(hidePage(moveToGrid(base(), '/tasks'), '/memory'), { show: false, max: 4 }), 0.3);
    expect(resetSidebar()).toEqual(base());
    expect(resetSidebar()).not.toEqual(messy);
  });

  it('setWorkspaces keeps the saved split when workspaces are turned off', () => {
    const s = setWorkspaces(setSplit(base(), 0.4), { show: false });
    expect(s.layout.workspaces).toEqual({ show: false, max: 8, split: 0.4 });
  });

  it('operations never mutate their input', () => {
    const s = base();
    const frozen = JSON.stringify(s);
    moveToGrid(s, '/tasks'); moveToMenu(s, '/memory'); hidePage(s, '/tasks'); showPage(s, '/agents');
    moveInMenu(s, '/projects', -1); setWorkspaces(s, { max: 3 }); setSplit(s, 0.5);
    expect(JSON.stringify(s)).toBe(frozen);
  });
});

describe('menuLimit (what fits at this window height)', () => {
  it('fits more rows with workspaces off, and at least one row always', () => {
    expect(menuLimit(900, false)).toBeGreaterThan(menuLimit(900, true));
    expect(menuLimit(768, true)).toBeLessThan(menuLimit(900, true));
    expect(menuLimit(200, true)).toBe(1);
  });

  it('matches the approved mock (sidebar.html limit()) at 900 and 800 tall with workspaces shown', () => {
    expect([menuLimit(900, true), menuLimit(800, true)]).toEqual([13, 10]);
  });
});
