import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap';

export function ConfirmDialog({ title, message, confirmLabel = 'Confirm', onConfirm, onClose }: {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const messageId = useId();
  // The trap also OWNS the initial focus, which is why the hand-rolled
  // "auto-focus Cancel" effect that used to live here is gone: Cancel is first
  // in the DOM, so the trap lands on it anyway and the safe-default property is
  // preserved by DOM order rather than by a second mechanism that could drift.
  useFocusTrap(dialogRef);
  useEffect(() => {
    function handler(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);
  // Portalled (LIBA-07): an ancestor with a transform or `container-type`
  // would otherwise become the containing block of this `fixed inset-0` scrim.
  return createPortal(
    <div
      className="fixed inset-0 z-modal flex items-center justify-center bg-scrim"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      {/*
        alertdialog, not dialog: this component is only ever used for a
        destructive confirmation (its accent is the red button), and the role
        tells a screen reader to announce the message rather than wait to be
        asked.
      */}
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        className="bg-[var(--bg-secondary)] rounded-2xl p-6 w-full max-w-sm border border-[var(--border-default)] shadow-2xl"
      >
        <h3 id={titleId} className="text-sm font-semibold text-[var(--text-primary)] mb-2">{title}</h3>
        <p id={messageId} className="text-xs text-[var(--text-secondary)] mb-6">{message}</p>
        <div className="flex gap-2 justify-end">
          <button onClick={onClose} className="px-4 py-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-press duration-100 active:scale-[0.97]">
            Cancel
          </button>
          <button
            onClick={() => { onConfirm(); onClose(); }}
            className="px-4 py-2 text-xs font-medium rounded-lg bg-red-500/20 text-red-400 hover:bg-red-500/30 transition-press duration-100 active:scale-[0.97]"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
