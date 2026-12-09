import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';

/**
 * Themed prompt/confirm dialog for file actions (new / rename / delete). Shared
 * by the tree explorer and the column view. Replaces native window.prompt /
 * window.confirm, which are unstyled, main-thread-blocking, and look broken on
 * mobile. Extracted from FileTreePanel so both browsers stay in sync.
 */
export interface FileActionDialogState {
  /** Unique per-open id; use as the React key so the field resets each time. */
  nonce: number;
  kind: 'prompt' | 'confirm';
  title: string;
  message?: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: (value: string) => void;
}

export function FileActionDialog({ state, onClose }: { state: FileActionDialogState; onClose: () => void }) {
  const [value, setValue] = useState(state.initialValue ?? '');
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // Declared BEFORE the effect below on purpose. Effects run in declaration
  // order, so the trap's generic "focus the first thing" lands first and the
  // deliberate choice underneath it -- the text field; Cancel for a destructive
  // confirmation, so a reflexive Enter backs out instead of deleting (CODE-16);
  // Confirm for a harmless one -- still gets the last word.
  useFocusTrap(dialogRef);

  useEffect(() => {
    if (state.kind === 'prompt') { inputRef.current?.focus(); inputRef.current?.select(); }
    else if (state.danger) cancelRef.current?.focus();
    else confirmRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [state.kind, state.danger, onClose]);

  const canConfirm = state.kind === 'confirm' || value.trim().length > 0;
  const submit = () => {
    if (!canConfirm) return;
    state.onConfirm(state.kind === 'prompt' ? value.trim() : '');
    onClose();
  };

  return createPortal(
    <div className="fixed inset-0 z-toast flex items-center justify-center bg-scrim p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        role={state.danger ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-label={state.title}
        className="w-full max-w-sm rounded-lg border border-line bg-bg shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 pt-3.5 pb-1.5 text-body font-semibold text-fg">{state.title}</div>
        {state.message && <div className="px-4 pb-2 text-cap text-fg-2">{state.message}</div>}
        {state.kind === 'prompt' && (
          <div className="px-4 pb-1">
            <Input
              ref={inputRef}
              aria-label={state.title}
              value={value}
              placeholder={state.placeholder}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); submit(); }
                else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
              }}
            />
          </div>
        )}
        <div className="flex justify-end gap-2 px-4 py-3">
          <Button ref={cancelRef} size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button ref={confirmRef} size="sm" variant={state.danger ? 'danger' : 'primary'} onClick={submit} disabled={!canConfirm}>
            {state.confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
