import { Search, X } from 'lucide-react';

export function SearchBox({ value, onChange }: {
  value: string;
  onChange: (text: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <label className="text-cap font-medium text-fg-2">
        Search
      </label>
      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 transform -translate-y-1/2 w-4 h-4 text-fg-muted" />
        <input
          type="text"
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder="Task name..."
          className="w-full pl-8 pr-8 py-1.5 text-body bg-[var(--bg-input)] border border-line rounded-md text-fg placeholder:text-fg-muted focus:border-[var(--border-focus)] focus:outline-none transition-colors"
        />
        {value && (
          <button
            onClick={() => onChange('')}
            className="absolute right-2.5 top-1/2 transform -translate-y-1/2 text-fg-muted hover:text-fg-2 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
