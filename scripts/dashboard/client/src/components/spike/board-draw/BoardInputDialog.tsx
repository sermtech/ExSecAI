import { useEffect, useId, useRef, useState } from 'react';
import { useFocusTrap } from '../../../hooks/useFocusTrap';

export interface BoardDialogField {
  name: string;
  label: string;
  placeholder: string;
  multiline?: boolean;
  required?: boolean;
}

/**
 * One small dialog for the three things the board asks the owner to type: a
 * note's body, a link card's url + title, and a video url.
 *
 * components/ui/NameInputDialog is the app's single-field equivalent and is
 * reused where it fits elsewhere; it does not fit here because a note needs a
 * textarea and a link card needs two fields. The focus trap is NOT re-written --
 * it comes from the shared useFocusTrap hook, which is the part that would
 * actually be wrong if duplicated.
 */
export default function BoardInputDialog({ title, hint, fields, submitLabel, onSubmit, onClose }: {
  title: string;
  hint?: string;
  fields: BoardDialogField[];
  submitLabel: string;
  onSubmit: (values: Record<string, string>) => void;
  onClose: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.name, ''])));
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useFocusTrap(dialogRef);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const complete = fields.every((f) => f.required === false || values[f.name]?.trim());
  const submit = () => {
    if (!complete) return;
    onSubmit(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()])));
    onClose();
  };

  const inputClass = 'w-full bg-[var(--bg-input)] border border-[var(--border-hover)] rounded-lg px-3 py-2 text-body '
    + 'text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--border-focus)]';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="board-rise w-full max-w-md rounded-2xl border border-[var(--border-default)] bg-[var(--bg-secondary)] p-5 shadow-2xl"
        style={{ backdropFilter: 'blur(20px)' }}
      >
        <h3 id={titleId} className="text-note font-semibold text-[var(--text-primary)]">{title}</h3>
        {hint && <p className="mt-1 text-mini text-[var(--text-muted)] leading-snug">{hint}</p>}

        <div className="mt-4 flex flex-col gap-3">
          {fields.map((field, i) => (
            <label key={field.name} className="flex flex-col gap-1">
              <span className="text-micro uppercase tracking-[0.16em] text-[var(--text-muted)]">{field.label}</span>
              {field.multiline ? (
                <textarea
                  rows={4}
                  autoFocus={i === 0}
                  value={values[field.name]}
                  placeholder={field.placeholder}
                  onChange={(e) => setValues((v) => ({ ...v, [field.name]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(); }}
                  className={`${inputClass} resize-none`}
                />
              ) : (
                <input
                  type="text"
                  autoFocus={i === 0}
                  value={values[field.name]}
                  placeholder={field.placeholder}
                  onChange={(e) => setValues((v) => ({ ...v, [field.name]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
                  className={inputClass}
                />
              )}
            </label>
          ))}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-2 rounded-lg text-cap text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!complete}
            className="px-4 py-2 rounded-lg text-cap font-medium bg-[var(--accent-primary)] text-[var(--on-accent)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-40 transition-press duration-100 active:scale-[0.97]"
          >
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
