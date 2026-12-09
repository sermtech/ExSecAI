import { memo, useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { ShieldCheck, CheckCircle2, XCircle, HelpCircle, Terminal } from 'lucide-react';
import type { GateNodeData } from '../../lib/workflow-editor-utils';
import { FlowDirectionContext } from '../../lib/flow-autolayout';

function GateNodeComponent({ data, selected }: NodeProps) {
  const d = data as unknown as GateNodeData;
  // After a left-to-right Tidy: input on the left edge, output on the right.
  const across = useContext(FlowDirectionContext) === 'RIGHT';

  const lastAttempt = d.attempts?.length ? d.attempts[d.attempts.length - 1] : null;

  return (
    <div
      className={`rounded-lg border p-2 min-w-[100px] text-center bg-surface ${selected ? 'border-line-strong' : 'border-line'}`}
      style={{ clipPath: 'polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%)' }}
    >
      <Handle type="target" position={across ? Position.Left : Position.Top} className="!bg-fg-muted" />

      <div className="flex flex-col items-center gap-1 py-2">
        <ShieldCheck className="w-4 h-4 text-fg-muted" />
        <span className="text-micro font-semibold text-fg">{d.label}</span>
        <span className="text-micro text-fg-muted">
          <span className="font-mono tabular-nums">{d.criteria.length}</span> criteria
        </span>
        {/* A verify command runs as a precondition before the judge. */}
        {d.verifyCmd && (
          <span
            className="flex items-center gap-0.5 text-micro text-fg-muted max-w-[90px] truncate"
            title={`Verify: ${d.verifyCmd}`}
          >
            <Terminal className="w-2.5 h-2.5 shrink-0" />
            <span className="truncate font-mono">{d.verifyCmd}</span>
          </span>
        )}
        {/* Attempt count */}
        {d.retries != null && d.retries > 0 && (
          <span className="text-micro text-warn">
            attempt <span className="font-mono tabular-nums">{d.retries}/{d.maxRetries}</span>
          </span>
        )}
        {/* No verdict: the evaluator could not be run or read, so the work was
            never assessed. Takes precedence over any earlier attempt badge. */}
        {d.status === 'error' ? (
          <span
            className="flex items-center gap-0.5 text-micro font-medium text-warn"
            title="The gate evaluator could not be run or read, so no verdict exists. This is not a judgement about the work."
          >
            <HelpCircle className="w-3 h-3" /> No verdict
          </span>
        ) : lastAttempt && (
          <span className={`flex items-center gap-0.5 text-micro font-medium ${lastAttempt.verdict === 'pass' ? 'text-ok' : 'text-err'}`}>
            {lastAttempt.verdict === 'pass'
              ? <><CheckCircle2 className="w-3 h-3" /> Pass</>
              : <><XCircle className="w-3 h-3" /> Fail</>
            }
          </span>
        )}
      </div>

      <Handle type="source" position={across ? Position.Right : Position.Bottom} className="!bg-fg-muted" />
    </div>
  );
}

export default memo(GateNodeComponent);
