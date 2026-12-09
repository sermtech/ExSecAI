import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';
import { Icon } from './Icon';

/** Keep the menu this far from the window edge. */
const EDGE = 8;

export interface ContextMenuItem {
  key: string;
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  danger?: boolean;
  /** Set: the item stays focusable and aria-disabled, shows this reason, and does nothing. */
  disabledWhy?: string;
  separatorBefore?: boolean;
}

export interface ContextMenuAnchor {
  opener: HTMLElement;
  /** Open at this window point (a right-click). */
  point?: { x: number; y: number };
  /** Open beside the opener's `aside`, level with it (a rail icon). */
  beside?: boolean;
}

/*
 * The app's ONE point-anchored context menu (right-click, "...", Shift+F10 / the Menu key).
 * Placement: beside the opener's aside, at a point, or under the opener; always clamped
 * EDGE px inside the window. Focuses the first item; ArrowUp/Down wrap, Home/End, Escape
 * and Tab close with `returnFocus` true (the CALLER refocuses the opener); a pointerdown
 * outside or a resize closes with false. Choosing an item closes first, then runs it.
 * Portalled to `document.body` on `z-overlay` so no stacking context can clip or re-anchor it.
 * A right-click-only menu is a touch bug: every item must also exist elsewhere (ui/AGENTS.md).
 */
export function ContextMenu({ label, heading, anchor, items, children, onClose, keepOpenOn, dataAttrs }: {
  label: string;
  heading?: ReactNode;
  anchor: ContextMenuAnchor;
  items: ContextMenuItem[];
  /** Extra content between the heading and the items (the sidebar's Home lock note). */
  children?: ReactNode;
  onClose: (returnFocus: boolean) => void;
  /** CSS selector: a pointerdown on a match does not close (the opener's own toggle). */
  keepOpenOn?: string;
  /** Extra data-* attributes on the panel, for a surface that must recognise this menu (the sidebar flyout). */
  dataAttrs?: Record<`data-${string}`, string>;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const { opener, point, beside } = anchor;
  const pointX = point?.x;
  const pointY = point?.y;

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const r = opener.getBoundingClientRect();
    let x: number;
    let y: number;
    if (beside) {
      // From the rail the menu opens BESIDE it, level with the icon, so it never covers the rail.
      const aside = opener.closest('aside')?.getBoundingClientRect();
      x = (aside?.right ?? r.right) + 6;
      y = r.top - 6;
    } else if (pointX !== undefined && pointY !== undefined) {
      x = pointX;
      y = pointY;
    } else {
      x = r.right - 8;
      y = r.bottom + 2;
    }
    x = Math.max(EDGE, Math.min(x, window.innerWidth - el.offsetWidth - EDGE));
    y = Math.max(EDGE, Math.min(y, window.innerHeight - el.offsetHeight - EDGE));
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [opener, pointX, pointY, beside]);

  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || panel.current?.contains(t)) return;
      if (keepOpenOn && t.closest(keepOpenOn)) return;
      onClose(false);
    };
    const resize = () => onClose(false);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', resize);
    };
  }, [onClose, keepOpenOn]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const rows = [...(panel.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = rows.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => { e.preventDefault(); rows[(n + rows.length) % rows.length]?.focus(); };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(rows.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      e.stopPropagation();
      onClose(true);
    }
  };

  return createPortal(
    <div
      ref={panel}
      role="menu"
      aria-label={label}
      data-context-menu=""
      {...dataAttrs}
      onKeyDown={onKeyDown}
      className="fixed left-0 top-0 z-overlay min-w-[220px] p-1.5 rounded-[10px] bg-surface border border-line-strong shadow-xl"
    >
      {heading && <div className="px-2.5 pt-1.5 pb-1 text-cap font-medium text-fg-muted">{heading}</div>}
      {children}
      {items.map((item) => (
        <div key={item.key} className="contents">
          {item.separatorBefore && <div role="separator" className="h-px bg-line mx-1 my-1.5" />}
          <button
            type="button"
            role="menuitem"
            aria-disabled={item.disabledWhy ? 'true' : undefined}
            onClick={item.disabledWhy ? undefined : () => { onClose(false); item.onSelect(); }}
            className={`flex items-center gap-2.5 w-full h-8 coarse:h-11 px-2.5 rounded-md whitespace-nowrap text-body text-left outline-none hover:bg-surface-2 focus-visible:bg-surface-2 ${
              item.disabledWhy ? 'text-fg-muted cursor-default' : item.danger ? 'text-err' : 'text-fg'
            }`}
          >
            {item.icon && <Icon icon={item.icon} size="sm" className={item.danger && !item.disabledWhy ? 'text-err' : 'text-fg-muted'} />}
            {item.label}
            {item.disabledWhy && <span className="ml-auto pl-3 text-cap text-fg-muted">{item.disabledWhy}</span>}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
