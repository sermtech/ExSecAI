import { useId, useState } from 'react';
import { ChevronRight, RotateCcw } from 'lucide-react';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import type { TrashItem } from '../lib/api/skills';

/**
 * The "Recently deleted" disclosure shared by /agents and /skills: one quiet row
 * that names the count and opens to the trashed items, each with Restore. It is
 * collapsed by default because it is a recovery path, not something to read on
 * every visit -- the count on the closed row still says it is there.
 */
export default function RecentlyDeleted({ items, kind, onRestore, restoring }: {
  items: TrashItem[];
  /** "agent" or "skill": names the Restore button's title. */
  kind: string;
  onRestore: (name: string) => void;
  restoring: boolean;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <section className="rounded-xl border border-line bg-surface overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(o => !o)}
        className="flex w-full items-center gap-2 min-h-11 coarse:min-h-14 px-3 text-left text-body text-fg-2 hover:bg-surface-2 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <span className="flex-1">
          Recently deleted <span className="font-mono tabular-nums text-fg-muted">({items.length})</span>
        </span>
        <Icon icon={ChevronRight} size="sm" className={`text-fg-muted transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <ul id={listId} className="divide-y divide-line border-t border-line">
          {items.map((t) => (
            <li key={`${t.name}-${t.stamp}`} className="flex items-center justify-between gap-2 min-h-11 px-3">
              <span className="min-w-0 truncate font-mono text-cap text-fg-2" title={t.name}>{t.name}</span>
              <Button
                variant="ghost"
                size="sm"
                icon={RotateCcw}
                onClick={() => onRestore(t.name)}
                disabled={restoring}
                aria-label={`Restore ${t.name}`}
                title={`Restore ${kind}`}
                className="shrink-0"
              >
                Restore
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
