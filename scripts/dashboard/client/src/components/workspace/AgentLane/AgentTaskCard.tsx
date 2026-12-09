import { GitBranch, ChevronRight } from 'lucide-react';
import { Icon } from '../../ui/Icon';
import ThreadStatusLabel from '../ThreadStatusLabel';
import type { Thread } from '../../../lib/types/thread';

/**
 * One row per thread the agent delegated via "Run as isolated task" (and the
 * workspace's other threads needing review): title, +/- summary, cost and the
 * status as an icon plus a word. Calm redesign (2026-10-27): the row no longer
 * expands in place -- pressing it opens the thread's REVIEW beside the
 * transcript on desktop and as a pushed screen on a phone (ThreadReviewPane,
 * owned by AgentLane), where the live diff, the inline comments and the
 * Merge / Mark done / Request changes / Stop actions live.
 */

interface AgentTaskCardProps {
  thread: Thread;
  /** True while this thread's review is the one on screen. */
  selected: boolean;
  onSelect: () => void;
  /** Optional source tag shown before the title (e.g. "auto" for automations). */
  badge?: string;
}

export default function AgentTaskCard({ thread, selected, onSelect, badge }: AgentTaskCardProps) {
  const r = thread.result;
  const title = thread.title || thread.id;

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-expanded={selected}
      aria-label={`Review ${title}`}
      className={`w-full flex items-center gap-2 min-h-9 coarse:min-h-11 px-3 rounded-lg border text-cap text-left transition-colors ${
        selected ? 'border-line-strong bg-surface-2' : 'border-line bg-surface hover:bg-surface-2'
      }`}
    >
      <Icon icon={GitBranch} size="xs" className="shrink-0 text-fg-muted" />
      {badge && <span className="shrink-0 text-mini text-fg-muted">{badge}</span>}
      <span className="min-w-0 flex-1 truncate text-fg" title={title}>{title}</span>
      {r && (r.added > 0 || r.removed > 0) && (
        <span className="shrink-0 font-mono tabular-nums text-mini">
          <span className="text-ok">+{r.added}</span>{' '}
          <span className="text-err">-{r.removed}</span>
        </span>
      )}
      {thread.cost && thread.cost.turns > 0 && (
        <span
          className="shrink-0 font-mono tabular-nums text-mini text-fg-muted max-sm:hidden"
          title={`${thread.cost.input.toLocaleString()} in / ${thread.cost.output.toLocaleString()} out over ${thread.cost.turns} turn(s)`}
        >
          ${thread.cost.totalUsd.toFixed(thread.cost.totalUsd < 0.1 ? 3 : 2)} - {(thread.cost.totalTokens / 1000).toFixed(1)}k tok
        </span>
      )}
      <ThreadStatusLabel status={thread.status} />
      <Icon icon={ChevronRight} size="xs" className="shrink-0 text-fg-muted" />
    </button>
  );
}
