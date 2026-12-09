import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { IconButton } from '../ui/IconButton';

/** The rail is 48px; the flyout opens 6px beside it. */
const LEFT = 54;
const EDGE = 12;

/*
 * A rail flyout (approved mock round 2): the All pages grid or the Workspaces
 * list, opened beside its rail button and level with it. A non-modal dialog:
 * it takes focus on open, closes on Escape (focus back to its button), on a
 * click outside it, and when a link inside it is followed. A context menu
 * opened from one of its tiles does not count as outside.
 *
 * Portalled to `document.body` on `z-overlay` (never inside the shell's
 * stacking contexts).
 */
export function SidebarFlyout({ label, count, anchor, actions, onClose, children }: {
  label: string;
  count: number;
  anchor: HTMLElement;
  actions?: ReactNode;
  /** `returnFocus`: put focus back on the rail button (Escape, the close button). */
  onClose: (returnFocus: boolean) => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const vh = window.innerHeight;
    el.style.maxHeight = `${vh - 2 * EDGE}px`;
    let top = anchor.getBoundingClientRect().top - 4;
    if (top + el.offsetHeight > vh - EDGE) top = Math.max(EDGE, vh - EDGE - el.offsetHeight);
    el.style.top = `${top}px`;
    el.querySelector<HTMLElement>('[data-flyout-body] a, [data-flyout-body] button')?.focus();
  }, [anchor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(true); }
    };
    const outside = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || panel.current?.contains(t) || anchor.contains(t) || t.closest('[data-sidebar-context-menu]')) return;
      onClose(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label={label}
      onClick={(e) => { if ((e.target as Element).closest('a')) onClose(false); }}
      style={{ left: LEFT }}
      className="fixed top-0 z-overlay w-[272px] flex flex-col overflow-hidden bg-surface border border-line-strong rounded-xl shadow-xl"
    >
      <div className="shrink-0 flex items-center gap-1.5 h-10 pl-3.5 pr-1.5 border-b border-line">
        <span className="text-body font-semibold text-fg">{label}</span>
        <span className="font-mono text-cap text-fg-muted tabular-nums">{count}</span>
        <span className="flex-1" />
        {actions}
        <IconButton label="Close" size="sm" onClick={() => onClose(true)} icon={X} />
      </div>
      <div data-flyout-body className="sb-pane-body flex-1 min-h-0 overflow-y-auto flex flex-col gap-0.5 pt-1.5 pb-2 pl-2 pr-0.5">
        {children}
      </div>
    </div>,
    document.body,
  );
}
