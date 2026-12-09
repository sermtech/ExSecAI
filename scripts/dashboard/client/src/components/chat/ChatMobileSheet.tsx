import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export interface ChatMobileSheetProps {
  /** "Chats" for the navigator, the project name for the explorer. */
  title: string;
  onClose: () => void;
  /** aria-label / title for the Close button, e.g. "Close chats" / "Close files". */
  closeLabel: string;
  children: ReactNode;
}

/**
 * The phone sheet's own 48px header: title + a 44x44 Close button, opaque
 * (var(--bg-primary), never the panes' translucent var(--bg-secondary) --
 * see components/chat/AGENTS.md "phone rails become sheets") so the chat
 * behind it never bleeds through. `children` is the pane's own content
 * (ChatNavigator / ChatSidePane) unchanged -- this only adds the header a
 * bare overlay was missing, it does not replace the pane's own tabs/filters.
 *
 * Escape closing this (and the desktop overlay placement) is ChatPanel's ONE
 * listener, not one per sheet instance -- two listeners on the same open
 * pane would toggle it closed and immediately back open.
 *
 * ACCESSIBILITY (2026-09-27): `role="dialog"` + `aria-modal="true"` +
 * `aria-labelledby` naming the title, focuses its own Close button on mount
 * and gives focus back to whatever had it before on unmount -- the same two
 * halves `useFocusTrap` gives a desktop dialog, hand-rolled here because this
 * is not a `useFocusTrap` consumer (Tab wrapping inside the sheet is not part
 * of this fix). NOT done: marking the covered chat `inert` while a sheet is
 * open. ChatPanel's chat surface is ALWAYS mounted (never unmounted, so the
 * terminal's PTY survives), and this component has no reference to that
 * sibling region to mark -- doing it correctly needs a ChatPanel-level change
 * this fix does not make. Skipped rather than guessed at.
 */
export default function ChatMobileSheet({ title, onClose, closeLabel, children }: ChatMobileSheetProps) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previouslyFocused.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => { previouslyFocused.current?.focus(); };
  }, []);

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="absolute inset-0 z-50 flex flex-col min-h-0 bg-[var(--bg-primary)]">
      <div className="shrink-0 h-12 flex items-center gap-2 px-3 border-b border-[var(--border-default)]">
        <span id={titleId} className="flex-1 min-w-0 truncate text-body font-semibold text-[var(--text-primary)]">{title}</span>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          title={closeLabel}
          className="touch-compact relative before:absolute before:content-[''] before:-inset-px w-11 h-11 shrink-0 grid place-items-center rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          <X className="w-5 h-5" />
        </button>
      </div>
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {children}
      </div>
    </div>
  );
}
