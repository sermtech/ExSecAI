import { ListTree, Columns3 } from 'lucide-react';
import { Icon } from '../ui/Icon';

export type FilesViewMode = 'tree' | 'columns';

const OPTIONS: { mode: FilesViewMode; label: string; icon: typeof ListTree }[] = [
  { mode: 'tree', label: 'Tree', icon: ListTree },
  { mode: 'columns', label: 'Columns', icon: Columns3 },
];

interface FilesViewSwitchProps {
  view: FilesViewMode;
  onChange: (view: FilesViewMode) => void;
  /** Icon-only (used in tight toolbars / mobile). */
  compact?: boolean;
}

/**
 * Segmented Tree | Columns control, shared by the tree explorer and column view.
 * The segments are square and share one rounded, overflow-hidden housing (the
 * ScheduleViewToggle pattern), so no segment overlaps another and WebKit's
 * rounded hit-test never takes a segment's corner. On a finger each segment is
 * 44px tall and at least 48px wide: at exactly 44 the gate's corner probe lands
 * inside the housing's rounded corner and belongs to the housing.
 */
export default function FilesViewSwitch({ view, onChange, compact }: FilesViewSwitchProps) {
  return (
    <div
      role="radiogroup"
      aria-label="File view mode"
      className="flex shrink-0 rounded-md border border-line overflow-hidden"
    >
      {OPTIONS.map(({ mode, label, icon }, i) => {
        const active = view === mode;
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={label}
            title={`${label} view`}
            onClick={() => onChange(mode)}
            className={`flex items-center justify-center gap-1.5 h-7 coarse:min-h-11 coarse:min-w-12 px-2 text-cap font-medium transition-colors active:opacity-70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
              i > 0 ? 'border-l border-line' : ''
            } ${active ? 'bg-surface-2 text-fg' : 'text-fg-muted hover:text-fg hover:bg-surface-2'}`}
          >
            {compact && <Icon icon={icon} size="sm" />}
            {!compact && <span>{label}</span>}
          </button>
        );
      })}
    </div>
  );
}
