import { useEffect, useState } from 'react';
import { X } from 'lucide-react';

import { getCardMeta, readTodoItems, type CardField } from './cardRegistry';
import type { BoardCard } from './types';

interface CardEditModalProps {
  card: BoardCard;
  onSave: (data: Record<string, unknown>) => void;
  onClose: () => void;
}

/**
 * ONE form for every card type, built from `meta.fields`.
 *
 * The deleted `learn/CardEditModal.tsx` hand-wrote a form per type, which put a
 * second switch on `card.type` into the tree -- so "add a card type" was two
 * edits, and the second one was easy to forget. Driving the form from the
 * registry keeps the count at one.
 */

/** Field value -> the string the textarea/input shows. */
function toText(field: CardField, data: Record<string, unknown>): string {
  if (field.kind === 'lines') {
    return readTodoItems(data).map((i) => i.text).join('\n');
  }
  const v = data[field.key];
  return typeof v === 'string' ? v : '';
}

/** The string the user typed -> the value stored in `data`. */
function fromText(field: CardField, text: string, data: Record<string, unknown>): unknown {
  if (field.kind !== 'lines') return text;
  // Keep each surviving item's done state, matched by position -- retyping the
  // third line must not untick the first two.
  const previous = readTodoItems(data);
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, i) => ({ text: line, done: previous[i]?.done ?? false }));
}

export default function CardEditModal({ card, onSave, onClose }: CardEditModalProps) {
  const meta = getCardMeta(card.type);
  const [draft, setDraft] = useState<Record<string, string>>(() => {
    const seed: Record<string, string> = {};
    for (const field of meta?.fields ?? []) seed[field.key] = toText(field, card.data);
    return seed;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!meta) return null;
  const Icon = meta.icon;

  const save = () => {
    const next: Record<string, unknown> = { ...card.data };
    for (const field of meta.fields) next[field.key] = fromText(field, draft[field.key] ?? '', card.data);
    onSave(next);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-primary)]/70 p-6 backdrop-blur-sm"
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Edit ${meta.label} card`}
        className="flex max-h-full w-[min(560px,100%)] flex-col overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-secondary)] shadow-[0_30px_70px_-30px_rgba(0,0,0,0.95)]"
      >
        <header className="flex shrink-0 items-center gap-2.5 border-b border-[var(--border-default)] bg-[var(--surface-wash)] px-4 py-3">
          <Icon className="h-4 w-4" style={{ color: meta.accent }} />
          <h2 className="text-cap font-semibold uppercase tracking-[0.14em] text-[var(--text-secondary)]">
            {meta.label}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="ml-auto grid h-7 w-7 place-items-center rounded-md text-[var(--text-muted)] transition-press hover:bg-[var(--nav-hover-bg)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-auto p-4">
          {meta.fields.map((field) => (
            <label key={field.key} className="flex flex-col gap-1.5">
              <span className="text-micro font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                {field.label}
              </span>
              {field.kind === 'multiline' || field.kind === 'lines' ? (
                <textarea
                  value={draft[field.key] ?? ''}
                  placeholder={field.placeholder}
                  onChange={(e) => setDraft((d) => ({ ...d, [field.key]: e.target.value }))}
                  rows={field.kind === 'lines' ? 6 : 8}
                  className="resize-y rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2 font-mono text-body leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                />
              ) : (
                <input
                  type={field.kind === 'url' ? 'url' : 'text'}
                  value={draft[field.key] ?? ''}
                  placeholder={field.placeholder}
                  onChange={(e) => setDraft((d) => ({ ...d, [field.key]: e.target.value }))}
                  className="rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2 text-body text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                />
              )}
            </label>
          ))}
        </div>

        <footer className="flex shrink-0 justify-end gap-2 border-t border-[var(--border-default)] px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-[var(--border-default)] px-3 py-1.5 text-body font-medium text-[var(--text-secondary)] transition-press hover:bg-[var(--nav-hover-bg)] hover:text-[var(--text-primary)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            className="rounded-md bg-[var(--accent-primary)] px-3.5 py-1.5 text-body font-semibold text-[var(--on-accent)] transition-press hover:bg-[var(--accent-primary-hover)]"
          >
            Save
          </button>
        </footer>
      </div>
    </div>
  );
}
