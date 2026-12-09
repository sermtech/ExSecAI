import { useEffect, useRef, type RefObject } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { MoreHorizontal, SlidersHorizontal } from 'lucide-react';
import type { NavPage } from '../../lib/nav-groups';
import { Icon } from '../ui/Icon';
import { HOVER_REVEAL } from '../ui/touch';
import { CUSTOMIZE_HREF, pageMenuHandlers, type PageItemContext } from './sidebar-items';

/** Scroll a flashed item into its pane so the highlight is seen. */
function useFlashInView(flashed: boolean) {
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (flashed) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [flashed]);
  return ref;
}

/** The "..." that shows on hover or focus; the same menu as a right-click. */
function MoreButton({ to, label, ctx, anchor, tile }: {
  to: string; label: string; ctx: PageItemContext; anchor: RefObject<HTMLAnchorElement | null>; tile?: boolean;
}) {
  const open = ctx.menuFor === to;
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label={`${label} options`}
      data-page-menu-button={to}
      onClick={() => (open ? ctx.closeMenu() : anchor.current && ctx.openMenu({ to, opener: anchor.current }))}
      className={`absolute grid place-items-center rounded-md text-fg-muted hover:bg-line hover:text-fg transition-opacity ${
        tile ? 'top-[3px] right-[3px] w-[22px] h-[22px]' : 'right-1 top-1/2 -translate-y-1/2 w-6 h-6'
      } ${open ? '' : HOVER_REVEAL}`}
    >
      <Icon icon={MoreHorizontal} size={tile ? 'xs' : 'sm'} />
    </button>
  );
}

/** A menu row: 32px with a mouse, 44px on a finger; Tasks keeps its pending count. */
export function MenuRow({ page, count, ctx }: { page: NavPage; count?: number; ctx: PageItemContext }) {
  const flashed = ctx.flash === page.to;
  const ref = useFlashInView(flashed);
  const held = ctx.menuFor === page.to;
  return (
    <div className="group relative shrink-0">
      <NavLink
        ref={ref}
        to={page.to}
        end={page.to === '/'}
        {...pageMenuHandlers(page.to, ctx)}
        className={({ isActive }) => `flex items-center gap-2.5 h-8 coarse:h-11 px-2.5 rounded-lg text-body transition-colors ${
          isActive ? 'bg-surface-2 text-fg font-medium' : held ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:bg-surface-2 hover:text-fg'
        } ${flashed ? 'sb-flash' : ''}`}
      >
        <Icon icon={page.icon} size="sm" />
        <span className="truncate">{page.label}</span>
        {count !== undefined && count > 0 && (
          <span className="ml-auto coarse:mr-7 font-mono text-cap font-normal text-fg-muted tabular-nums fine:group-hover:invisible fine:group-focus-within:invisible" title={`${count} pending`}>
            {count}
          </span>
        )}
      </NavLink>
      <MoreButton to={page.to} label={page.label} ctx={ctx} anchor={ref} />
    </div>
  );
}

/** A grid tile: icon over a 12px label of at most two lines, never clipped sideways. */
export function PageTile({ page, ctx }: { page: NavPage; ctx: PageItemContext }) {
  const flashed = ctx.flash === page.to;
  const ref = useFlashInView(flashed);
  const held = ctx.menuFor === page.to;
  return (
    <div className="group relative flex min-w-0">
      <NavLink
        ref={ref}
        to={page.to}
        {...pageMenuHandlers(page.to, ctx)}
        className={({ isActive }) => `flex flex-col items-center gap-1 w-full min-h-12 pt-[7px] pb-1.5 px-0.5 rounded-lg text-center transition-colors ${
          isActive ? 'bg-surface-2 text-fg font-medium' : held ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:bg-surface-2 hover:text-fg'
        } ${flashed ? 'sb-flash' : ''}`}
      >
        <Icon icon={page.icon} size="sm" />
        <span className="text-cap leading-[15px] max-w-full line-clamp-2 [overflow-wrap:normal] hyphens-none">{page.label}</span>
      </NavLink>
      <MoreButton to={page.to} label={page.label} ctx={ctx} anchor={ref} tile />
    </div>
  );
}

/** The icon grid: 3 columns at 264px (measured in the mock: every label fits in two lines). */
export function PageGrid({ pages, ctx }: { pages: NavPage[]; ctx: PageItemContext }) {
  return (
    <div data-testid="sidebar-grid" className="grid grid-cols-3 gap-0.5 items-stretch">
      {pages.map((p) => <PageTile key={p.to} page={p} ctx={ctx} />)}
    </div>
  );
}

/** The quiet way into Settings > Sidebar, after the grid (or in the Pages heading when the grid is empty). */
export function CustomizeLink({ inHeading = false, onClick }: { inHeading?: boolean; onClick?: () => void }) {
  return (
    <Link
      to={CUSTOMIZE_HREF}
      onClick={onClick}
      data-sidebar-fallback=""
      className={`inline-flex items-center gap-1.5 rounded-md text-cap text-fg-muted hover:text-fg hover:bg-surface-2 ${
        inHeading ? 'h-6 px-1.5 font-normal' : 'self-start h-7 px-2 mt-1 ml-0.5'
      }`}
    >
      <Icon icon={SlidersHorizontal} size="xs" />
      Customize
    </Link>
  );
}
