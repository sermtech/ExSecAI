import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowUp, EyeOff, Grip, Lock, SlidersHorizontal } from 'lucide-react';
import { allPages } from '../../lib/nav-groups';
import { hidePage, menuLimit, moveToGrid, moveToMenu, type SidebarState } from '../../lib/sidebar-layout';
import type { ApplyOptions } from '../../hooks/useSidebarLayout';
import { ContextMenu, type ContextMenuItem } from '../ui/ContextMenu';
import { Icon } from '../ui/Icon';
import { CUSTOMIZE_HREF, type PageMenuTarget } from './sidebar-items';

const labelOf = (to: string) => allPages.find((p) => p.to === to)?.label ?? to;
const onRoute = (pathname: string, to: string) =>
  to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`);

/*
 * The page context menu (right-click, "...", Shift+F10 or the Menu key on a menu
 * row, grid tile or rail icon): Move to grid / Move to menu / Hide page /
 * Customize sidebar... Every move goes through `apply()` with an Undo toast, the
 * same path Settings > Sidebar uses, so this is a shortcut and never the only
 * way. Move to menu is disabled (aria-disabled, still focusable) when the menu
 * already holds what fits at this window height. Home is locked first.
 *
 * Rendered by the shared `ui/ContextMenu` (placement, keys, portal).
 */
export function SidebarContextMenu({ target, state, menuCount, workspacesOn, apply, onClose, onDone }: {
  target: PageMenuTarget;
  state: SidebarState;
  menuCount: number;
  workspacesOn: boolean;
  apply: (next: SidebarState, opts?: ApplyOptions) => void;
  /** Close; `returnFocus` puts focus back on the row the menu was opened from. */
  onClose: (returnFocus: boolean) => void;
  /** A change was applied to this page: the sidebar refocuses it where it now sits. */
  onDone: (to: string) => void;
}) {
  const { to } = target;
  const label = labelOf(to);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const inMenu = state.layout.menu.includes(to);
  const full = menuCount >= menuLimit(window.innerHeight, workspacesOn);

  // `ContextMenu` has already called onClose(false) before it runs an item.
  const done = (next: SidebarState, opts: ApplyOptions) => {
    apply(next, { ...opts, flash: to, onUndo: () => onDone(to) });
    onDone(to);
  };
  const toGrid = () => done(moveToGrid(state, to), { message: `${label} moved to the grid.` });
  // Never runs while full: the item is then disabled, and ContextMenu does not run a disabled item.
  const toMenu = () => done(moveToMenu(state, to), { message: `${label} moved to the menu.` });
  const hide = () => done(hidePage(state, to), {
    message: onRoute(pathname, to) ? `${label} is hidden. Still open here.` : `${label} hidden.`,
  });
  const customize = () => navigate(CUSTOMIZE_HREF);

  const items: ContextMenuItem[] = [];
  if (to !== '/') {
    items.push(inMenu
      ? { key: 'grid', label: 'Move to grid', icon: Grip, onSelect: toGrid }
      : { key: 'menu', label: 'Move to menu', icon: ArrowUp, onSelect: toMenu, disabledWhy: full ? 'Menu is full' : undefined });
    items.push({ key: 'hide', label: 'Hide page', icon: EyeOff, onSelect: hide });
  }
  items.push({ key: 'customize', label: 'Customize sidebar...', icon: SlidersHorizontal, onSelect: customize, separatorBefore: true });

  return (
    <ContextMenu
      label={`${label} options`}
      heading={label}
      anchor={target}
      items={items}
      onClose={onClose}
      // Its own "..." toggles it; closing here first would reopen it on the click.
      keepOpenOn={`[data-page-menu-button="${to}"]`}
      dataAttrs={{ 'data-sidebar-context-menu': '' }}
    >
      {to === '/' && (
        <div className="flex items-center gap-2 px-2.5 pt-1 pb-1.5 text-cap text-fg-muted max-w-[260px]">
          <Icon icon={Lock} size="xs" />
          Home is always first in the menu.
        </div>
      )}
    </ContextMenu>
  );
}
