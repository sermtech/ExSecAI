import type { KeyboardEvent, MouseEvent } from 'react';

/** Where the context menu should open: at the pointer, below the row, or beside the rail. */
export interface PageMenuTarget {
  to: string;
  opener: HTMLElement;
  point?: { x: number; y: number };
  beside?: boolean;
}

/** What every page item needs from the sidebar: the menu opener, which menu is open, the flashed item. */
export interface PageItemContext {
  openMenu: (t: PageMenuTarget) => void;
  closeMenu: () => void;
  menuFor: string | null;
  flash: string | null;
}

/** Settings > Sidebar (the section id stays `navigation`, so deep links keep working). */
export const CUSTOMIZE_HREF = '/settings?section=navigation';

/**
 * Right-click, Shift+F10 and the Menu key open the page's context menu. The
 * pointer position is used when there is one; the keyboard opens it under the
 * row (or beside the rail, `beside`).
 */
export function pageMenuHandlers(to: string, ctx: PageItemContext, beside = false) {
  return {
    'data-sidebar-page': to,
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      e.preventDefault();
      ctx.openMenu({ to, opener: e.currentTarget, point: { x: e.clientX, y: e.clientY }, beside });
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        ctx.openMenu({ to, opener: e.currentTarget, beside });
      }
    },
  };
}
