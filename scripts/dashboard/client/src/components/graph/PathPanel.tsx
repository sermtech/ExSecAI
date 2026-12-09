import { useState, useEffect } from 'react';
import { Loader2, X, RotateCcw } from 'lucide-react';
import { explainGraphPath } from '../../lib/api/graph';
import type { GraphPath } from '../../lib/types/graph';
import { IconButton } from '../ui/IconButton';
import { Button } from '../ui/Button';
import { PATH_COLOR } from './graph-colors';
import { describeError, isNotFound } from './graph-view-state';

interface PathPanelProps {
  path: GraphPath | undefined;
  isLoading: boolean;
  /** The path request failed. A 404 is the server saying there is no path. */
  error?: unknown;
  onRetry?: () => void;
  pathFrom: { id: string; name: string } | null;
  targetName: string | null;
  onClearPath: () => void;
  onNodeClick?: (id: string) => void;
}

export default function PathPanel({ path, isLoading, error, onRetry, pathFrom, targetName, onClearPath, onNodeClick }: PathPanelProps) {
  const [explanation, setExplanation] = useState<string | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);

  useEffect(() => {
    setExplanation(null);
    setExplainError(null);
  }, [path]);

  if (!pathFrom) return null;

  async function handleExplain() {
    if (!path) return;
    setExplaining(true);
    setExplainError(null);
    setExplanation(null);
    try {
      const result = await explainGraphPath(path);
      setExplanation(result.explanation);
    } catch (err) {
      setExplainError(err instanceof Error ? err.message : String(err));
    } finally {
      setExplaining(false);
    }
  }

  function handleClear() {
    setExplanation(null);
    setExplainError(null);
    onClearPath();
  }

  return (
    <div className="border-t border-line bg-surface px-4 py-3 space-y-2 animate-slide-down">
      <div className="flex items-center justify-between">
        <p className="text-cap font-semibold text-fg">
          Path
        </p>
        <IconButton icon={X} label="Clear path" size="sm" onClick={handleClear} className="-my-1.5" />
      </div>

      <div className="flex items-center gap-1.5 flex-wrap text-cap">
        <span className="text-fg-muted">From:</span>
        <span className="inline-flex items-center gap-1.5 text-fg font-medium">
          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: PATH_COLOR }} aria-hidden="true" />
          {pathFrom.name}
        </span>
        {targetName && (
          <>
            <span className="text-fg-muted">-&gt;</span>
            <span className="text-fg-2">{targetName}</span>
          </>
        )}
      </div>

      {isLoading && (
        <div className="flex items-center gap-2 text-cap text-fg-muted">
          <Loader2 className="w-3 h-3 animate-spin" />
          <span>Finding path...</span>
        </div>
      )}

      {!isLoading && !path && targetName && error != null && isNotFound(error) && (
        <p className="text-cap text-fg-2">No path found between these entities.</p>
      )}

      {!isLoading && !path && targetName && error != null && !isNotFound(error) && (
        <div role="alert" className="flex items-start gap-2">
          <p className="flex-1 min-w-0 text-cap text-err break-words">Could not look for a path: {describeError(error)}</p>
          {onRetry && <Button variant="secondary" size="sm" icon={RotateCcw} onClick={onRetry}>Retry</Button>}
        </div>
      )}

      {path && !isLoading && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1">
            {path.nodes.map((n, i) => (
              <span key={n.entity_id} className="flex items-center gap-1">
                <button
                  onClick={() => onNodeClick?.(n.entity_id)}
                  className="active:opacity-70 inline-flex items-center px-2 h-6 coarse:min-h-11 rounded-full border border-line bg-surface-2 text-cap text-fg hover:border-line-strong transition-colors"
                  title={`Navigate to ${n.entity_name}`}
                >
                  {n.entity_name}
                </button>
                {i < path.nodes.length - 1 && (
                  <span className="text-micro text-fg-muted">-&gt;</span>
                )}
              </span>
            ))}
          </div>

          <p className="text-mini text-fg-muted font-mono tabular-nums">
            {path.nodes.length} nodes, {path.edges.length} edges
          </p>

          {!explanation && !explaining && (
            <Button variant="secondary" size="sm" onClick={handleExplain}>
              Explain connection
            </Button>
          )}

          {explaining && (
            <div className="flex items-center gap-2 text-cap text-fg-muted">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Generating explanation...</span>
            </div>
          )}

          {explainError && (
            <p className="text-cap text-err">{explainError}</p>
          )}

          {explanation && (
            <div className="space-y-1">
              <p className="text-cap font-semibold text-fg">Explanation</p>
              <p className="text-cap text-fg-2 leading-relaxed">{explanation}</p>
              <Button variant="ghost" size="sm" onClick={handleExplain}>
                Regenerate
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
