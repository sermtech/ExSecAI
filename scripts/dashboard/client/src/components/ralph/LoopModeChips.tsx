import type { LoopFilters } from './LoopListView';
import { MODE_FILTERS } from './ralph-ui';

/**
 * The mode filter as a chip row on the page (calm redesign, 2026-10-27): All,
 * PRD, Evolve, GAN and Goal. It lived inside the Filter popover, which had no
 * Goal chip at all. Neutral chips -- the active one is filled with the text
 * colour, never a mode's identity colour. Wraps instead of scrolling sideways.
 */
export function LoopModeChips({ filters, onChange }: {
  filters: LoopFilters;
  onChange: (f: LoopFilters) => void;
}) {
  const current = filters.mode || 'all';
  return (
    <div role="group" aria-label="Mode" className="flex flex-wrap items-center gap-1.5">
      <span className="text-cap text-fg-muted mr-1">Mode</span>
      {MODE_FILTERS.map(m => {
        const on = current === m.value;
        return (
          <button
            key={m.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange({ ...filters, mode: m.value })}
            className={`relative before:absolute before:-inset-px before:content-[''] inline-flex items-center h-[26px] coarse:h-11 px-2.5 coarse:px-3.5 rounded-full border text-cap coarse:text-body whitespace-nowrap transition-press active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-accent ${
              on ? 'bg-fg text-bg border-fg' : 'border-line-strong text-fg-2 hover:text-fg'
            }`}
          >
            {m.label}
          </button>
        );
      })}
    </div>
  );
}
