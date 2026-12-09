import type { RalphLoop } from '../../lib/types';
import type { Density } from './LoopListView';
import { LoopCard } from './LoopCard';
import { EMPTY_FILTER_MESSAGE } from './ralph-ui';

export function LoopGridView({ loops, density = 'comfortable', onSelect, onStart, onStop, onDuplicate }: {
  loops: RalphLoop[];
  density?: Density;
  onSelect: (id: string) => void;
  onStart: (id: string) => void;
  onStop: (id: string) => void;
  onDuplicate: (loop: RalphLoop) => void;
}) {
  if (loops.length === 0) {
    return (
      <div className="rounded-xl border border-line bg-surface-2 p-8 text-center text-fg-muted text-body">
        {EMPTY_FILTER_MESSAGE}
      </div>
    );
  }

  // Columns follow the page's container, not the window (DESIGN-SYSTEM rule A3).
  const gridClass = density === 'compact'
    ? 'grid grid-cols-1 @min-[560px]:grid-cols-2 @min-[880px]:grid-cols-3 @min-[1200px]:grid-cols-4 gap-2'
    : 'grid grid-cols-1 @min-[560px]:grid-cols-2 @min-[880px]:grid-cols-3 gap-3';

  return (
    <div className={gridClass}>
      {loops.map(loop => (
        <LoopCard
          key={loop.id}
          loop={loop}
          onSelect={() => onSelect(loop.id)}
          onStart={() => onStart(loop.id)}
          onStop={() => onStop(loop.id)}
          onDuplicate={() => onDuplicate(loop)}
        />
      ))}
    </div>
  );
}
