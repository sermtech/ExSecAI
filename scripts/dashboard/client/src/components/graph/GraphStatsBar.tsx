import type { GraphStats } from '../../lib/types/graph';
import { ENTITY_COLORS } from './graph-colors';

interface GraphStatsBarProps {
  stats: GraphStats | undefined;
  visibleNodeCount: number;
  visibleEdgeCount: number;
  isLoading: boolean;
  communityCount?: number;
  gapCount?: number;
  /** Phone: the drawn counts only, on one line, so the canvas keeps the height. */
  compact?: boolean;
}

export default function GraphStatsBar({ stats, visibleNodeCount, visibleEdgeCount, isLoading, communityCount, gapCount, compact = false }: GraphStatsBarProps) {
  if (isLoading) {
    return (
      <div className="flex items-center gap-4 px-3 py-2 border-t border-line text-cap text-fg-muted">
        <span>Loading graph...</span>
      </div>
    );
  }

  if (compact) {
    return (
      <div className="flex items-center gap-4 px-3 py-1.5 border-t border-line text-cap text-fg-muted">
        <span><span className="font-mono tabular-nums text-fg-2">{visibleNodeCount.toLocaleString()}</span> nodes</span>
        <span><span className="font-mono tabular-nums text-fg-2">{visibleEdgeCount.toLocaleString()}</span> edges</span>
        {stats && <span className="ml-auto">of <span className="font-mono tabular-nums">{stats.nodeCount.toLocaleString()}</span></span>}
      </div>
    );
  }

  const topTypes = stats
    ? Object.entries(stats.entityTypes)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
    : [];

  return (
    <div className="flex items-center gap-x-4 gap-y-1 px-3 py-2 border-t border-line text-cap text-fg-muted flex-wrap">
      <span><span className="font-mono tabular-nums text-fg-2">{visibleNodeCount.toLocaleString()}</span> nodes</span>
      <span><span className="font-mono tabular-nums text-fg-2">{visibleEdgeCount.toLocaleString()}</span> edges</span>
      {communityCount !== undefined && (
        <span><span className="font-mono tabular-nums text-fg-2">{communityCount}</span> communities</span>
      )}
      {gapCount !== undefined && (
        <span><span className="font-mono tabular-nums text-fg-2">{gapCount}</span> gaps</span>
      )}
      {stats && (
        <span>
          total <span className="font-mono tabular-nums">{stats.nodeCount.toLocaleString()}</span> nodes,{' '}
          <span className="font-mono tabular-nums">{stats.edgeCount.toLocaleString()}</span> edges
        </span>
      )}
      <div className="flex items-center gap-2 ml-auto flex-wrap">
        {topTypes.map(([type, count]) => (
          <span key={type} className="flex items-center gap-1">
            <span
              className="w-2 h-2 rounded-full inline-block"
              style={{ backgroundColor: ENTITY_COLORS[type] || ENTITY_COLORS.unknown }}
              aria-hidden="true"
            />
            <span className="capitalize">{type}</span>
            <span className="font-mono tabular-nums">{count}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
