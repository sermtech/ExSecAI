import { memo, useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { PhaseNodeData } from '../../lib/workflow-editor-utils';
import { FlowDirectionContext } from '../../lib/flow-autolayout';
import { StatusWord } from '../flow/StatusWord';

/**
 * A phase: the container its branches sit in. Calm (2026-10-27): a hairline on
 * a quiet surface, the status as an icon + word -- never a coloured fill or a
 * coloured border, which made a whole region of the canvas shout.
 */
function PhaseNodeComponent({ data, selected }: NodeProps) {
  const d = data as unknown as PhaseNodeData;
  // After a left-to-right Tidy: input on the left edge, output on the right.
  const across = useContext(FlowDirectionContext) === 'RIGHT';

  const showProgress = d.branchesTotal != null && d.branchesTotal > 0 && d.status && d.status !== 'pending';

  return (
    <div
      className={`h-full w-full rounded-xl border p-4 min-w-[300px] bg-surface-2/60 ${selected ? 'border-line-strong ring-2 ring-accent/40' : 'border-line'}`}
    >
      <Handle type="target" position={across ? Position.Left : Position.Top} className="!bg-fg-muted" />
      <div className="flex items-center justify-between gap-2 mb-2">
        <h3 className="text-sm font-semibold text-fg truncate">{d.label}</h3>
        <div className="flex items-center gap-2 shrink-0">
          {showProgress && (
            <span className="text-micro text-fg-muted">
              <span className="font-mono tabular-nums">{d.branchesComplete}/{d.branchesTotal}</span> branches
            </span>
          )}
          {d.status && <StatusWord status={d.status} />}
        </div>
      </div>
      {d.gateStatus && d.gateStatus !== 'pending' && (
        <div className="text-micro text-fg-muted">
          Gate: {d.gateStatus === 'evaluating' ? 'evaluating...' : d.gateStatus}
        </div>
      )}
      <Handle type="source" position={across ? Position.Right : Position.Bottom} className="!bg-fg-muted" />
    </div>
  );
}

export default memo(PhaseNodeComponent);
