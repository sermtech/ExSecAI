/**
 * Settings > Sidebar (section id `navigation`, kept so deep links still work).
 * Spec: docs/plans/2026-10-27-sidebar-chat-revision-plan.md, "Settings > Sidebar
 * UX" points 1-8; approved mock docs/design/mockups/2026-10-27-calm-revisions/
 * sidebar.html (Settings > Sidebar view).
 *
 * It reads top to bottom like the sidebar beside it, and that REAL sidebar is
 * the preview: every change applies at once through `useSidebarLayout().apply`
 * (one optimistic PUT of `sidebar_layout` and/or `hidden_pages`), the changed
 * item lights up there, and a toast offers Undo. So there is no Save and no
 * leave guard (SET-09: single controls save on change). Every move is a pure
 * operation from lib/sidebar-layout.ts, shared with the sidebar's own menu.
 *
 * Desktop: "In the menu" (the list IS the order; Home locked first), "In the
 * grid", a closed "Hidden pages" disclosure (its scope is every device and every
 * list, so it is apart), and Workspaces. A reorder announces the new position
 * in a live region instead of toasting: one toast per arrow press would stack.
 * Phone and tablet: only the hidden-page switches, because the menu and grid
 * are arranged where you can see them -- on a computer.
 *
 * Focus is never dropped: a control that disappears (its row moved) hands focus
 * to the same control on the next row, or to the list's heading; Undo returns
 * it to the control that made the change; ends of a list are aria-disabled, not
 * disabled, so focus stays on them.
 */
import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Info, Lock, Minus, Plus, Undo2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { SettingsBlock, SettingsSection } from './SettingsBlock';
import { useIsCompact } from '../../hooks/useIsMobile';
import { useSidebarLayout } from '../../hooks/useSidebarLayout';
import { HIDEABLE_PAGES, allPages, type NavPage } from '../../lib/nav-groups';
import {
  MORE_ONLY_PAGES, WORKSPACES_MAX_MAX, WORKSPACES_MAX_MIN,
  hidePage, menuLimit, moveInMenu, moveToGrid, moveToMenu, resetSidebar, resolveSidebar, setSplit, setWorkspaces, showPage,
  type SidebarState,
} from '../../lib/sidebar-layout';

type SidebarApi = ReturnType<typeof useSidebarLayout>;
type Place = 'menu' | 'grid' | 'pane' | 'more' | 'hidden';

const HELP = 'Choose where each page sits in the sidebar. Changes apply right away.';
const PHONE_HELP = 'Turn off the pages you never use.';
const SCOPE = "Hidden pages don't appear in the sidebar, the More page or search, on any device. They still open from a link or bookmark.";
const FULL = 'The menu is full at this window height. Move a page to the grid first.';
/** aria-disabled keeps a control focusable; this gives it the disabled look the primitives give `disabled`. */
const ARIA_OFF = 'aria-disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:active:scale-100';
const MONO = 'font-mono tabular-nums';

const byRoute = new Map(allPages.map((p) => [p.to, p]));
const labelOf = (to: string) => byRoute.get(to)?.label ?? to;
/** Pages that are neither a menu row nor a grid tile: the Workspaces pane and the More-only pages. */
const OUTSIDE = ['/workspaces', ...MORE_ONLY_PAGES];

function placeOf(s: SidebarState, to: string): Place {
  if (s.hidden.includes(to)) return 'hidden';
  if (to === '/workspaces') return 'pane';
  if (MORE_ONLY_PAGES.includes(to)) return 'more';
  return s.layout.menu.includes(to) ? 'menu' : 'grid';
}

/** Where a page goes back to when shown, as the toast says it. */
function shownMessage(s: SidebarState, to: string): string {
  const label = labelOf(to);
  if (to === '/workspaces') return `${label} is back. Its pane shows when workspaces are on.`;
  if (MORE_ONLY_PAGES.includes(to)) return `${label} is back in More and search.`;
  return s.layout.menu.includes(to) ? `${label} is back, in the menu.` : `${label} is back, in the grid.`;
}

function useWindowHeight(): number {
  return useSyncExternalStore(
    (cb) => { window.addEventListener('resize', cb); return () => window.removeEventListener('resize', cb); },
    () => window.innerHeight,
  );
}

/**
 * Focus by key -- `<act>|<route>` (a control's data-act / data-to) or `#<id>` --
 * now if the target exists, and again after the next state change, because a
 * row React moves or rebuilds can lose focus, and an Undo's target only exists
 * once the old state is back.
 */
function useFocusKeeper(state: SidebarState) {
  const rootRef = useRef<HTMLDivElement>(null);
  const pending = useRef<string | null>(null);
  const find = (key: string): HTMLElement | null => {
    if (key.startsWith('#')) return document.getElementById(key.slice(1));
    const [act, to = ''] = key.split('|');
    const els = rootRef.current ? [...rootRef.current.querySelectorAll<HTMLElement>('[data-act]')] : [];
    return els.find((el) => el.dataset.act === act && (el.dataset.to ?? '') === to) ?? null;
  };
  useEffect(() => {
    const key = pending.current;
    if (!key) return;
    const el = find(key);
    if (!el) return;
    pending.current = null;
    if (document.activeElement !== el) el.focus();
  }, [state]);
  return {
    rootRef,
    /** Focus now and keep it there through the coming state change. */
    focusNow: (key: string) => { pending.current = key; find(key)?.focus(); },
    /** Focus once the state changes (Undo). */
    focusLater: (key: string) => { pending.current = key; },
  };
}

/** The key of the control an event came from, so a keyboard move can keep focus on it. */
const keyOf = (el: HTMLElement | null) => (el?.dataset.act ? `${el.dataset.act}|${el.dataset.to ?? ''}` : null);

/** The same control on the next row (else the previous), or the fallback when the list empties. */
function neighbour(ids: string[], to: string, act: string, fallback: string): string {
  const rest = ids.filter((x) => x !== '/');
  const i = rest.indexOf(to);
  const n = rest[i + 1] ?? rest[i - 1];
  return n ? `${act}|${n}` : fallback;
}

export function SidebarSection() {
  const compact = useIsCompact();
  const sb = useSidebarLayout();
  // Until the settings load, a control would show (and could write) the default over the owner's layout.
  if (!sb.ready) {
    return (
      <SettingsSection id="navigation" title="Sidebar" description={compact ? PHONE_HELP : HELP}>
        <div className="skeleton h-40 w-full rounded-lg" />
      </SettingsSection>
    );
  }
  return compact ? <PhoneSidebar sb={sb} /> : <DesktopSidebar sb={sb} />;
}

/* ------------------------------------------------------------------ desktop */

function Row({ page, pos, sub, children }: { page: NavPage; pos?: number; sub?: ReactNode; children?: ReactNode }) {
  return (
    <li data-to={page.to} className="flex items-center gap-2.5 min-h-11 py-1.5 pl-1 border-b border-line">
      {pos !== undefined && <span className={`w-5 shrink-0 text-right text-cap text-fg-muted ${MONO}`}>{pos}</span>}
      <Icon icon={page.icon} size="sm" className="text-fg-2" />
      <span data-name className="min-w-0 truncate text-body font-medium text-fg">{page.label}</span>
      {sub}
      <span className="ml-auto flex shrink-0 items-center gap-1">{children}</span>
    </li>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-cap text-fg-2">
      <Icon icon={Info} size="xs" className="mt-0.5 text-fg-muted" />
      <span>{children}</span>
    </p>
  );
}

function DesktopSidebar({ sb }: { sb: SidebarApi }) {
  const { state, menu, grid, workspacesShown, apply } = sb;
  const uid = useId();
  const ids = { menu: `${uid}-menu`, grid: `${uid}-grid`, disc: `${uid}-hidden`, discBody: `${uid}-hidden-body`, wsShow: `${uid}-ws-show`, wsMax: `${uid}-ws-max` };
  const { rootRef, focusNow, focusLater } = useFocusKeeper(state);
  const liveRef = useRef<HTMLDivElement>(null);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const limit = menuLimit(useWindowHeight(), workspacesShown);
  const full = menu.length >= limit;
  const over = menu.length - limit;
  const menuIds = menu.map((p) => p.to);
  const gridIds = grid.map((p) => p.to);
  const hiddenPages = HIDEABLE_PAGES.filter((p) => state.hidden.includes(p.to));
  const outside = OUTSIDE.filter((to) => !state.hidden.includes(to)).map((to) => byRoute.get(to)!);
  const wsPageHidden = state.hidden.includes('/workspaces');
  const ws = state.layout.workspaces;

  const announce = (msg: string) => {
    const el = liveRef.current;
    if (!el) return;
    // Cleared first so the same sentence twice is read twice.
    el.textContent = '';
    window.setTimeout(() => { el.textContent = msg; }, 30);
  };

  /** Apply a change with its toast, move focus off a control that is going away, and bring it back on Undo. */
  const change = (next: SidebarState, origin: string, focusTo: string, message: string | undefined, flash: string | null) => {
    focusNow(focusTo);
    apply(next, { message, flash, onUndo: () => focusLater(origin) });
  };

  const toGrid = (to: string) =>
    change(moveToGrid(state, to), `togrid|${to}`, neighbour(menuIds, to, 'togrid', `#${ids.menu}`), `${labelOf(to)} moved to the grid.`, to);
  const toMenu = (to: string) => {
    if (full) { announce(FULL); return; }
    change(moveToMenu(state, to), `tomenu|${to}`, neighbour(gridIds, to, 'tomenu', `#${ids.grid}`), `${labelOf(to)} moved to the menu.`, to);
  };
  const hide = (to: string, list: string[], fallback: string) =>
    change(hidePage(state, to), `hide|${to}`, neighbour(list, to, 'hide', fallback), `${labelOf(to)} hidden.`, to);
  const show = (to: string) =>
    change(showPage(state, to), `show|${to}`, neighbour(hiddenPages.map((p) => p.to), to, 'show', `#${ids.disc}`), shownMessage(state, to), to);

  /** Up (-1) or down (+1); focus stays on the control that asked (a button or, with Alt+arrow, any control in the row). */
  const move = (to: string, delta: -1 | 1, focusKey: string) => {
    const i = menuIds.indexOf(to);
    if (delta < 0 && i <= 1) { announce('Home stays first in the menu.'); return; }
    if (delta > 0 && i >= menuIds.length - 1) { announce(`${labelOf(to)} is already last.`); return; }
    const next = moveInMenu(state, to, delta);
    focusNow(focusKey);
    apply(next, { flash: to });
    const order = resolveSidebar(next).menu;
    announce(`${labelOf(to)}, position ${order.findIndex((p) => p.to === to) + 1} of ${order.length}.`);
  };
  const onMenuKey = (e: KeyboardEvent<HTMLOListElement>) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const target = e.target as HTMLElement;
    const to = target.closest<HTMLElement>('li[data-to]')?.dataset.to;
    const key = keyOf(target);
    if (!to || to === '/' || !key) return;
    e.preventDefault();
    move(to, e.key === 'ArrowUp' ? -1 : 1, key);
  };

  const setMax = (n: number) => {
    const max = Math.min(WORKSPACES_MAX_MAX, Math.max(WORKSPACES_MAX_MIN, n));
    if (max === ws.max) return;
    apply(setWorkspaces(state, { max }), { flash: 'workspaces' });
    announce(`Showing up to ${max} workspaces.`);
  };
  const onMaxKey = (e: KeyboardEvent<HTMLSpanElement>) => {
    const step: Record<string, number> = { ArrowUp: ws.max + 1, ArrowRight: ws.max + 1, ArrowDown: ws.max - 1, ArrowLeft: ws.max - 1, Home: WORKSPACES_MAX_MIN, End: WORKSPACES_MAX_MAX };
    if (!(e.key in step)) return;
    e.preventDefault();
    setMax(step[e.key]);
  };
  const toggleWorkspaces = () => {
    if (wsPageHidden) { announce('The Workspaces page is hidden, so the pane is too. Show it under Hidden pages first.'); return; }
    const on = !ws.show;
    change(setWorkspaces(state, { show: on }), 'wsshow|', 'wsshow|',
      on ? 'Workspaces shown in the sidebar.' : 'Workspaces hidden from the sidebar. The divider position is kept.', 'workspaces');
  };
  const resetDivider = () => {
    if (ws.split === null) { announce('The divider is already at the default.'); return; }
    change(setSplit(state, null), 'resetsplit|', 'resetsplit|', 'Divider reset.', 'workspaces');
  };
  const resetAll = () => {
    const next = resetSidebar();
    if (JSON.stringify(next) === JSON.stringify(state)) { announce('The sidebar already uses the default layout.'); return; }
    change(next, 'resetall|', 'resetall|', 'Sidebar reset to the default layout.', null);
  };

  return (
    <div ref={rootRef}>
      <SettingsSection
        id="navigation"
        title="Sidebar"
        description={HELP}
        actions={<Button size="sm" icon={Undo2} data-act="resetall" onClick={resetAll}>Reset to default layout</Button>}
      >
        {/* 1. In the menu: the list IS the order. */}
        <SettingsBlock
          setting="sidebarMenu"
          titleId={ids.menu}
          title={<>In the menu <span className={`ml-1 text-cap font-normal text-fg-muted ${MONO}`}>{menu.length}</span></>}
          description={<>
            Full rows at the top, in this order. Room for <b className={`font-medium text-fg-2 ${MONO}`}>{limit}</b> at this window height
            {workspacesShown ? ' with workspaces shown' : ''}.
          </>}
        >
          {over > 0 && (
            <Note>
              {over} more than fit at this height, so the Pages pane scrolls. Move {over === 1 ? 'one' : over} to the grid to see every page at once.
            </Note>
          )}
          <ol aria-label="In the menu" className="border-t border-line" onKeyDown={onMenuKey}>
            {menu.map((page, i) => page.to === '/' ? (
              <Row key={page.to} page={page} pos={1}>
                <span className="inline-flex items-center gap-1.5 pr-1 text-cap text-fg-muted">
                  <Icon icon={Lock} size="xs" />
                  Home is always first in the menu.
                </span>
              </Row>
            ) : (
              <Row key={page.to} page={page} pos={i + 1}>
                <IconButton
                  size="sm" icon={ArrowUp} label={`Move ${page.label} up`} className={ARIA_OFF}
                  data-act="up" data-to={page.to} aria-disabled={i === 1 || undefined}
                  onClick={(e) => move(page.to, -1, keyOf(e.currentTarget)!)}
                />
                <IconButton
                  size="sm" icon={ArrowDown} label={`Move ${page.label} down`} className={ARIA_OFF}
                  data-act="down" data-to={page.to} aria-disabled={i === menu.length - 1 || undefined}
                  onClick={(e) => move(page.to, 1, keyOf(e.currentTarget)!)}
                />
                <Button size="sm" data-act="togrid" data-to={page.to} aria-label={`Move to grid: ${page.label}`} onClick={() => toGrid(page.to)}>
                  Move to grid
                </Button>
                <Button size="sm" data-act="hide" data-to={page.to} aria-label={`Hide ${page.label}`} onClick={() => hide(page.to, menuIds, `#${ids.menu}`)}>
                  Hide
                </Button>
              </Row>
            ))}
          </ol>
        </SettingsBlock>

        {/* 2. In the grid. */}
        <SettingsBlock
          setting="sidebarGrid"
          titleId={ids.grid}
          title={<>In the grid <span className={`ml-1 text-cap font-normal text-fg-muted ${MONO}`}>{grid.length}</span></>}
          description="Small tiles below the menu, in a fixed order. Pages added to the app later land here."
        >
          {full && grid.length > 0 && <Note>{FULL}</Note>}
          <ul aria-label="In the grid" className="border-t border-line">
            {grid.length === 0 && (
              <li className="min-h-11 py-3 pl-1 border-b border-line text-body text-fg-muted">
                No pages in the grid. The Customize link now sits in the Pages heading of the sidebar.
              </li>
            )}
            {grid.map((page) => (
              <Row key={page.to} page={page}>
                <Button
                  size="sm" data-act="tomenu" data-to={page.to} aria-label={`Move to menu: ${page.label}`}
                  aria-disabled={full || undefined} title={full ? 'The menu is full at this window height' : undefined} className={ARIA_OFF}
                  onClick={() => toMenu(page.to)}
                >
                  Move to menu
                </Button>
                <Button size="sm" data-act="hide" data-to={page.to} aria-label={`Hide ${page.label}`} onClick={() => hide(page.to, gridIds, `#${ids.grid}`)}>
                  Hide
                </Button>
              </Row>
            ))}
          </ul>
        </SettingsBlock>

        {/* 3. Hidden pages: apart, because its scope is every device and every list. Content renders only while
            open (WebKit lays out a closed <details>' content, which the touch gate would count). */}
        <div data-setting="hiddenPages" className="py-4 space-y-3">
          <button
            type="button"
            id={ids.disc}
            aria-expanded={hiddenOpen}
            aria-controls={ids.discBody}
            onClick={() => setHiddenOpen((v) => !v)}
            className="-ml-1 flex w-full items-center gap-2 min-h-8 coarse:min-h-11 px-1 rounded-md text-note font-semibold text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Icon icon={ChevronDown} size="sm" className={`text-fg-muted transition-transform ${hiddenOpen ? '' : '-rotate-90'}`} />
            Hidden pages <span className={`text-cap font-normal text-fg-muted ${MONO}`}>({hiddenPages.length})</span>
          </button>
          {hiddenOpen && (
            <div id={ids.discBody} className="space-y-3">
              <p className="text-cap text-fg-muted">{SCOPE}</p>
              <ul aria-label="Hidden pages" className="border-t border-line">
                {hiddenPages.length === 0 && <li className="min-h-11 py-3 pl-1 border-b border-line text-body text-fg-muted">No hidden pages.</li>}
                {hiddenPages.map((page) => (
                  <Row
                    key={page.to}
                    page={page}
                    sub={<span className="shrink-0 text-cap text-fg-muted">{
                      page.to === '/workspaces' ? 'Returns as the Workspaces pane'
                        : MORE_ONLY_PAGES.includes(page.to) ? 'Returns to More only'
                          : state.layout.menu.includes(page.to) ? 'Returns to the menu' : 'Returns to the grid'
                    }</span>}
                  >
                    <Button size="sm" data-act="show" data-to={page.to} aria-label={`Show ${page.label}`} onClick={() => show(page.to)}>Show</Button>
                  </Row>
                ))}
              </ul>
              {outside.length > 0 && (
                <>
                  <div>
                    <h4 className="text-body font-semibold text-fg">Not in the menu or grid</h4>
                    <p className="text-cap text-fg-muted">These open from the More page and search. Hide them there too, or leave them.</p>
                  </div>
                  <ul aria-label="Not in the menu or grid" className="border-t border-line">
                    {outside.map((page) => (
                      <Row
                        key={page.to}
                        page={page}
                        sub={<span className="shrink-0 inline-flex items-center h-6 px-2 rounded-full border border-line text-cap text-fg-2">
                          {page.to === '/workspaces' ? 'Opens from the Workspaces pane' : 'Only in More'}
                        </span>}
                      >
                        <Button
                          size="sm" data-act="hide" data-to={page.to} aria-label={`Hide ${page.label}`}
                          onClick={() => hide(page.to, outside.map((p) => p.to), `#${ids.disc}`)}
                        >
                          Hide
                        </Button>
                      </Row>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </div>

        {/* 4. Workspaces. Off keeps the saved divider for when they come back. */}
        <SettingsBlock setting="sidebarWorkspaces" title="Workspaces">
          <div className="divide-y divide-line">
            <div className="flex items-center gap-3 min-h-13 py-2">
              <span className="min-w-0 flex-1">
                <span id={ids.wsShow} className="block text-body font-medium text-fg">Show workspaces</span>
                <span className="block text-cap text-fg-muted">A pane below Pages with your recent workspaces and their chats.</span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={ws.show && !wsPageHidden}
                aria-labelledby={ids.wsShow}
                aria-disabled={wsPageHidden || undefined}
                data-act="wsshow"
                onClick={toggleWorkspaces}
                className={`relative inline-flex shrink-0 items-center gap-2 min-h-8 coarse:min-h-11 px-1 rounded-md text-body font-medium text-fg-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${ARIA_OFF}`}
              >
                <span aria-hidden="true">{ws.show && !wsPageHidden ? 'On' : 'Off'}</span>
                <Track on={ws.show && !wsPageHidden} />
              </button>
            </div>
            {wsPageHidden ? (
              <div className="py-2">
                <Note>The Workspaces page is hidden, so the pane is too. Show it under Hidden pages to bring the pane back.</Note>
              </div>
            ) : ws.show ? (
              <>
                <div className="flex items-center gap-3 min-h-13 py-2">
                  <span className="min-w-0 flex-1">
                    <span id={ids.wsMax} className="block text-body font-medium text-fg">Show up to</span>
                    <span className="block text-cap text-fg-muted">The rest stay one click away under All workspaces.</span>
                  </span>
                  <span className="inline-flex shrink-0 items-center rounded-md border border-line-strong">
                    <IconButton
                      size="sm" icon={Minus} label="Fewer workspaces" data-act="wsmax-" className={`border-0 ${ARIA_OFF}`}
                      aria-disabled={ws.max <= WORKSPACES_MAX_MIN || undefined} onClick={() => setMax(ws.max - 1)}
                    />
                    <span
                      role="spinbutton"
                      tabIndex={0}
                      aria-labelledby={ids.wsMax}
                      aria-valuenow={ws.max}
                      aria-valuemin={WORKSPACES_MAX_MIN}
                      aria-valuemax={WORKSPACES_MAX_MAX}
                      aria-valuetext={`${ws.max} workspaces`}
                      onKeyDown={onMaxKey}
                      className={`inline-flex items-center justify-center min-w-9 h-7 coarse:h-11 px-1 border-x border-line text-body text-fg ${MONO} focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent`}
                    >
                      {ws.max}
                    </span>
                    <IconButton
                      size="sm" icon={Plus} label="More workspaces" data-act="wsmax+" className={`border-0 ${ARIA_OFF}`}
                      aria-disabled={ws.max >= WORKSPACES_MAX_MAX || undefined} onClick={() => setMax(ws.max + 1)}
                    />
                  </span>
                </div>
                <div className="flex items-center gap-3 min-h-13 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block text-body font-medium text-fg">Divider</span>
                    <span className="block text-cap text-fg-muted">
                      Drag the line between Pages and Workspaces in the sidebar to resize.
                      {ws.split === null ? ' Now at the default.' : <> Pages now take <span className={MONO}>{Math.round(ws.split * 100)}%</span>.</>}
                    </span>
                  </span>
                  <Button
                    size="sm" data-act="resetsplit" aria-disabled={ws.split === null || undefined}
                    title={ws.split === null ? 'Already at the default' : undefined} className={ARIA_OFF} onClick={resetDivider}
                  >
                    Reset divider
                  </Button>
                </div>
              </>
            ) : (
              <p className="py-2 text-cap text-fg-muted">
                Off. The divider position is kept for when you turn them back on
                {ws.split === null ? '' : <> (Pages <span className={MONO}>{Math.round(ws.split * 100)}%</span>)</>}.
              </p>
            )}
          </div>
        </SettingsBlock>
      </SettingsSection>
      <div ref={liveRef} role="status" className="sr-only" />
    </div>
  );
}

/** The switch's track: neutral when on (calm rule C1 keeps the accent for the one primary action). */
function Track({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={`relative shrink-0 w-9 h-5 rounded-full border transition-colors ${on ? 'bg-fg border-transparent' : 'bg-surface-2 border-line-strong'}`}>
      <span className={`absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-full transition-transform ${on ? 'translate-x-4 bg-bg' : 'bg-fg-muted'}`} />
    </span>
  );
}

/* -------------------------------------------------------------------- phone */

const WHERE: Record<Exclude<Place, 'hidden'>, string> = {
  menu: 'On a computer: in the menu',
  grid: 'On a computer: in the grid',
  pane: 'On a computer: its own pane',
  more: 'On a computer: only in More',
};

function PhoneSidebar({ sb }: { sb: SidebarApi }) {
  const { state, menu, grid, apply } = sb;
  const uid = useId();
  const { rootRef, focusNow, focusLater } = useFocusKeeper(state);
  const hiddenCount = HIDEABLE_PAGES.filter((p) => state.hidden.includes(p.to)).length;

  const toggle = (to: string) => {
    const hidden = state.hidden.includes(to);
    const key = `pswitch|${to}`;
    focusNow(key);
    apply(hidden ? showPage(state, to) : hidePage(state, to), {
      message: hidden ? shownMessage(state, to) : `${labelOf(to)} hidden.`,
      flash: to,
      onUndo: () => focusLater(key),
    });
  };

  return (
    <div ref={rootRef}>
      <SettingsSection id="navigation" title="Sidebar" description={PHONE_HELP}>
        <div data-setting="hiddenPages" className="py-4 first:pt-2 space-y-3">
          <div>
            <h2 className="text-title font-semibold text-fg">
              Hidden pages <span className={`text-body font-normal text-fg-muted ${MONO}`}>({hiddenCount})</span>
            </h2>
            <p className="mt-1 text-body text-fg-muted">{SCOPE}</p>
          </div>
          <div className="rounded-lg bg-surface-2 overflow-hidden">
            {HIDEABLE_PAGES.map((page) => {
              const place = placeOf(state, page.to);
              const on = place !== 'hidden';
              const descId = `${uid}-${page.to}`;
              return (
                <button
                  key={page.to}
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-label={page.label}
                  aria-describedby={descId}
                  data-act="pswitch"
                  data-to={page.to}
                  onClick={() => toggle(page.to)}
                  className="flex w-full items-center gap-3 min-h-14 px-3 py-1.5 border-t border-line first:border-t-0 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                >
                  <Icon icon={page.icon} size="md" className="text-fg-2" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-note font-medium text-fg">{page.label}</span>
                    <span id={descId} className="block text-cap text-fg-muted">{on ? WHERE[place as Exclude<Place, 'hidden'>] : 'Hidden on every device'}</span>
                  </span>
                  <span aria-hidden="true" className="text-body text-fg-2">{on ? 'Shown' : 'Hidden'}</span>
                  <Track on={on} />
                </button>
              );
            })}
          </div>
          <p className="flex items-start gap-2 text-body text-fg-2">
            <Icon icon={Info} size="sm" className="mt-0.5 text-fg-muted" />
            <span>
              Menu and grid are arranged on a computer: <span className={MONO}>{menu.length}</span> in the menu,{' '}
              <span className={MONO}>{grid.length}</span> in the grid.
            </span>
          </p>
        </div>
      </SettingsSection>
    </div>
  );
}
