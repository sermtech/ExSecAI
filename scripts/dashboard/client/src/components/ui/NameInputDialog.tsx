import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap';

export function NameInputDialog({ title, defaultValue, error, onSave, onClose }: {
  title: string;
  defaultValue?: string;
  /** Why the last save was refused, shown under the input. The caller keeps the dialog open by ignoring the `onClose` that follows `onSave`. */
  error?: string;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(defaultValue || '');
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // The text input is first in the DOM, so the trap's initial focus lands on it
  // -- the same place the `autoFocus` attribute below already put it.
  useFocusTrap(dialogRef);
  useEffect(() => {
    function handler(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);
  // Portalled (LIBA-07), like every overlay primitive: a `fixed inset-0`
  // scrim inside a transformed or `container-type` ancestor stops short.
  return createPortal(
    <div
      className="fixed inset-0 z-modal flex items-center justify-center bg-scrim"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="bg-[var(--bg-secondary)] rounded-2xl p-6 w-full max-w-sm border border-[var(--border-default)] shadow-2xl"
      >
        <h3 id={titleId} className="text-sm font-semibold text-[var(--text-primary)] mb-4">{title}</h3>
        <input
          type="text"
          value={value}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && value.trim()) { onSave(value.trim()); onClose(); } }}
          autoFocus
          className="w-full bg-[var(--nav-hover-bg)] border border-[var(--border-hover)] rounded-lg px-3 py-2 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)] mb-4"
        />
        {error && <p role="alert" className="-mt-2 mb-4 text-xs text-err">{error}</p>}
        <div className="flex gap-2 justify-end">
          <button onClick={onClose} className="px-4 py-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-press duration-100 active:scale-[0.97]">
            Cancel
          </button>
          <button
            onClick={() => { if (value.trim()) { onSave(value.trim()); onClose(); } }}
            disabled={!value.trim()}
            className="px-4 py-2 text-xs font-medium rounded-lg bg-[var(--accent-primary)] text-[var(--on-accent)] disabled:opacity-40 hover:opacity-90 transition-press duration-100 active:scale-[0.97]"
          >
            Save
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
