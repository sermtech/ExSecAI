import { OTHER_STATUS, TASK_STATUS_FILTERS, statusFilterCount } from './tasks/status-filter';

interface StatusFilterPillsProps {
  active: string;
  onChange: (status: string) => void;
  counts?: Record<string, number>;
  className?: string;
}

/**
 * Status filter as calm text tabs with a mono count (calm redesign 2026-10-27):
 * the active one sits on `bg-surface-2`, never a neon fill. The strip WRAPS
 * rather than scrolling sideways (phone rule). Sized for the POINTER: 44px on a
 * finger, desktop density with a mouse; the square `before:-inset-px` layer is
 * the hit area, because WebKit hit-tests the rounded shape (ui/AGENTS.md).
 * "All" shows the total when counts are given. "Other" holds every status the
 * named pills do not (TASKS-32); it is drawn only when it has tasks or is the
 * active filter, so the pills always add up to All.
 */
export function StatusFilterPills({ active, onChange, counts, className }: StatusFilterPillsProps) {
  return (
    <div role="group" aria-label="Filter by status" className={`flex flex-wrap gap-1 ${className ?? ''}`}>
      {TASK_STATUS_FILTERS.map(s => {
        const n = counts ? statusFilterCount(counts, s) : undefined;
        const on = active === s;
        if (s === OTHER_STATUS && !on && !n) return null;
        return (
          <button
            key={s}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(s)}
            className={`relative before:absolute before:content-[''] before:-inset-px inline-flex items-center gap-1.5 h-7 coarse:min-h-11 px-2.5 text-body rounded-md transition-colors active:scale-[0.97] whitespace-nowrap shrink-0 ${
              on ? 'bg-surface-2 text-fg font-medium' : 'text-fg-2 hover:text-fg hover:bg-surface-2'
            }`}
          >
            {s}
            {n !== undefined && <span className="font-mono tabular-nums text-mini text-fg-muted">{n}</span>}
          </button>
        );
      })}
    </div>
  );
}
