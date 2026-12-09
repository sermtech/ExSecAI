import type { RalphLoop } from '../../lib/types';
import { timeAgo } from '../../lib/format';
import { ModeBadge, AgentBadge } from './RalphBadges';
import { getProgressPct, progressText } from './ralph-ui';
import { LoopActionButtons } from './LoopActionButtons';
import { buildRalphLoopContext } from '../../lib/chat-context';
import { StatusWord } from '../flow/StatusWord';

export function LoopCard({ loop, onSelect, onStart, onStop, onDuplicate, compact }: {
  loop: RalphLoop;
  onSelect: () => void;
  onStart: () => void;
  onStop: () => void;
  onDuplicate?: () => void;
  compact?: boolean;
}) {
  const mode = loop.mode || 'prd';
  const pct = getProgressPct(loop);

  return (
    <div
      onClick={onSelect}
      className={`group rounded-lg border border-line bg-surface-2 cursor-pointer transition-colors hover:bg-[var(--nav-hover-bg)] hover:border-line-strong ${compact ? 'p-3' : 'p-4'}`}
    >
      {/* Header row */}
      <div className="flex items-start gap-2 mb-2">
        {/* A real button, so a keyboard and a screen reader can open the card too. */}
        <button
          type="button"
          aria-label={`Open ${loop.name}`}
          title={loop.name}
          onClick={e => { e.stopPropagation(); onSelect(); }}
          className={`font-medium flex-1 min-w-0 truncate text-left text-fg rounded-sm focus-visible:outline-2 focus-visible:outline-accent ${compact ? 'text-cap' : 'text-body'}`}
        >
          {loop.name}
        </button>
        <StatusWord status={loop.status} className="shrink-0 mt-0.5" />
      </div>

      {/* Mode, agent, category */}
      <div className="flex flex-wrap items-center gap-1.5 mb-2">
        <ModeBadge mode={mode} />
        <AgentBadge agent={loop.agent} />
        {loop.category && <span className="text-cap text-fg-muted">· {loop.category}</span>}
      </div>

      {/* ONE progress bar, the figure as text under it (BUILD-37: a second,
          short bar sat beside the count). */}
      <div className="mb-2">
        <div
          role="progressbar"
          aria-label={`Progress of ${loop.name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          className="w-full h-1 bg-surface-2 rounded-sm overflow-hidden"
        >
          <div className="h-full bg-fg-2 rounded-sm transition-all" style={{ width: `${pct}%` }} />
        </div>
        <div className="flex items-center justify-between mt-1">
          <span className="font-mono tabular-nums text-mini text-fg-muted">{progressText(loop) ?? '--'}</span>
          <span className="font-mono text-micro text-fg-muted">
            {loop.lastRunAt ? timeAgo(loop.lastRunAt) : '--'}
          </span>
        </div>
      </div>

      <LoopActionButtons
        name={loop.name}
        status={loop.status}
        onStart={onStart}
        onStop={onStop}
        onDuplicate={onDuplicate}
        chatContext={buildRalphLoopContext(loop)}
      />
    </div>
  );
}
