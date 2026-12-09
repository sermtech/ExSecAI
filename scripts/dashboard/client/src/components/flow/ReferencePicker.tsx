import { useState } from 'react';
import { X } from 'lucide-react';

import { referenceText, type ReferenceGroup } from '../../lib/references';
import { INPUT } from './shared';

/**
 * n8n's "drag from the input panel", as a list: everything a `{{ reference }}` in
 * THIS setting may name -- the ancestors' fields (from the selected run or
 * preview), the trigger, `item` only where the loader allows it, dates, the
 * previous run, and the files in `rules/` and `templates/`.
 *
 * It only PICKS. Inserting at the cursor is the field's job (it owns the text
 * box), and which groups exist is `lib/references.ts`'s (one rule, mirrored from
 * the engine). Choosing calls `onInsert` with the expression WITHOUT braces; the
 * caller wraps it, so a test of the picker never depends on the wrapping.
 */
export default function ReferencePicker({ groups, onInsert, onClose }: {
  groups: ReferenceGroup[];
  onInsert: (expr: string) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState('');
  const needle = filter.trim().toLowerCase();
  const shown = groups
    .map((g) => ({ ...g, entries: g.entries.filter((e) => needle === '' || e.expr.toLowerCase().includes(needle)) }))
    // A group with no entries survives only with its note and only while unfiltered: it is how
    // the picker says "nothing here yet, and here is where to make it".
    .filter((g) => g.entries.length > 0 || (needle === '' && g.note !== undefined));

  return (
    <div
      role="dialog"
      aria-label="insert reference"
      className="mt-1 rounded-lg border border-line bg-surface p-2 shadow-lg"
    >
      <div className="mb-1.5 flex items-center gap-1.5">
        <input
          aria-label="filter references"
          placeholder="filter"
          className={INPUT}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button
          type="button"
          aria-label="close references"
          onClick={onClose}
          className="rounded-md p-1 text-fg-muted hover:bg-[var(--surface-wash)] hover:text-fg"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="max-h-56 space-y-2 overflow-y-auto">
        {shown.length === 0 && (
          <p className="text-micro leading-snug text-fg-muted">Nothing to reference here yet.</p>
        )}
        {shown.map((g) => (
          <div key={g.title}>
            <div className="mb-0.5 text-cap font-semibold text-fg-2">{g.title}</div>
            <div className="flex flex-wrap gap-1">
              {g.entries.map((e) => (
                <button
                  key={e.expr}
                  type="button"
                  title={referenceText(e.expr)}
                  onClick={() => onInsert(e.expr)}
                  className="rounded-[4px] border border-line bg-[var(--surface-wash)] px-1.5 py-0.5 font-mono text-micro text-fg-2 hover:border-line-strong hover:text-fg"
                >
                  {e.label}
                </button>
              ))}
            </div>
            {g.note && <p className="mt-0.5 text-micro text-fg-muted">{g.note}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}
