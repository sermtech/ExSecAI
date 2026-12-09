import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, ArrowRight, Play, Square } from 'lucide-react';
import type { RalphLoop, WorkflowLoopGroup, WorkflowPhaseLoopGroup } from '../../lib/types';
import { StatusWord } from '../flow/StatusWord';
import { IconButton } from '../ui/IconButton';
import { derivePhaseStatus } from '../workflow/workflow-phases';

/**
 * A workflow's phases as a vertical timeline, each phase's branches as cards
 * with their own Start / Stop (calm redesign, 2026-10-27). Built long ago and
 * mounted nowhere until it became the workflow detail's Timeline view. Data is
 * the workflow's entry in GET /api/ralph-loops/grouped.
 */
interface WorkflowTimelineProps {
  workflow: WorkflowLoopGroup;
  onSelectLoop: (id: string) => void;
  onStartLoop: (id: string) => void;
  onStopLoop: (id: string) => void;
  /** Off where the timeline is already inside the workflow it would link to. */
  showWorkflowLink?: boolean;
}

function BranchCard({ loop, onSelect, onStart, onStop }: {
  loop: RalphLoop & { branchId: string; branchName: string };
  onSelect: () => void;
  onStart: () => void;
  onStop: () => void;
}) {
  const pct = (loop.storiesTotal && loop.storiesTotal > 0)
    ? Math.round(((loop.storiesDone || 0) / loop.storiesTotal) * 100)
    : null;
  const running = loop.status === 'running';

  return (
    <div className="rounded-lg border border-line bg-surface-2 p-3 min-w-0 hover:bg-[var(--nav-hover-bg)] hover:border-line-strong transition-colors">
      <div className="flex items-start gap-2 mb-1.5">
        <button
          type="button"
          onClick={onSelect}
          aria-label={`Open ${loop.branchName}`}
          className="flex-1 min-w-0 text-left text-body font-medium text-fg truncate rounded-sm focus-visible:outline-2 focus-visible:outline-accent"
          title={loop.branchName}
        >
          {loop.branchName}
        </button>
        <StatusWord status={loop.status} className="shrink-0" />
      </div>

      {pct !== null && (
        <div className="flex items-center gap-2 mb-1.5">
          <div className="flex-1 h-1 bg-surface-2 rounded-full overflow-hidden">
            <div className="h-full bg-fg-2 rounded-full transition-all" style={{ width: `${pct}%` }} />
          </div>
          <span className="font-mono tabular-nums text-mini text-fg-muted whitespace-nowrap">
            {loop.storiesDone}/{loop.storiesTotal}
          </span>
        </div>
      )}

      <div className="flex items-center justify-between">
        <span className="font-mono text-mini text-fg-muted">{loop.agent}</span>
        <IconButton
          icon={running ? Square : Play}
          size="sm"
          variant="ghost"
          label={`${running ? 'Stop' : 'Start'} ${loop.branchName}`}
          onClick={running ? onStop : onStart}
        />
      </div>
    </div>
  );
}

function PhaseNode({ phase, workflowStatus, onSelectLoop, onStartLoop, onStopLoop, isLast }: {
  phase: WorkflowPhaseLoopGroup;
  workflowStatus: string;
  onSelectLoop: (id: string) => void;
  onStartLoop: (id: string) => void;
  onStopLoop: (id: string) => void;
  isLast: boolean;
}) {
  // The engine's last write, reconciled with the branches and the run's ending
  // (BUILD-08: a halted run's phase said Running beside its failed branch).
  const status = derivePhaseStatus(phase.status, phase.branches.map(b => b.status), workflowStatus);
  const [expanded, setExpanded] = useState(status !== 'complete');

  return (
    <div className="flex gap-3">
      {/* Timeline track: the phase's status icon, then a hairline to the next phase */}
      <div className="flex flex-col items-center shrink-0 w-5 pt-1.5">
        <StatusWord status={status} iconOnly />
        {!isLast && <div className="flex-1 w-px bg-line mt-1" />}
      </div>

      <div className="flex-1 pb-5 min-w-0">
        <button
          type="button"
          className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mb-2 min-h-7 coarse:min-h-11 text-left active:opacity-70"
          onClick={() => setExpanded(v => !v)}
          aria-expanded={expanded}
        >
          <ChevronRight className={`w-3.5 h-3.5 text-fg-muted transition-transform ${expanded ? 'rotate-90' : ''}`} aria-hidden="true" />
          <span className="text-body font-semibold text-fg">{phase.name}</span>
          <span className="text-cap text-fg-muted whitespace-nowrap">
            <span className="font-mono tabular-nums">{phase.branches.length}</span> branch{phase.branches.length !== 1 ? 'es' : ''}
          </span>
          <StatusWord status={status} className="ml-1" />
        </button>

        {expanded && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {phase.branches.map(loop => (
              <BranchCard
                key={loop.id}
                loop={loop}
                onSelect={() => onSelectLoop(loop.id)}
                onStart={() => onStartLoop(loop.id)}
                onStop={() => onStopLoop(loop.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function WorkflowTimeline({ workflow, onSelectLoop, onStartLoop, onStopLoop, showWorkflowLink = true }: WorkflowTimelineProps) {
  const navigate = useNavigate();

  return (
    <div className="rounded-xl border border-line bg-surface-2 p-4">
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-body font-semibold text-fg truncate">{workflow.name}</h2>
          <StatusWord status={workflow.status} className="shrink-0" />
        </div>
        {showWorkflowLink && (
          <a
            href={`/workflows#${encodeURIComponent(workflow.folder)}`}
            className="flex items-center gap-1 text-cap text-fg-2 hover:text-fg hover:underline shrink-0 active:opacity-70"
            onClick={e => {
              e.preventDefault();
              navigate('/workflows#' + encodeURIComponent(workflow.folder));
            }}
          >
            View workflow <ArrowRight className="w-3 h-3" aria-hidden="true" />
          </a>
        )}
      </div>

      <div>
        {workflow.phases.map((phase, i) => (
          <PhaseNode
            key={phase.id}
            phase={phase}
            workflowStatus={workflow.status}
            onSelectLoop={onSelectLoop}
            onStartLoop={onStartLoop}
            onStopLoop={onStopLoop}
            isLast={i === workflow.phases.length - 1}
          />
        ))}
      </div>
    </div>
  );
}
