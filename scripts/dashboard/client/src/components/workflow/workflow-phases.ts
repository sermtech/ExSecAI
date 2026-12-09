import type { WorkflowDetail, WorkflowBranch } from '../../lib/types';

/**
 * A phase's status as a reader should see it (BUILD-08). The engine writes a
 * phase's status when it enters and leaves it, so a run that halts or fails
 * mid-phase leaves the phase saying "running" next to a failed branch. The
 * branches and the run's own status settle it:
 *   - any failed branch fails the phase;
 *   - a phase still "running" (or checking its gate) in a run that is not
 *     running takes the run's ending: halted, failed, or stopped.
 * Statuses are the engine's strings; `flow/status-word.ts` turns them into words.
 */
export function derivePhaseStatus(phaseStatus: string, branchStatuses: string[], workflowStatus: string): string {
  if (branchStatuses.includes('failed')) return 'failed';
  const active = phaseStatus === 'running' || phaseStatus === 'gate_evaluating';
  if (active && workflowStatus !== 'running') {
    if (workflowStatus === 'halted' || workflowStatus === 'failed') return workflowStatus;
    return 'stopped';
  }
  return phaseStatus;
}

export interface BranchRow extends WorkflowBranch {
  status: string;
  /** The Ralph loop the branch drives, once the run has registered one. */
  loopId: string | null;
}

export interface PhaseRow {
  id: string;
  name: string;
  status: string;
  branches: BranchRow[];
}

/**
 * The workflow's phases and branches from workflow.json, each with its status in
 * the run state (BUILD-09: the timeline's fallback, and the phone's inspect list,
 * BUILD-04). A phase or branch the run never reached is `pending`.
 */
export function phaseRowsFromWorkflow(wf: WorkflowDetail): PhaseRow[] {
  const runStatus = wf.state?.status ?? 'idle';
  return (wf.phases || []).map(phase => {
    const ps = wf.state?.phases?.[phase.id];
    const branches: BranchRow[] = phase.branches.map(b => {
      const bs = ps?.branches?.[b.id];
      return { ...b, status: bs?.status ?? 'pending', loopId: bs?.ralphLoopId ?? null };
    });
    return {
      id: phase.id,
      name: phase.name,
      status: derivePhaseStatus(ps?.status ?? 'pending', branches.map(b => b.status), runStatus),
      branches,
    };
  });
}
