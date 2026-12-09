import { useMemo } from 'react';
import { SlidersHorizontal, Check } from 'lucide-react';
import type { RalphLoop } from '../../lib/types';
import type { LoopFilters } from './LoopListView';
import { Button } from '../ui/Button';
import { DropdownMenu } from '../DropdownMenu';
import { MENU_ROW } from '../ui/OverflowMenu';

/**
 * Compact filter menu for the secondary facet, Category. Status is the
 * segmented control and Mode the chip row on the page (calm redesign,
 * 2026-10-27: Mode moved out of here so Goal could join it in plain sight).
 *
 * Built on the shared DropdownMenu (BUILD-02): the hand-rolled popover rendered
 * inside the sticky control bar, so the sticky table header painted over it,
 * and Escape did nothing. The menu is portalled, closes on Escape and returns
 * focus to Filter; a category toggles WITHOUT closing, so several can be picked.
 */
export function LoopFilterMenu({ filters, onChange, loops }: {
  filters: LoopFilters;
  onChange: (f: LoopFilters) => void;
  loops: RalphLoop[];
}) {
  const categories = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of loops) { const c = l.category || 'Uncategorized'; m.set(c, (m.get(c) || 0) + 1); }
    return Array.from(m.entries()).sort((a, b) =>
      a[0] === 'Uncategorized' ? 1 : b[0] === 'Uncategorized' ? -1 : a[0].localeCompare(b[0]));
  }, [loops]);

  const activeCount = filters.categories.length;

  const toggleCategory = (cat: string) => {
    const next = filters.categories.includes(cat)
      ? filters.categories.filter(c => c !== cat)
      : [...filters.categories, cat];
    onChange({ ...filters, categories: next });
  };

  return (
    <DropdownMenu
      title="Filter by category"
      panelClassName="w-[240px] max-w-[calc(100vw-1.5rem)]"
      trigger={
        <Button size="sm" variant="ghost" icon={SlidersHorizontal} aria-haspopup="menu" title="More filters (category)">
          Filter
          {activeCount > 0 && <span className="font-mono tabular-nums text-fg" aria-label={`${activeCount} active`}>{activeCount}</span>}
        </Button>
      }
    >
      {() => (
        <>
          <div className="flex items-center justify-between px-3 pt-1 pb-1.5">
            <span className="text-cap font-semibold text-fg">Category</span>
            {activeCount > 0 && (
              <Button size="sm" variant="ghost" onClick={() => onChange({ ...filters, categories: [] })}>Clear</Button>
            )}
          </div>
          {categories.map(([cat, count]) => {
            const checked = filters.categories.includes(cat);
            return (
              <button
                key={cat}
                type="button"
                role="menuitemcheckbox"
                aria-checked={checked}
                onClick={() => toggleCategory(cat)}
                className={`${MENU_ROW} text-fg-2`}
              >
                <span className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 ${
                  checked ? 'bg-fg border-fg' : 'border-line-strong'
                }`}>
                  {checked && <Check className="w-2.5 h-2.5 text-bg" aria-hidden="true" />}
                </span>
                <span className="flex-1 min-w-0 truncate text-cap">{cat}</span>
                <span className="font-mono text-micro text-fg-muted tabular-nums">{count}</span>
              </button>
            );
          })}
        </>
      )}
    </DropdownMenu>
  );
}
