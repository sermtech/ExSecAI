import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Copy, Check, ChevronUp, RotateCcw } from 'lucide-react';
import type { GraphAnalysis } from '../../lib/types/graph';
import { TOUCH_HIT } from '../ui/touch';
import { Button } from '../ui/Button';
import { describeError } from './graph-view-state';

interface GapAnalysisPanelProps {
  analysis: GraphAnalysis | undefined;
  isLoading: boolean;
  /** The analysis request failed; shown instead of instructions (LIBB-04). */
  error?: unknown;
  onRetry?: () => void;
  /** Opening the panel is what loads the analysis, so the parent owns it. */
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onNodeClick: (id: string) => void;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  function handleCopy() {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <button
      onClick={handleCopy}
      title="Copy suggestion"
      aria-label="Copy suggestion"
      className={`active:opacity-70 ${TOUCH_HIT} inline-flex items-center justify-center p-1.5 rounded text-fg-muted hover:text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-colors flex-shrink-0`}
    >
      {copied ? <Check className="w-3 h-3 text-ok" /> : <Copy className="w-3 h-3" />}
    </button>
  );
}

/** Renders a list with a "show more/less" toggle when items exceed the limit. */
function CollapsibleList<T>({
  items,
  limit,
  emptyMessage,
  renderItem,
}: {
  items: T[];
  limit: number;
  emptyMessage: string;
  renderItem: (item: T, index: number) => ReactNode;
}) {
  const [showAll, setShowAll] = useState(false);

  if (items.length === 0) {
    return <p className="text-cap text-fg-muted">{emptyMessage}</p>;
  }

  const visible = showAll ? items : items.slice(0, limit);

  return (
    <div className="space-y-1">
      {visible.map(renderItem)}
      {items.length > limit && (
        <button
          onClick={() => setShowAll(v => !v)}
          className="active:opacity-70 w-full flex items-center justify-center gap-1 py-1 coarse:min-h-11 text-cap text-fg-muted hover:text-fg-2 transition-colors"
        >
          {showAll ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          {showAll ? 'Show less' : `Show all ${items.length}`}
        </button>
      )}
    </div>
  );
}

export default function GapAnalysisPanel({ analysis, isLoading, error, onRetry, expanded, onExpandedChange, onNodeClick }: GapAnalysisPanelProps) {
  const failed = error !== null && error !== undefined;
  const gapCount = analysis?.gaps.length ?? 0;

  return (
    <div className="border-t border-line bg-surface">
      {/* Toggle header */}
      <button
        onClick={() => onExpandedChange(!expanded)}
        aria-expanded={expanded}
        className="active:opacity-70 w-full flex items-center gap-2 px-3 py-2 coarse:min-h-11 text-cap text-fg-2 hover:bg-surface-2 transition-colors text-left"
      >
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 flex-shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 flex-shrink-0" />
        )}
        <span className="font-semibold text-fg">Gap analysis</span>
        {!expanded && gapCount > 0 && (
          <span className="ml-1 font-mono tabular-nums text-fg-muted">
            {gapCount} {gapCount === 1 ? 'gap' : 'gaps'}
          </span>
        )}
        {!expanded && failed && (
          <span className="text-err ml-1">-- analysis failed</span>
        )}
        {!expanded && !failed && !isLoading && !analysis && (
          <span className="text-fg-muted ml-1">-- open to analyse</span>
        )}
      </button>

      {/* Expanded content with max-height CSS transition */}
      <div
        className="overflow-y-auto transition-all duration-200 ease-out"
        style={{ maxHeight: expanded ? 300 : 0 }}
      >
        {isLoading && (
          <div className="px-3 pb-3 space-y-2">
            {[1, 2, 3].map(i => (
              <div key={i} className="h-4 skeleton rounded" />
            ))}
          </div>
        )}

        {!isLoading && analysis && (
          <div className="px-3 pb-3 space-y-4">
            {/* Structural Gaps */}
            <div>
              <h4 className="text-cap font-semibold text-fg mb-1.5">
                Structural gaps
              </h4>
              <CollapsibleList
                items={analysis.gaps}
                limit={10}
                emptyMessage="No structural gaps detected."
                renderItem={(gap) => (
                  <div
                    key={`${gap.communityA}-${gap.communityB}`}
                    className="flex items-start gap-2 p-2 rounded-md border border-line"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 text-cap text-fg font-medium mb-0.5">
                        <span>Community {gap.communityA}</span>
                        <span className="text-fg-muted">vs</span>
                        <span>Community {gap.communityB}</span>
                        <span className="ml-auto text-fg-muted text-mini font-mono tabular-nums">
                          {gap.crossEdges} cross-edges
                        </span>
                      </div>
                      <p className="text-cap text-fg-2 leading-relaxed break-words">
                        {gap.suggestion}
                      </p>
                    </div>
                    <CopyButton text={gap.suggestion} />
                  </div>
                )}
              />
            </div>

            {/* Bridge Nodes */}
            <div>
              <h4 className="text-cap font-semibold text-fg mb-1.5">
                Bridge nodes
              </h4>
              <CollapsibleList
                items={analysis.bridges}
                limit={10}
                emptyMessage="No bridge nodes detected."
                renderItem={(bridge) => (
                  <button
                    key={bridge.entity_id}
                    onClick={() => onNodeClick(bridge.entity_id)}
                    className="active:opacity-70 w-full flex items-center gap-2 px-2 py-1.5 coarse:min-h-11 rounded-md hover:bg-surface-2 transition-colors text-left"
                  >
                    <span className="text-cap text-fg font-medium flex-1 truncate">
                      {bridge.entity_name}
                    </span>
                    <span className="text-mini text-fg-muted font-mono tabular-nums flex-shrink-0">
                      c: {bridge.centrality.toFixed(3)}
                    </span>
                    <span className="text-mini text-fg-muted font-mono flex-shrink-0">
                      [{bridge.communities.join(', ')}]
                    </span>
                  </button>
                )}
              />
            </div>

            {/* Communities */}
            <div>
              <h4 className="text-cap font-semibold text-fg mb-1.5">
                Communities
              </h4>
              <CollapsibleList
                items={analysis.communities}
                limit={10}
                emptyMessage="No communities detected."
                renderItem={(community) => (
                  <div
                    key={community.id}
                    className="flex items-start gap-2 px-2 py-1.5 rounded-md border border-line"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-0.5">
                        <span className="text-cap text-fg font-medium">
                          Community {community.id}
                        </span>
                        <span className="text-mini text-fg-muted font-mono tabular-nums">
                          {community.size} nodes
                        </span>
                      </div>
                      <p className="text-cap text-fg-muted truncate">
                        {community.topEntities.map(e => e.entity_name).join(', ')}
                      </p>
                    </div>
                  </div>
                )}
              />
            </div>
          </div>
        )}

        {!isLoading && failed && (
          <div role="alert" className="px-3 pb-3 flex items-start gap-2">
            <p className="flex-1 min-w-0 text-cap text-err break-words">
              Could not analyse the graph: {describeError(error)}. Community colours and gaps need this analysis.
            </p>
            {onRetry && <Button variant="secondary" size="sm" icon={RotateCcw} onClick={onRetry}>Retry</Button>}
          </div>
        )}
      </div>
    </div>
  );
}
