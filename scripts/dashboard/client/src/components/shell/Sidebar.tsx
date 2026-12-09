import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Briefcase, ChevronDown, PanelLeft, Plus, Search, Settings, SquarePen } from 'lucide-react';
import { MANAGER_NAME } from '../chat/nav/nav-model';
import type { NavPage } from '../../lib/nav-groups';
import { setSplit } from '../../lib/sidebar-layout';
import { useSidebarFlash, useSidebarLayout } from '../../hooks/useSidebarLayout';
import { useTasks } from '../../hooks/useTasks';
import { useCaptureDevice } from '../../hooks/useCaptureDevice';
import { openManagerChat, openNewChat } from '../../lib/chat-open';
import { Icon } from '../ui/Icon';
import { DOT } from './shell-model';
import { measured, pagesPx, toSplit, PANE_HEADING, type PaneGeometry } from './pane-split';
import { PaneDivider } from './PaneDivider';
import { SidebarContextMenu } from './SidebarContextMenu';
import { SidebarRail } from './SidebarRail';
import { CustomizeLink, MenuRow, PageGrid } from './SidebarPages';
import type { PageItemContext, PageMenuTarget } from './sidebar-items';
import { WorkspaceList } from './SidebarWorkspaces';
import { useSidebarWorkspaces } from './useSidebarWorkspaces';

const matches = (pathname: string, to: string) =>
  to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`);

/*
 * THE DESKTOP SIDEBAR (calm redesign; layout from the approved mock round 2,
 * docs/design/mockups/2026-10-27-calm-revisions/sidebar.html, 2026-10-27).
 *
 * Full (264px), top to bottom: wordmark + collapse; New chat and Search; the
 * Pages pane -- menu rows, then every other visible page as a 3-column icon
 * grid, then "Customize" -- ; the divider; the Workspaces pane (the most
 * recently opened workspaces with their threads and chats nested, then "All N
 * workspaces"); the account row with the Settings gear. There is no "More" on
 * desktop: what is not a menu row is a grid tile, and /more stays the phone's.
 *
 * WHERE EACH PAGE SITS is `sidebar_layout` + `hidden_pages`, read and written
 * through `useSidebarLayout` (lib/sidebar-layout.ts is the one definition of
 * every move). Hidden pages appear nowhere. The Workspaces pane and its divider
 * are absent when workspaces are off.
 *
 * Only the panes scroll, each on its own; the top block and the footer are
 * pinned (SHELL-03), so the footer stays on screen at 1440x900, 1280x800 and
 * 1024x768. Collapsed, it is the 48px rail (SidebarRail).
 */
export default function Sidebar({ collapsed, onToggleCollapsed, onOpenPalette }: {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onOpenPalette: () => void;
}) {
  const sb = useSidebarLayout();
  const flash = useSidebarFlash();
  const { data: tasks } = useTasks();
  // The Tasks page's own count: prompts are not tasks there (TasksPage `listable`).
  const pending = (tasks ?? []).filter((t) => t.type !== 'prompt' && t.status === 'Pending').length;
  const { device } = useCaptureDevice();
  const account = `Local network${device?.deviceName ? `${DOT}${device.deviceName}` : ''}`;

  const [menuTarget, setMenuTarget] = useState<PageMenuTarget | null>(null);
  const closeMenu = useCallback(() => setMenuTarget(null), []);
  const closeMenuFocus = useCallback((returnFocus: boolean) => {
    if (returnFocus && menuTarget?.opener.isConnected) menuTarget.opener.focus();
    setMenuTarget(null);
  }, [menuTarget]);

  // After a move the page renders somewhere else (a row becomes a tile), so the
  // element that had focus is gone: give focus to the page where it now sits,
  // or to Customize / All pages when it was hidden -- never leave it on <body>.
  const focusAfter = useRef<string | null>(null);
  const requestFocus = useCallback((to: string) => { focusAfter.current = to; }, []);
  useEffect(() => {
    const to = focusAfter.current;
    if (!to) return;
    focusAfter.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    (document.querySelector<HTMLElement>(`[data-sidebar-page="${to}"]`)
      ?? document.querySelector<HTMLElement>('[data-sidebar-fallback]'))?.focus();
  }, [sb.state]);

  const ctx: PageItemContext = { openMenu: setMenuTarget, closeMenu, menuFor: menuTarget?.to ?? null, flash };

  return (
    <aside
      aria-label="Main navigation"
      className={`sidebar-panel hidden lg:flex fixed inset-y-0 left-0 z-dropdown flex-col bg-bg border-r border-line pt-2.5 pb-2 ${
        collapsed ? 'items-center pl-1.5 pr-[5px]' : ''
      }`}
    >
      {collapsed ? (
        <SidebarRail
          menu={sb.menu}
          grid={sb.grid}
          workspacesOn={sb.workspacesShown}
          workspacesMax={sb.state.layout.workspaces.max}
          ctx={ctx}
          onToggleCollapsed={onToggleCollapsed}
          onOpenPalette={onOpenPalette}
          account={`Admin${DOT}${account}`}
        />
      ) : (
        <SidebarFull
          sb={sb}
          ctx={ctx}
          pending={pending}
          account={account}
          onToggleCollapsed={onToggleCollapsed}
          onOpenPalette={onOpenPalette}
        />
      )}
      {menuTarget && (
        <SidebarContextMenu
          target={menuTarget}
          state={sb.state}
          menuCount={sb.menu.length}
          workspacesOn={sb.workspacesShown}
          apply={sb.apply}
          onClose={closeMenuFocus}
          onDone={requestFocus}
        />
      )}
    </aside>
  );
}

type Layout = ReturnType<typeof useSidebarLayout>;

function SidebarFull({ sb, ctx, pending, account, onToggleCollapsed, onOpenPalette }: {
  sb: Layout;
  ctx: PageItemContext;
  pending: number;
  account: string;
  onToggleCollapsed: () => void;
  onOpenPalette: () => void;
}) {
  const { pathname } = useLocation();
  const ws = sb.workspacesShown;
  const { split, max } = sb.state.layout.workspaces;
  const { top, total } = useSidebarWorkspaces(max);

  // Pane folds are this window's view, not a setting.
  const [pagesOpen, setPagesOpen] = useState(true);
  const [wsOpen, setWsOpen] = useState(true);
  const divided = ws && pagesOpen && wsOpen;

  // The middle and the Pages content, measured; the divider's numbers come from these.
  const midRef = useRef<HTMLDivElement>(null);
  const pinRef = useRef<HTMLDivElement>(null);
  const [geom, setGeom] = useState<PaneGeometry>({ mid: 0, natural: 0 });
  useLayoutEffect(() => {
    const mid = midRef.current;
    if (!mid) return;
    const measure = () => {
      const next = { mid: mid.clientHeight, natural: (pinRef.current?.offsetHeight ?? 0) + 4 };
      setGeom((g) => (g.mid === next.mid && g.natural === next.natural ? g : next));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(mid);
    if (pinRef.current) ro.observe(pinRef.current);
    return () => ro.disconnect();
  }, [pagesOpen]);

  const [dragPx, setDragPx] = useState<number | null>(null);
  const px = dragPx ?? pagesPx(geom, split);
  const sized = divided && measured(geom);

  const commit = (next: number) => sb.apply(setSplit(sb.state, toSplit(geom, next)));
  const reset = () => sb.apply(setSplit(sb.state, null), { message: 'Divider reset.' });

  const items = sb.menu.length + sb.grid.length;
  const current = [...sb.menu, ...sb.grid].find((p) => matches(pathname, p.to));
  const wsFlashed = ctx.flash === 'workspaces' || ctx.flash === '/workspaces';

  const rowBase = 'shrink-0 flex items-center gap-2.5 h-8 coarse:h-11 px-2.5 w-full rounded-lg text-body text-fg-2 hover:bg-surface-2 hover:text-fg transition-colors';

  return (
    <>
      <div className="shrink-0 flex flex-col gap-0.5 px-2.5">
        <div className="flex items-center justify-between h-[30px] mb-2">
          <Link to="/" aria-label="ExSecAI, go to Home" className="px-2 py-1 rounded-md font-bold text-lead tracking-tight text-fg hover:opacity-80">
            ExSec<span className="text-accent">AI</span>
          </Link>
          <button
            type="button"
            onClick={onToggleCollapsed}
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
            className="inline-flex items-center justify-center w-[30px] h-[30px] coarse:w-11 coarse:h-11 rounded-lg text-fg-muted hover:text-fg hover:bg-surface-2"
          >
            <Icon icon={PanelLeft} size="sm" />
          </button>
        </div>
        <button type="button" onClick={() => openNewChat()} className={rowBase}>
          <Icon icon={SquarePen} size="sm" /><span>New chat</span>
        </button>
        <button type="button" onClick={() => onOpenPalette()} title="Search (Ctrl K)" className={rowBase}>
          <Icon icon={Search} size="sm" /><span>Search</span>
          <kbd className="ml-auto font-mono text-cap font-normal text-fg-muted border border-line rounded px-1.5 bg-surface">Ctrl K</kbd>
        </button>
        <button type="button" onClick={() => openManagerChat()} className={rowBase}>
          <Icon icon={Briefcase} size="sm" /><span>{MANAGER_NAME}</span>
        </button>
      </div>

      <div ref={midRef} data-sidebar-mid className="flex-1 min-h-0 flex flex-col mt-2">
        <nav
          id="sidebar-pages-pane"
          aria-label="Pages"
          style={sized ? { height: px + PANE_HEADING } : undefined}
          className={`flex flex-col min-h-0 ${sized || !pagesOpen ? 'flex-none' : 'flex-1'}`}
        >
          <PaneHeading
            title="Pages"
            count={items}
            open={pagesOpen}
            onToggle={ws ? () => setPagesOpen((v) => !v) : undefined}
          >
            {!pagesOpen && current && <span className="truncate max-w-[120px] text-fg-2">{current.label}</span>}
            {pagesOpen && sb.grid.length === 0 && <CustomizeLink inHeading />}
          </PaneHeading>
          {pagesOpen && (
            <div data-sidebar-scroll className="sb-pane-body flex-1 min-h-0 overflow-y-auto pl-2.5 pb-1">
              <div ref={pinRef} data-sidebar-pin className="flex flex-col gap-0.5">
                <div data-testid="sidebar-menu" className="flex flex-col gap-0.5">
                  {sb.menu.map((p: NavPage) => (
                    <MenuRow key={p.to} page={p} ctx={ctx} count={p.to === '/tasks' ? pending : undefined} />
                  ))}
                </div>
                {sb.grid.length > 0 && (
                  <>
                    <div role="presentation" className="shrink-0 h-px bg-line my-[5px] mx-2.5" />
                    <PageGrid pages={sb.grid} ctx={ctx} />
                    <CustomizeLink />
                  </>
                )}
              </div>
            </div>
          )}
        </nav>

        {divided && measured(geom) && (
          <PaneDivider
            geom={geom}
            px={px}
            isDefault={split === null}
            controls="sidebar-pages-pane sidebar-workspaces-pane"
            onDrag={setDragPx}
            onCommit={commit}
            onReset={reset}
          />
        )}

        {ws && (
          <section
            id="sidebar-workspaces-pane"
            aria-label="Workspaces"
            className={`flex flex-col min-h-0 ${wsOpen ? 'flex-1' : 'flex-none'}`}
          >
            <PaneHeading title="Workspaces" count={total} open={wsOpen} onToggle={() => setWsOpen((v) => !v)} flashed={wsFlashed}>
              <Link
                to="/workspaces?new=1"
                title="Add workspace"
                aria-label="Add workspace"
                className="inline-flex items-center justify-center w-6 h-6 coarse:w-11 coarse:h-11 rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg"
              >
                <Icon icon={Plus} size="xs" />
              </Link>
            </PaneHeading>
            {wsOpen && (
              <div data-sidebar-scroll className="sb-pane-body flex-1 min-h-0 overflow-y-auto pl-2.5 pb-1">
                <div className="flex flex-col gap-0.5">
                  <WorkspaceList top={top} total={total} />
                </div>
              </div>
            )}
          </section>
        )}
      </div>

      <div className="shrink-0 flex items-center gap-2.5 mx-2.5 mt-1.5 pt-2 pl-1.5 pr-0.5 border-t border-line">
        <span aria-hidden="true" className="w-7 h-7 rounded-full bg-line grid place-items-center text-cap font-semibold text-fg-2 shrink-0">A</span>
        <span className="min-w-0 flex-1">
          <span className="block text-body font-medium text-fg truncate">Admin</span>
          <span className="block text-cap text-fg-muted truncate">{account}</span>
        </span>
        <NavLink
          to="/settings"
          title="Settings"
          aria-label="Settings"
          className={({ isActive }) => `inline-flex items-center justify-center w-[30px] h-[30px] coarse:w-11 coarse:h-11 rounded-lg ${isActive ? 'bg-surface-2 text-fg' : 'text-fg-muted hover:text-fg hover:bg-surface-2'}`}
        >
          <Icon icon={Settings} size="sm" />
        </NavLink>
      </div>
    </>
  );
}

/** A pane heading: sentence case, a count, and a fold chevron (no fold when the pane is alone). */
function PaneHeading({ title, count, open, onToggle, flashed = false, children }: {
  title: string;
  count: number;
  open: boolean;
  onToggle?: () => void;
  flashed?: boolean;
  children?: ReactNode;
}) {
  const inner = (
    <>
      {onToggle && <ChevronDown aria-hidden="true" className={`w-3 h-3 transition-transform motion-reduce:transition-none ${open ? '' : '-rotate-90'}`} />}
      <span>{title}</span>
      <span className="font-mono font-normal tabular-nums">{count}</span>
    </>
  );
  return (
    <div data-sidebar-pane-heading className={`shrink-0 flex items-center gap-1 h-7 px-2.5 text-cap font-medium text-fg-muted ${flashed ? 'sb-flash rounded-md' : ''}`}>
      {onToggle ? (
        <button type="button" aria-expanded={open} onClick={onToggle} className="inline-flex items-center gap-1.5 h-6 pl-0.5 pr-1.5 -ml-0.5 rounded-md hover:text-fg">
          {inner}
        </button>
      ) : (
        <h2 className="inline-flex items-center gap-1.5 h-6 pl-1 m-0 text-cap font-medium">{inner}</h2>
      )}
      <span className="flex-1" />
      {children}
    </div>
  );
}
