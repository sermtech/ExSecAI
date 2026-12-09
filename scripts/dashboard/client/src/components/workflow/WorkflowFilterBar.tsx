import { Search } from 'lucide-react';
import { useRef, useEffect, useState } from 'react';
import { Input } from '../ui/Field';
import { chipClass } from './workflow-chip';
import { StatusCount } from '../flow/StatusWord';
import { statusWord } from '../flow/status-word';

export interface WorkflowFilters {
  search: string;
  status: string;
}

const STATUS_OPTIONS = ['all', 'idle', 'running', 'complete', 'failed', 'halted'] as const;

export function WorkflowFilterBar({
  filters,
  onChange,
  counts,
}: {
  filters: WorkflowFilters;
  onChange: (f: WorkflowFilters) => void;
  counts?: Record<string, number>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);

  // "/" keyboard shortcut
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        inputRef.current?.focus();
      }
      if (e.key === 'Escape' && document.activeElement === inputRef.current) {
        if (filters.search) {
          onChange({ ...filters, search: '' });
        }
        inputRef.current?.blur();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filters, onChange]);

  return (
    <div className="sticky top-0 z-sticky bg-bg pb-3 flex flex-wrap items-center gap-3">
      {/* Search */}
      <div className={`relative w-full transition-all ${focused ? 'sm:w-[280px]' : 'sm:w-[200px]'}`}>
        <Search aria-hidden="true" className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-fg-2 pointer-events-none" />
        <Input
          ref={inputRef}
          aria-label="Search workflows"
          value={filters.search}
          onChange={e => onChange({ ...filters, search: e.target.value })}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder="Search workflows"
          aria-keyshortcuts="/"
          className="pl-7 fine:pr-7"
        />
        {/* The shortcut hint only where there is a keyboard (BUILD-11). */}
        <kbd aria-hidden="true" className="coarse:hidden absolute right-2 top-1/2 -translate-y-1/2 px-1 rounded border border-line font-mono text-micro text-fg-muted pointer-events-none">/</kbd>
      </div>

      {/* Status chips */}
      <div role="group" aria-label="Filter by status" className="flex flex-wrap items-center gap-0.5 coarse:gap-2">
        {STATUS_OPTIONS.map(s => (
          <button
            key={s}
            type="button"
            aria-pressed={filters.status === s}
            onClick={() => onChange({ ...filters, status: s })}
            className={chipClass(filters.status === s)}
          >
            {s === 'all' ? 'All'
              : counts ? <StatusCount label={statusWord(s)} count={counts[s] ?? 0} />
                : statusWord(s)}
          </button>
        ))}
      </div>
    </div>
  );
}
