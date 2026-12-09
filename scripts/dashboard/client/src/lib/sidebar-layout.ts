/*
 * THE DESKTOP SIDEBAR'S LAYOUT (owner decisions D8, D9, D12, 2026-10-27; spec
 * docs/plans/2026-10-27-sidebar-chat-revision-plan.md, approved mock
 * docs/design/mockups/2026-10-27-calm-revisions/sidebar.html).
 *
 * Every page is in exactly one place: a MENU row (`layout.menu`, in order, Home
 * locked first), a GRID tile (every other visible page, in `allPages` order),
 * the Workspaces pane (`/workspaces`), the Settings gear (`/settings`), or
 * More-only (`MORE_ONLY_PAGES`: reachable from /more, the palette and in-page
 * links). `hidden_pages` stays the ONE hide list -- /more and the palette read
 * it too -- and a hidden page appears nowhere in the sidebar.
 *
 * Stored server-side as `sidebar_layout` (shape-checked by
 * routes/system/settings.js#validateSidebarLayout). The CLIENT owns the default
 * and the page list: absent or null means `DEFAULT_SIDEBAR_LAYOUT`, and
 * `normalizeSidebarLayout` drops routes this build does not know.
 *
 * Everything here is pure: the operations return the next state, so the
 * sidebar's context menu and Settings > Sidebar share one definition of every
 * move and Undo is just "write the previous state back".
 */
import { allPages, PROTECTED_PAGES, type NavPage } from './nav-groups';

export interface SidebarWorkspaces {
  show: boolean;
  /** How many workspaces the pane lists (3..15). */
  max: number;
  /** The Pages pane's share of the sidebar's middle (0.05..0.95); null = default. */
  split: number | null;
}

export interface SidebarLayout {
  /** Menu rows in order; Home is always first. */
  menu: string[];
  workspaces: SidebarWorkspaces;
}

/** The layout plus the one hide list -- what every operation reads and writes. */
export interface SidebarState {
  layout: SidebarLayout;
  hidden: string[];
}

export const DEFAULT_SIDEBAR_LAYOUT: SidebarLayout = Object.freeze({
  menu: ['/', '/tasks', '/projects', '/schedule', '/automations', '/ralph-loops'],
  workspaces: { show: true, max: 8, split: null },
}) as SidebarLayout;

/** Mirrors `scripts/core/default-settings.js` hidden_pages (drift test in sidebar-layout.test.ts). */
export const DEFAULT_HIDDEN_PAGES: readonly string[] = ['/analytics', '/agents', '/skills'];

/** Pages kept out of the sidebar on purpose (owner, mock round 2): /more, the palette and in-page links reach them. */
export const MORE_ONLY_PAGES: readonly string[] = ['/workflows', '/voice-diagnostics'];

/** Pages with a place of their own in the sidebar: the Workspaces pane and the Settings gear. */
const OWN_PLACE = new Set(['/workspaces', '/settings']);

/** Pages that can be a menu row or a grid tile, in `allPages` order (the grid's order). */
export const SIDEBAR_PAGES: NavPage[] = allPages.filter((p) => !OWN_PLACE.has(p.to) && !MORE_ONLY_PAGES.includes(p.to));
const SIDEBAR_SET = new Set(SIDEBAR_PAGES.map((p) => p.to));

export const WORKSPACES_MAX_MIN = 3;
export const WORKSPACES_MAX_MAX = 15;
export const SPLIT_MIN = 0.05;
export const SPLIT_MAX = 0.95;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A usable layout from whatever the server holds: absent, null, stale or hand-edited. */
export function normalizeSidebarLayout(raw: unknown): SidebarLayout {
  if (!raw || typeof raw !== 'object') return cloneLayout(DEFAULT_SIDEBAR_LAYOUT);
  const r = raw as { menu?: unknown; workspaces?: Partial<Record<keyof SidebarWorkspaces, unknown>> };
  const menu = ['/'];
  for (const to of Array.isArray(r.menu) ? r.menu : []) {
    if (typeof to === 'string' && SIDEBAR_SET.has(to) && !menu.includes(to)) menu.push(to);
  }
  const ws = r.workspaces && typeof r.workspaces === 'object' ? r.workspaces : {};
  const max = typeof ws.max === 'number' && Number.isFinite(ws.max) ? Math.round(ws.max) : DEFAULT_SIDEBAR_LAYOUT.workspaces.max;
  const split = typeof ws.split === 'number' && Number.isFinite(ws.split) ? clamp(ws.split, SPLIT_MIN, SPLIT_MAX) : null;
  return {
    menu,
    workspaces: { show: ws.show !== false, max: clamp(max, WORKSPACES_MAX_MIN, WORKSPACES_MAX_MAX), split },
  };
}

function cloneLayout(l: SidebarLayout): SidebarLayout {
  return { menu: [...l.menu], workspaces: { ...l.workspaces } };
}

const isHidden = (s: SidebarState, to: string) => !PROTECTED_PAGES.has(to) && s.hidden.includes(to);
const byRoute = new Map(allPages.map((p) => [p.to, p]));

/** The menu rows and grid tiles to render, hidden pages removed. */
export function resolveSidebar(s: SidebarState): { menu: NavPage[]; grid: NavPage[] } {
  const menu = s.layout.menu.filter((to) => !isHidden(s, to)).map((to) => byRoute.get(to)!).filter(Boolean);
  const grid = SIDEBAR_PAGES.filter((p) => !s.layout.menu.includes(p.to) && !isHidden(s, p.to));
  return { menu, grid };
}

/** The Workspaces pane (and its divider) shows when switched on and the Workspaces page is not hidden. */
export function workspacesShown(s: SidebarState): boolean {
  return s.layout.workspaces.show && !isHidden(s, '/workspaces');
}

/*
 * How many menu rows fit at a window height, from the approved mock's measured
 * geometry (sidebar.html `limit()`): the window minus the fixed top block and
 * footer, minus the Pages heading, one grid row and Customize, minus the
 * Workspaces pane's minimum when it shows; 34px per row. It only stops ADDING a
 * row (Move to menu is disabled at the limit); it never trims the saved menu.
 */
const ROW = 34;
const FIXED = 186 + 28 + 11 + 48 + 32 + 4;
const WORKSPACES_MIN = 15 + 28 + 110 - 28;
export function menuLimit(viewportHeight: number, workspacesOn: boolean): number {
  const room = viewportHeight - FIXED - (workspacesOn ? WORKSPACES_MIN : 0);
  return Math.max(1, Math.floor((room + 2) / ROW));
}

/* ---------- operations: pure, never mutate, return the next state ---------- */

const withLayout = (s: SidebarState, layout: SidebarLayout): SidebarState => ({ layout, hidden: [...s.hidden] });

export function moveToGrid(s: SidebarState, to: string): SidebarState {
  if (to === '/' || !s.layout.menu.includes(to)) return s;
  return withLayout(s, { ...cloneLayout(s.layout), menu: s.layout.menu.filter((x) => x !== to) });
}

export function moveToMenu(s: SidebarState, to: string): SidebarState {
  if (!SIDEBAR_SET.has(to) || s.layout.menu.includes(to)) return s;
  return withLayout(s, { ...cloneLayout(s.layout), menu: [...s.layout.menu, to] });
}

/** Move a menu row up (-1) or down (+1). Home stays first; the ends are no-ops. */
export function moveInMenu(s: SidebarState, to: string, delta: -1 | 1): SidebarState {
  const menu = [...s.layout.menu];
  const i = menu.indexOf(to);
  const j = i + delta;
  if (i <= 0 || j <= 0 || j >= menu.length) return s;
  [menu[i], menu[j]] = [menu[j], menu[i]];
  return withLayout(s, { ...cloneLayout(s.layout), menu });
}

/** Hide a page everywhere (sidebar, /more, palette). It leaves the menu, so Show brings it back in the grid. */
export function hidePage(s: SidebarState, to: string): SidebarState {
  if (PROTECTED_PAGES.has(to) || s.hidden.includes(to)) return s;
  return { layout: { ...cloneLayout(s.layout), menu: s.layout.menu.filter((x) => x !== to) }, hidden: [...s.hidden, to] };
}

export function showPage(s: SidebarState, to: string): SidebarState {
  if (!s.hidden.includes(to)) return s;
  return { layout: cloneLayout(s.layout), hidden: s.hidden.filter((x) => x !== to) };
}

/** The default menu, workspaces and hidden list ("Reset to default layout"; offered with Undo). */
export function resetSidebar(): SidebarState {
  return { layout: cloneLayout(DEFAULT_SIDEBAR_LAYOUT), hidden: [...DEFAULT_HIDDEN_PAGES] };
}

/** Show/hide the pane or change how many it lists. Turning it off keeps the saved split. */
export function setWorkspaces(s: SidebarState, patch: Partial<Pick<SidebarWorkspaces, 'show' | 'max'>>): SidebarState {
  const ws = { ...s.layout.workspaces, ...patch };
  ws.max = clamp(Math.round(ws.max), WORKSPACES_MAX_MIN, WORKSPACES_MAX_MAX);
  return withLayout(s, { menu: [...s.layout.menu], workspaces: ws });
}

/** The divider's position (written on drag end only); null resets it to the default. */
export function setSplit(s: SidebarState, split: number | null): SidebarState {
  const v = split === null ? null : clamp(Math.round(split * 1000) / 1000, SPLIT_MIN, SPLIT_MAX);
  return withLayout(s, { menu: [...s.layout.menu], workspaces: { ...s.layout.workspaces, split: v } });
}
