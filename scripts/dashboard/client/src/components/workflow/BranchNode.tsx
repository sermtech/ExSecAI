import { memo, useContext, useMemo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Cpu, Clock } from 'lucide-react';
import type { BranchNodeData } from '../../lib/workflow-editor-utils';
import { FlowDirectionContext } from '../../lib/flow-autolayout';
import { StatusWord } from '../flow/StatusWord';

function formatElapsed(startedAt?: string | null): string | null {
  if (!startedAt) return null;
  const diffMs = Date.now() - new Date(startedAt).getTime();
  if (diffMs < 0) return null;
  const secs = Math.floor(diffMs / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) return `${mins}m ${remSecs}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

// Statuses the card names in words. `pending` stays silent: an unstarted branch
// is the default, and a word on every card would be noise.
const SHOWN_STATUS = new Set(['running', 'complete', 'failed', 'paused', 'halted', 'stopped']);

function BranchNodeComponent({ data, selected }: NodeProps) {
  const d = data as unknown as BranchNodeData;
  // After a left-to-right Tidy: input on the left edge, output on the right.
  const across = useContext(FlowDirectionContext) === 'RIGHT';

  const progress = d.storiesTotal
    ? Math.round((d.storiesDone || 0) / d.storiesTotal * 100)
    : null;

  const isRunning = d.status === 'running';
  const elapsed = useMemo(() => (isRunning ? formatElapsed(d.startedAt) : null), [isRunning, d.startedAt]);
  const showStatus = !!d.status && SHOWN_STATUS.has(d.status);

  return (
    <div
      className={`rounded-lg border p-3 min-w-[160px] bg-surface ${selected ? 'border-line-strong ring-2 ring-accent/40' : 'border-line'}`}
    >
      <Handle type="target" position={across ? Position.Left : Position.Top} className="!bg-fg-muted" />

      <div className="flex items-center gap-2 mb-1">
        <Cpu className="w-3.5 h-3.5 text-fg-muted" />
        <span className="text-xs font-semibold text-fg truncate">{d.label}</span>
      </div>

      <div className="text-micro text-fg-muted space-y-0.5">
        <div>agent: <span className="font-mono">{d.agent}</span></div>
        {/* prd is the default, so a prd branch reads exactly as it did before
            the mode field existed. */}
        {d.mode && d.mode !== 'prd' && <div>mode: {d.mode}</div>}
        <div>iters: <span className="font-mono tabular-nums">{d.maxIterations}</span></div>
        {d.agentPersona && (
          <div className="truncate" title={d.agentPersona}>
            persona: {d.agentPersona.split('/').pop()}
          </div>
        )}
      </div>

      {/* Status as icon + word; the elapsed time rides beside a running one. */}
      {(showStatus || elapsed) && (
        <div className="flex items-center gap-2 mt-1">
          {showStatus && <StatusWord status={d.status as string} className="text-micro" />}
          {elapsed && (
            <span className="flex items-center gap-1 text-micro text-fg-muted font-mono tabular-nums">
              <Clock className="w-3 h-3" />
              {elapsed}
            </span>
          )}
        </div>
      )}

      {/* Current iteration -- show for running and completed */}
      {d.currentIteration != null && (
        <div className="text-micro text-fg-muted mt-0.5">
          iteration <span className="font-mono tabular-nums">{d.currentIteration}/{d.maxIterations}</span>
        </div>
      )}

      {progress !== null && (
        <div className="mt-1.5">
          <div className="h-1 bg-surface-2 rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${d.status === 'complete' ? 'bg-ok' : 'bg-fg-muted'}`}
              style={{ width: `${progress}%` }}
            />
          </div>
          <div className="text-micro text-fg-muted mt-0.5">
            <span className="font-mono tabular-nums">{d.storiesDone}/{d.storiesTotal}</span> stories
          </div>
        </div>
      )}

      <Handle type="source" position={across ? Position.Right : Position.Bottom} className="!bg-fg-muted" />
    </div>
  );
}

export default memo(BranchNodeComponent);
