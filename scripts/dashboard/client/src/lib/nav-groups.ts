import {
  LayoutDashboard, ListTodo, BarChart3, Brain, CalendarDays, FolderOpen,
  Users, Repeat, Radio, GitBranch, MessageSquare,
  Zap, Settings, Kanban, Code2, Video, Mic, Workflow, Stethoscope, History, SquareTerminal, Bot, Folders, Wrench,
  type LucideIcon,
} from 'lucide-react';

export const navGroups = [
  {
    items: [
      { to: '/', icon: LayoutDashboard, label: 'Home' },
      // The agent sections Home showed until 2026-10-28 (Needs you, Running,
      // System, Next, Done). Home links to it from its Agents line.
      { to: '/bench', icon: Wrench, label: 'Bench' },
      { to: '/projects', icon: Kanban, label: 'Projects' },
      { to: '/tasks', icon: ListTodo, label: 'Tasks' },
      { to: '/agents', icon: Bot, label: 'Agents' },
      { to: '/skills', icon: Zap, label: 'Skills' },
    ],
  },
  {
    items: [
      { to: '/ralph-loops', icon: Repeat, label: 'Ralph loops' },
      // ONE DOOR ONTO THE FLOW SURFACES. `/workflows` sat here too, and the two
      // entries rendered the SAME engine through two words -- `/automations`
      // already lists both, because it fetches `useAutomations()` AND
      // `useWorkflows()`. It is the index; `/workflows` is the workspace you
      // open from it, and its ROUTE is untouched so every deep link still works.
      { to: '/automations', icon: Workflow, label: 'Automations' },
      // ICM flows and runs, read-only on the same canvas (exsecai-ralph-icm skill).
      { to: '/flows', icon: GitBranch, label: 'Flows' },
      { to: '/councils', icon: Users, label: 'Councils' },
    ],
  },
  {
    items: [
      { to: '/analytics', icon: BarChart3, label: 'Analytics' },
      { to: '/memory', icon: Brain, label: 'Memory' },
      { to: '/schedule', icon: CalendarDays, label: 'Schedule' },
      { to: '/prompts', icon: MessageSquare, label: 'Prompts' },
      { to: '/captures', icon: Mic, label: 'Captures' },
      { to: '/youtube', icon: Video, label: 'YouTube' },
    ],
  },
  {
    items: [
      { to: '/workspaces', icon: Folders, label: 'Workspaces' },
      { to: '/ide', icon: Code2, label: 'IDE' },
      { to: '/files', icon: FolderOpen, label: 'Files' },
      { to: '/live-assist', icon: Radio, label: 'Live Assist' },
    ],
  },
  {
    items: [
      { to: '/settings', icon: Settings, label: 'Settings' },
    ],
  },
];

/**
 * Pages that exist and are reachable, but are NOT sidebar entries.
 *
 * `/workflows` is the workspace you open from the `/automations` rail: it
 * creates, starts, stops and edits a workflow, which that canvas only shows. It
 * left the sidebar because two adjacent entries onto one engine is what made
 * the two indistinguishable -- and leaving the SIDEBAR is not leaving the app.
 * `allPages` is also what `Layout.tsx` looks the HEADER TITLE up in and what
 * `CommandPalette.tsx` builds its jump list from, so a page missing from it
 * renders a blank title and cannot be reached by keyboard at all.
 */
const UNLISTED_PAGES = [
  { to: '/workflows', icon: GitBranch, label: 'Workflows' },
  // Was reachable only by typing the URL; the calm redesign lists it in More and
  // the palette (coverage "Workflows page and Voice diagnostics unlisted").
  { to: '/voice-diagnostics', icon: Stethoscope, label: 'Voice diagnostics' },
];

/** Every page the app knows: sidebar entries plus the unlisted ones. */
export const allPages = [...navGroups.flatMap(g => g.items), ...UNLISTED_PAGES];

// Pages that can never be hidden -- Dashboard and Settings stay as anchors so a
// user can always navigate home and reach Settings to re-enable other pages
// (no lockout, even if a hand-edited config lists them in hidden_pages).
export const PROTECTED_PAGES = new Set(['/', '/settings']);

// Pages a user is allowed to hide: every page the shell lists (the sidebar, More
// and the palette all read `allPages` or MORE_SECTIONS), except the protected anchors.
// Until the calm shell, /workflows and /voice-diagnostics were in no list a user
// could see, so offering them would have been a control wired to nothing; More
// lists them now, and the hide setting removes them from More and the palette
// like any other page (SHELL-19).
export const HIDEABLE_PAGES = allPages.filter(p => !PROTECTED_PAGES.has(p.to));

type NavGroup = (typeof navGroups)[number];

// Drop hidden items from the nav groups for the sidebar and command palette.
// Protected pages are always kept; groups left empty are removed. Pure and
// side-effect-free so it is unit-testable and safe to call on every render.
export function filterNavGroups(groups: readonly NavGroup[], hidden: readonly string[] = []): NavGroup[] {
  const hideSet = new Set(hidden);
  return groups
    .map(g => ({ ...g, items: g.items.filter(i => PROTECTED_PAGES.has(i.to) || !hideSet.has(i.to)) }))
    .filter(g => g.items.length > 0);
}


/*
 * THE CALM SHELL'S NAVIGATION (2026-10-27, approved Claude Design prototype).
 *
 * The phone has five tabs (Home, Tasks, Chat, Assist, More) and a /more page,
 * which lists every other destination in `MORE_SECTIONS`. The desktop sidebar
 * has no "More" since mock round 2 (owner, 2026-10-27): it places pages as menu
 * rows and grid tiles from the `sidebar_layout` setting (lib/sidebar-layout.ts),
 * plus the Workspaces pane and the Settings gear. `navGroups` above stays:
 * Settings' hide list and the one-door tests are defined on it, and
 * `visibleNav` applies the same hidden-pages setting to More.
 *
 * A More row is a PAGE (a route) or an ACTION (opens the chat panel on its history
 * or its terminal) -- Chat history and Terminals live inside the global chat panel,
 * so they have no route of their own.
 */
const page = (to: string) => {
  const p = allPages.find(x => x.to === to);
  if (!p) throw new Error(`nav-groups: unknown page ${to}`);
  return p;
};

export type NavPage = { to: string; icon: LucideIcon; label: string };
export type MoreItem =
  | ({ kind: 'page'; note?: string } & NavPage)
  /** A deep link into a page (e.g. one Settings section); it is not a page of its own. */
  | { kind: 'link'; to: string; icon: LucideIcon; label: string; note?: string }
  | { kind: 'action'; action: 'chat-history' | 'terminals'; icon: LucideIcon; label: string; note?: string };
export type MoreSection = { title: string; items: MoreItem[] };

/** The routes the phone's bottom tabs open (Chat and More are not routes of pages). */
export const PHONE_TAB_PATHS = ['/', '/tasks', '/live-assist'] as const;

/** True when `pathname` belongs to one of the phone's page tabs (Home, Tasks, Assist). */
export function onPhonePageTab(pathname: string): boolean {
  return PHONE_TAB_PATHS.some((to) => (to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`)));
}

/** True for a page the phone reaches through More: not a tab's page, and not the /more list itself. */
export function isMorePage(pathname: string): boolean {
  return pathname !== '/more' && !onPhonePageTab(pathname);
}

const asPage = (to: string, note?: string): MoreItem => ({ kind: 'page', ...page(to), ...(note ? { note } : {}) });

export const MORE_SECTIONS: MoreSection[] = [
  { title: 'Work', items: [
    asPage('/bench'), asPage('/projects'), asPage('/schedule'), asPage('/workspaces'),
    { kind: 'action', action: 'chat-history', icon: History, label: 'Chat history' },
  ] },
  { title: 'Build', items: [asPage('/automations'), asPage('/flows'), asPage('/workflows'), asPage('/ralph-loops'), asPage('/councils')] },
  { title: 'Library', items: [
    asPage('/agents'), asPage('/skills'), asPage('/prompts'), asPage('/memory'),
    asPage('/captures'), asPage('/youtube'), asPage('/analytics'),
  ] },
  { title: 'Tools', items: [
    asPage('/live-assist'), asPage('/files'), asPage('/ide', 'Better on desktop'),
    { kind: 'action', action: 'terminals', icon: SquareTerminal, label: 'Terminals', note: 'Better on desktop' },
  ] },
  { title: 'System', items: [
    asPage('/settings'),
    { kind: 'link', to: '/settings?section=voice', icon: Mic, label: 'Voice' },
    asPage('/voice-diagnostics'),
  ] },
];

/** More with the user's hidden pages removed (protected pages always stay). */
export function visibleNav(hidden: readonly string[] = []): { more: MoreSection[] } {
  const hideSet = new Set(hidden);
  const shown = (to: string) => PROTECTED_PAGES.has(to) || !hideSet.has(to);
  return {
    more: MORE_SECTIONS
      .map(s => ({ ...s, items: s.items.filter(i => i.kind !== 'page' || shown(i.to)) }))
      .filter(s => s.items.length > 0),
  };
}

/** True when the owner's hidden-pages setting hides this route (protected pages never are). */
export function isHiddenPage(to: string, hidden: readonly string[] = []): boolean {
  return !PROTECTED_PAGES.has(to) && hidden.includes(to);
}

export type MoreHit = MoreItem & { hidden: boolean };

/**
 * /more's search: every row whose label contains the query, INCLUDING pages the
 * hidden-pages setting removes from the lists, flagged `hidden` so the page can
 * show them dimmed with "Hidden in Settings" (LIBB-32). Without that a search
 * for a hidden page returned nothing and gave no hint why.
 */
export function searchMore(query: string, hidden: readonly string[] = []): { title: string; items: MoreHit[] }[] {
  const q = query.trim().toLowerCase();
  return MORE_SECTIONS
    .map(s => ({
      title: s.title,
      items: s.items
        .filter(i => i.label.toLowerCase().includes(q))
        .map(i => ({ ...i, hidden: i.kind === 'page' && isHiddenPage(i.to, hidden) })),
    }))
    .filter(s => s.items.length > 0);
}
