import { X } from 'lucide-react';
import { TOUCH_HIT, DENSE_HIT, HOVER_REVEAL } from '../ui/touch';

/**
 * A terminal row's close button, shared by the chat panel's projects pane and
 * the project page's history pane. The size and slot of a chat row's "More
 * options" button. 44x44 on a finger and always drawn there; with a mouse it is
 * hidden until the row is hovered or keyboard-focused (the row must carry
 * Tailwind's `group`), or the button itself is focused. It ENDS
 * THE SHELL -- unlike a tab's close, which only hides -- so the label says so.
 * `dense`: inside a chat navigator row, which keeps desktop density on touch
 * (ui/touch.ts DENSE_HIT); the project page's history pane keeps 44x44.
 */
export default function TerminalCloseButton({ name, onClose, dense = false }: { name: string; onClose: () => void; dense?: boolean }) {
  return (
    <button
      type="button"
      aria-label={`Close terminal ${name}`}
      title="Close terminal (ends its shell)"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className={`${dense ? DENSE_HIT : TOUCH_HIT} ${HOVER_REVEAL} focus-visible:opacity-100 grid place-items-center p-0.5 rounded-md text-fg-muted hover:bg-[var(--nav-hover-bg)] hover:text-err focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
    >
      <X className="w-3.5 h-3.5" />
    </button>
  );
}
