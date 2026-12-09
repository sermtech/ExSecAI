type RelativeDateValue = 'all' | 'today' | 'last-7d' | 'last-30d';

interface DateFilterProps {
  mode: 'relative' | 'range';
  relativeValue?: RelativeDateValue;
  rangeValue?: { from: Date; to: Date };
  onModeChange: (mode: 'relative' | 'range') => void;
  onRelativeChange: (value: RelativeDateValue) => void;
  onRangeChange: (value: { from: Date; to: Date }) => void;
}

export function DateFilter({
  mode,
  relativeValue = 'all',
  rangeValue,
  onModeChange,
  onRelativeChange,
  onRangeChange,
}: DateFilterProps) {
  return (
    <div className="space-y-1.5">
      <label className="text-cap font-medium text-fg-2">
        Last Run
      </label>

      {/* Mode toggle */}
      <div className="flex gap-1">
        <button
          onClick={() => onModeChange('relative')}
          className={`flex-1 py-1 px-2 text-xs font-medium rounded transition-colors ${
            mode === 'relative'
              ? 'bg-surface-2 text-fg'
              : 'bg-[var(--bg-input)] text-fg-2 hover:text-fg'
          }`}
        >
          Relative
        </button>
        <button
          onClick={() => onModeChange('range')}
          className={`flex-1 py-1 px-2 text-xs font-medium rounded transition-colors ${
            mode === 'range'
              ? 'bg-surface-2 text-fg'
              : 'bg-[var(--bg-input)] text-fg-2 hover:text-fg'
          }`}
        >
          Range
        </button>
      </div>

      {/* Relative options */}
      {mode === 'relative' && (
        <div className="space-y-1">
          {['all', 'today', 'last-7d', 'last-30d'].map(option => (
            <label key={option} className="flex items-center gap-2 cursor-pointer group">
              <input
                type="radio"
                name="date-relative"
                value={option}
                checked={relativeValue === option}
                onChange={e => onRelativeChange(e.target.value as RelativeDateValue)}
                className="w-3.5 h-3.5 accent-[var(--accent-primary)]"
              />
              <span className="text-body text-fg-2 group-hover:text-fg transition-colors capitalize">
                {option === 'last-7d' ? 'Last 7 days' : option === 'last-30d' ? 'Last 30 days' : option}
              </span>
            </label>
          ))}
        </div>
      )}

      {/* Range inputs */}
      {mode === 'range' && (
        <div className="space-y-1.5">
          <div>
            <label className="text-mini text-fg-muted">From</label>
            <input
              type="date"
              value={rangeValue?.from.toISOString().split('T')[0] || ''}
              onChange={e => {
                const from = new Date(e.target.value);
                const to = rangeValue?.to || new Date();
                onRangeChange({ from, to });
              }}
              className="w-full px-2 py-1.5 text-body bg-[var(--bg-input)] border border-line rounded-md text-fg focus:border-[var(--border-focus)] focus:outline-none"
            />
          </div>
          <div>
            <label className="text-mini text-fg-muted">To</label>
            <input
              type="date"
              value={rangeValue?.to.toISOString().split('T')[0] || ''}
              onChange={e => {
                const to = new Date(e.target.value);
                const from = rangeValue?.from || new Date();
                onRangeChange({ from, to });
              }}
              className="w-full px-2 py-1.5 text-body bg-[var(--bg-input)] border border-line rounded-md text-fg focus:border-[var(--border-focus)] focus:outline-none"
            />
          </div>
        </div>
      )}
    </div>
  );
}
