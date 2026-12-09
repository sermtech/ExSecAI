import { useRef } from 'react';
import { X, CheckCircle, AlertCircle, Info, AlertTriangle } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import { useChatPanelOpen } from '../hooks/useChatPanelOpen';
import { groupNotices } from '../hooks/useNoticeQueue';
import { SWIPE_CLASS, swipeDirection } from '../lib/swipe';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';

const ICON = { success: CheckCircle, error: AlertCircle, warning: AlertTriangle, info: Info };
const ICON_COLOR = { success: 'text-ok', error: 'text-err', warning: 'text-warn', info: 'text-accent' };

/**
 * THE TOAST REGION SITS BELOW THE SHELL CHROME (calm redesign, 2026-10-27).
 * It was `fixed top-4 right-4`, on the 52px header, so every toast covered the
 * status island, Phoenix/Rec and the chat toggle for its 5s -- and on a phone
 * the Rec stop key. It now starts under `--header-height` (which carries the
 * top safe area), clear of a docked chat panel on desktop (whose own header
 * buttons it also covered, CHAT-15), full width less a margin on a phone.
 * The card is the opaque surface with a status icon; the old 10% status tint
 * over nothing made it see-through.
 *
 * BELOW lg, WHILE THE CHAT IS OPEN, IT STANDS ON THE BOTTOM TAB BAR
 * (2026-11-09). Under the header it sat exactly where the full-width chat sheet
 * draws ITS header -- the chat switcher and the menu -- so every toast cost a
 * dismiss tap before switching chats. With the chat closed it stays under the
 * header: the bottom there holds pinned page actions (Settings' Save bar, Live
 * Assist's Start). Notices about a chat no longer toast at all
 * (`lib/chat-notice`); what is left here is app-wide. A sideways FINGER swipe
 * (the one rule in `lib/swipe`; a mouse drag is a text selection) dismisses a
 * card, and the close button is 44px on a touch screen (IconButton).
 */

export default function Toast() {
  const { toasts, hideToast } = useToast();
  const chatOpen = useChatPanelOpen();
  // Where each card's pointer went down, by card id: a swipe is judged on release.
  const swipeStart = useRef(new Map<string, { x: number; y: number }>());

  if (toasts.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="Notifications"
      className={`fixed z-toast ${chatOpen ? 'bottom-[calc(var(--tabbar-height)+env(safe-area-inset-bottom)+0.5rem)] lg:bottom-auto' : 'top-[calc(var(--header-height)+0.5rem)]'} lg:top-[calc(var(--header-height)+0.5rem)] left-3 right-3 lg:left-auto lg:right-[calc(var(--panel-docked-width,0px)+1rem)] flex flex-col items-stretch lg:items-end gap-2 pointer-events-none`}
    >
      {groupNotices(toasts).map(items => {
        const toast = items[0];
        const Icon = ICON[toast.type];
        const dismiss = () => items.forEach(t => hideToast(t.id));

        return (
          <div
            key={toast.id}
            className={`pointer-events-auto relative rounded-lg border border-line bg-surface shadow-lg pl-4 pr-2 py-2 lg:min-w-[300px] lg:max-w-[500px] ${SWIPE_CLASS}`}
            role="alert"
            aria-live="polite"
            onPointerDown={(e) => { if (e.pointerType !== 'mouse') swipeStart.current.set(toast.id, { x: e.clientX, y: e.clientY }); }}
            onPointerUp={(e) => {
              const start = swipeStart.current.get(toast.id);
              swipeStart.current.delete(toast.id);
              if (start && swipeDirection(start, { x: e.clientX, y: e.clientY })) dismiss();
            }}
          >
            <div className="flex items-center gap-3">
              <Icon className={`w-5 h-5 shrink-0 ${ICON_COLOR[toast.type]}`} aria-hidden="true" />
              <p className="text-sm text-fg flex-1">
                {toast.message}
                {items.length > 1 && <span className="ml-2 text-fg-muted tabular-nums">x{items.length}</span>}
              </p>
              {toast.action && (
                <Button
                  size="sm"
                  className="shrink-0"
                  onClick={() => { hideToast(toast.id); toast.action!.onClick(); }}
                >
                  {toast.action.label}
                </Button>
              )}
              <IconButton icon={X} size="sm" label="Dismiss" onClick={dismiss} className="shrink-0" />
            </div>
          </div>
        );
      })}
    </div>
  );
}
