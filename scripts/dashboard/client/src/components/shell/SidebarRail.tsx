import { useCallback, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Briefcase, Flag, Folders, Grip, PanelLeft, Plus, Search, Settings, SquarePen } from 'lucide-react';
import { MANAGER_NAME } from '../chat/nav/nav-model';
import type { NavPage } from '../../lib/nav-groups';
import { openManagerChat, openNewChat } from '../../lib/chat-open';
import { useThreadsAcrossWorkspaces } from '../../hooks/useThreads';
import type { ThreadStatus } from '../../lib/types/thread';
import { Icon } from '../ui/Icon';
import { SidebarFlyout } from './SidebarFlyout';
import { CustomizeLink, PageGrid } from './SidebarPages';
import { pageMenuHandlers, type PageItemContext } from './sidebar-items';
import { WorkspaceList } from './SidebarWorkspaces';
import { useSidebarWorkspaces } from './useSidebarWorkspaces';

const matches = (pathname: string, to: string) =>
  to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`);

/** The thread states a rail flag counts (the tree's "Approve" / "Review" rows). */
const NEEDS_YOU: readonly ThreadStatus[] = ['awaiting_approval', 'needs_review'];

/*
 * Rail buttons: 36x32, neutral. The page you are on (or the flyout that holds
 * it) gets the neutral fill PLUS a 3px bar at the rail's edge, so "current" is
 * never colour alone; an open flyout's button gets the stronger fill.
 */
const RB = 'relative grid place-items-center shrink-0 w-9 h-8 coarse:h-11 rounded-lg';
const RB_IDLE = 'text-fg-muted hover:bg-surface-2 hover:text-fg';
const RB_HELD = "bg-surface-2 text-fg before:absolute before:content-[''] before:-left-1.5 before:top-2 before:bottom-2 before:w-[3px] before:rounded-r-sm before:bg-fg";
const RB_OPEN = 'bg-line text-fg';

/** The rail's name tag, shown on hover AND on keyboard focus (never the only name: every control has aria-label). */
function useRailTip() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const show = useCallback((el: HTMLElement, text: string) => {
    const r = el.getBoundingClientRect();
    setTip({ text, x: r.right + 8, y: r.top + r.height / 2 });
  }, []);
  const hide = useCallback(() => setTip(null), []);
  const bind = (text: string) => ({
    onMouseEnter: (e: { currentTarget: HTMLElement }) => show(e.currentTarget, text),
    onMouseLeave: hide,
    onFocus: (e: { currentTarget: HTMLElement }) => show(e.currentTarget, text),
    onBlur: hide,
  });
  const node = tip && createPortal(
    <div
      role="tooltip"
      style={{ left: tip.x, top: tip.y }}
      className="fixed z-overlay -translate-y-1/2 pointer-events-none whitespace-nowrap px-2 py-1 rounded-md bg-surface-2 border border-line-strong text-cap text-fg shadow-lg"
    >
      {tip.text}
    </div>,
    document.body,
  );
  return { bind, hide, node };
}

function Sep({ className = '' }: { className?: string }) {
  return <div role="presentation" className={`shrink-0 w-6 h-px bg-line my-2 ${className}`} />;
}

/*
 * THE 48px RAIL (collapsed sidebar; approved mock round 2). Four groups with
 * hairlines between: the monogram and the expand toggle; New chat and Search;
 * the menu pages as icons plus ONE "All pages" button whose flyout holds the
 * labelled grid; ONE "Workspaces" button whose flyout lists real names and
 * threads (absent when workspaces are off). Then the account and the Settings
 * gear at the foot. Pages scroll inside their group if a long menu outgrows a
 * short window, so the foot never leaves the screen.
 */
export function SidebarRail({ menu, grid, workspacesOn, workspacesMax, ctx, onToggleCollapsed, onOpenPalette, account }: {
  menu: NavPage[];
  grid: NavPage[];
  workspacesOn: boolean;
  workspacesMax: number;
  ctx: PageItemContext;
  onToggleCollapsed: () => void;
  onOpenPalette: () => void;
  account: string;
}) {
  const { pathname } = useLocation();
  const tip = useRailTip();
  // The open flyout and the rail button it belongs to (its anchor, and where focus returns).
  const [fly, setFly] = useState<{ kind: 'pages' | 'ws'; button: HTMLButtonElement } | null>(null);
  const flyout = fly?.kind ?? null;

  const toggle = (kind: 'pages' | 'ws', button: HTMLButtonElement) => {
    tip.hide();
    ctx.closeMenu();
    setFly((f) => (f?.kind === kind ? null : { kind, button }));
  };
  const closeFly = useCallback((returnFocus: boolean) => {
    if (returnFocus) fly?.button.focus();
    setFly(null);
  }, [fly]);

  const heldPage = grid.find((p) => matches(pathname, p.to));
  const gridFlashed = ctx.flash !== null && grid.some((p) => p.to === ctx.flash);
  const pagesTip = heldPage ? `All pages: ${heldPage.label} is open` : 'All pages';

  return (
    <>
      <div className="shrink-0 flex flex-col items-center gap-1 w-full">
        <Link to="/" aria-label="ExSecAI, go to Home" {...tip.bind('ExSecAI -- Home')} className="grid place-items-center w-9 h-9 rounded-lg hover:bg-surface-2">
          <span className="sb-mark" aria-hidden="true">E</span>
        </Link>
        <button type="button" onClick={onToggleCollapsed} aria-label="Expand sidebar" {...tip.bind('Expand sidebar')} className={`${RB} ${RB_IDLE}`}>
          <Icon icon={PanelLeft} size="sm" />
        </button>
      </div>
      <Sep />
      <div className="shrink-0 flex flex-col items-center gap-1 w-full">
        <button type="button" onClick={() => openNewChat()} aria-label="New chat" {...tip.bind('New chat')} className={`${RB} ${RB_IDLE}`}>
          <Icon icon={SquarePen} size="sm" />
        </button>
        <button type="button" onClick={() => onOpenPalette()} aria-label="Search, Ctrl K" {...tip.bind('Search (Ctrl K)')} className={`${RB} ${RB_IDLE}`}>
          <Icon icon={Search} size="sm" />
        </button>
        <button type="button" onClick={() => openManagerChat()} aria-label={MANAGER_NAME} {...tip.bind(MANAGER_NAME)} className={`${RB} ${RB_IDLE}`}>
          <Icon icon={Briefcase} size="sm" />
        </button>
      </div>
      <Sep />
      <nav aria-label="Pages" data-testid="sidebar-menu" className="sb-rail-scroll shrink min-h-0 overflow-y-auto flex flex-col items-start gap-1 -ml-1.5 pl-1.5 w-[calc(100%+6px)] py-0.5">
        {menu.map((p) => (
          <NavLink
            key={p.to}
            to={p.to}
            end={p.to === '/'}
            aria-label={p.label}
            {...pageMenuHandlers(p.to, ctx, true)}
            {...tip.bind(p.label)}
            className={({ isActive }) => `${RB} ${isActive ? RB_HELD : ctx.menuFor === p.to ? RB_OPEN : RB_IDLE} ${ctx.flash === p.to ? 'sb-flash' : ''}`}
          >
            <Icon icon={p.icon} size="sm" />
          </NavLink>
        ))}
        {grid.length > 0 && (
          <button
            type="button"
            onClick={(e) => toggle('pages', e.currentTarget)}
            aria-haspopup="dialog"
            aria-expanded={flyout === 'pages'}
            aria-label={heldPage ? `All pages, ${heldPage.label} is open` : 'All pages'}
            data-sidebar-fallback=""
            {...tip.bind(pagesTip)}
            className={`${RB} ${flyout === 'pages' ? RB_OPEN : heldPage ? RB_HELD : RB_IDLE} ${gridFlashed ? 'sb-flash' : ''}`}
          >
            <Icon icon={Grip} size="sm" />
          </button>
        )}
      </nav>
      {workspacesOn && (
        <>
          <Sep />
          <RailWorkspacesButton
            max={workspacesMax}
            open={flyout === 'ws'}
            held={matches(pathname, '/workspaces')}
            flashed={ctx.flash === 'workspaces' || ctx.flash === '/workspaces'}
            onToggle={(button) => toggle('ws', button)}
            bindTip={tip.bind}
          />
        </>
      )}
      <div className="flex-1 min-h-2" />
      <Sep className="mt-0" />
      <div className="shrink-0 flex flex-col items-center gap-1 w-full">
        <span role="img" aria-label={`Account: ${account}`} {...tip.bind(account)} className="grid place-items-center w-9 h-9 rounded-lg">
          <span aria-hidden="true" className="w-7 h-7 rounded-full bg-line grid place-items-center text-cap font-semibold text-fg-2">A</span>
        </span>
        <NavLink
          to="/settings"
          aria-label="Settings"
          {...tip.bind('Settings')}
          className={({ isActive }) => `${RB} ${isActive ? RB_HELD : RB_IDLE}`}
        >
          <Icon icon={Settings} size="sm" />
        </NavLink>
      </div>

      {fly?.kind === 'pages' && (
        <SidebarFlyout label="All pages" count={grid.length} anchor={fly.button} onClose={closeFly}>
          <div className="px-1.5 pt-0.5 pb-1.5 text-cap text-fg-muted">Pages not in the menu. Hidden pages are left out.</div>
          <PageGrid pages={grid} ctx={ctx} />
          <CustomizeLink />
        </SidebarFlyout>
      )}
      {fly?.kind === 'ws' && (
        <WorkspacesFlyout anchor={fly.button} max={workspacesMax} onClose={closeFly} />
      )}
      {tip.node}
    </>
  );
}

function RailWorkspacesButton({ max, open, held, flashed, onToggle, bindTip }: {
  max: number;
  open: boolean;
  held: boolean;
  flashed: boolean;
  onToggle: (button: HTMLButtonElement) => void;
  bindTip: (text: string) => object;
}) {
  const { top } = useSidebarWorkspaces(max);
  const { data: waiting } = useThreadsAcrossWorkspaces(NEEDS_YOU, 30_000);
  const listed = new Set(top.map((w) => w.id));
  const need = (waiting ?? []).filter((t) => listed.has(t.workspaceId)).length;
  const name = need ? `Workspaces, ${need} need you` : 'Workspaces';
  return (
    <button
      type="button"
      onClick={(e) => onToggle(e.currentTarget)}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={name}
      {...bindTip(need ? `Workspaces: ${need} need you` : 'Workspaces')}
      className={`${RB} ${open ? RB_OPEN : held ? RB_HELD : RB_IDLE} ${flashed ? 'sb-flash' : ''}`}
    >
      <Icon icon={Folders} size="sm" />
      {need > 0 && (
        <span aria-hidden="true" className="absolute right-0.5 top-0.5 w-3.5 h-3.5 rounded-full bg-bg grid place-items-center text-warn">
          <Flag className="w-2.5 h-2.5" />
        </span>
      )}
    </button>
  );
}

function WorkspacesFlyout({ anchor, max, onClose }: { anchor: HTMLElement; max: number; onClose: (returnFocus: boolean) => void }) {
  const { top, total } = useSidebarWorkspaces(max);
  const actions: ReactNode = (
    <Link to="/workspaces?new=1" onClick={() => onClose(false)} aria-label="Add workspace" title="Add workspace" className="grid place-items-center w-7 h-7 coarse:w-11 coarse:h-11 rounded-md text-fg-muted hover:text-fg hover:bg-surface-2">
      <Icon icon={Plus} size="sm" />
    </Link>
  );
  return (
    <SidebarFlyout label="Workspaces" count={total} anchor={anchor} actions={actions} onClose={onClose}>
      <WorkspaceList top={top} total={total} />
    </SidebarFlyout>
  );
}
