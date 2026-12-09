/**
 * The calm segmented control for Live Assist: one tinted housing, the active
 * segment a raised surface (prototype `.seg`). 28px with a mouse, 44px on a finger.
 * The housing's 2px padding keeps every segment off its rounded corners, and each
 * segment carries a square `before:-inset-px` hit layer, so WebKit's rounded
 * hit-test never hands a segment's corner to the housing.
 *
 * `role="tablist"` when the segments switch a panel, `"group"` (aria-pressed
 * buttons) when they set a filter.
 */
export interface Segment<K extends string> {
  key: K;
  label: string;
  /** Shown beside the label in mono; omitted when undefined or 0. */
  count?: number;
}

export default function SegmentedControl<K extends string>({
  label,
  segments,
  value,
  onChange,
  kind = 'tablist',
  full = false,
}: {
  label: string;
  segments: Segment<K>[];
  value: K;
  onChange: (key: K) => void;
  kind?: 'tablist' | 'group';
  /** Stretch to the container, segments sharing the width (phone). */
  full?: boolean;
}) {
  return (
    <div
      role={kind}
      aria-label={label}
      className={`${full ? 'flex w-full' : 'inline-flex'} p-0.5 gap-0.5 rounded-lg bg-surface-2 border border-line`}
    >
      {segments.map(({ key, label: segLabel, count }) => {
        const active = value === key;
        return (
          <button
            key={key}
            type="button"
            {...(kind === 'tablist' ? { role: 'tab', 'aria-selected': active } : { 'aria-pressed': active })}
            onClick={() => onChange(key)}
            className={`relative before:absolute before:content-[''] before:-inset-px ${full ? 'flex-1' : ''} inline-flex items-center justify-center gap-1.5 h-7 coarse:min-h-11 px-3 rounded-md text-cap font-medium whitespace-nowrap transition-colors active:opacity-70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
              active ? 'bg-surface text-fg shadow-sm' : 'text-fg-2 hover:text-fg'
            }`}
          >
            {segLabel}
            {!!count && <span className="font-mono tabular-nums text-fg-muted">{count}</span>}
          </button>
        );
      })}
    </div>
  );
}
