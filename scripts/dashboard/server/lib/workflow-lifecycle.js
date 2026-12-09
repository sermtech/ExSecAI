import fs from 'fs';
import path from 'path';
import { loadWorkflow, loadOrCreateState } from '../../../supervisor/workflow-state.js';
import { transition, BRANCH_TRANSITIONS } from '../../../supervisor/workflow-fsm.js';
import { saveState, appendLog, now, WorkflowError } from '../../../supervisor/workflow-utils.js';

/**
 * Reconcile branch statuses from Ralph loop ground truth.
 * Only reconciles branches with status 'running' -- leaves others unchanged.
 */
export function reconcileBranchStatuses(loopService, dir, state) {
  for (const phaseId of Object.keys(state.phases)) {
    const ps = state.phases[phaseId];
    for (const branchId of Object.keys(ps.branches)) {
      const bs = ps.branches[branchId];
      if (bs.status !== 'running') continue;

      if (!bs.ralphLoopId) {
        bs.status = transition(BRANCH_TRANSITIONS, bs.status, 'failed', 'branch');
        bs.pid = null;
        continue;
      }

      try {
        const loop = loopService.getLoop(bs.ralphLoopId);
        if (loop.status === 'complete') {
          bs.status = transition(BRANCH_TRANSITIONS, bs.status, 'complete', 'branch');
          bs.completedAt = bs.completedAt || now();
          bs.pid = null;
        } else {
          bs.status = transition(BRANCH_TRANSITIONS, bs.status, 'failed', 'branch');
          bs.pid = null;
        }
      } catch {
        bs.status = transition(BRANCH_TRANSITIONS, bs.status, 'failed', 'branch');
        bs.pid = null;
      }
    }
  }
}

/**
 * Detect zombie-running workflows and reconcile them to halted.
 * Called on startup.
 */
export function reconcileWorkflows(loopService, workflowsDir) {
  if (!fs.existsSync(workflowsDir)) return;

  const entries = fs.readdirSync(workflowsDir, { withFileTypes: true });
  let reconciled = 0;

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = path.join(workflowsDir, entry.name);

    const statePath = path.join(dir, 'workflow-state.json');
    if (!fs.existsSync(statePath)) continue;

    let state;
    try {
      state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch { continue; }

    if (state.status !== 'running') continue;

    console.log(`[Workflow] Reconciling zombie: ${entry.name} (was running, no orchestrator)`);

    reconcileBranchStatuses(loopService, dir, state);

    state.status = 'halted';
    saveState(dir, state);
    reconciled++;

    const logPath = path.join(dir, 'workflow.log');
    appendLog(logPath, 'Workflow reconciled after server restart -- set to halted');
  }

  if (reconciled > 0) {
    console.log(`[Workflow] Reconciled ${reconciled} zombie workflow(s) from previous session`);
  }
}

/**
 * Reset a workflow that is complete, halted, or failed back to idle.
 */
export function resetWorkflow(svc, idOrFolder, { scope = 'failed' } = {}) {
  const dir = svc._resolveDirOrThrow(idOrFolder);

  const wf = loadWorkflow(dir);
  if (svc._runningWorkflows.has(wf.id)) {
    throw new WorkflowError('Cannot reset a running workflow', 409);
  }

  const state = loadOrCreateState(dir, wf);
  if (state.status === 'running') {
    throw new WorkflowError('Cannot reset a running workflow (persisted state)', 409);
  }

  for (const [phaseId, ps] of Object.entries(state.phases)) {
    if (scope === 'failed') {
      // Only reset phases that have failed/paused/upstream_failed branches
      const hasFailing = Object.values(ps.branches).some(
        bs => bs.status === 'failed' || bs.status === 'paused' || bs.status === 'upstream_failed',
      );
      if (!hasFailing && ps.status === 'complete') continue;
      for (const bs of Object.values(ps.branches)) {
        if (bs.status === 'failed' || bs.status === 'paused' || bs.status === 'upstream_failed') {
          bs.status = 'pending';
          bs.completedAt = null;
          bs.restarts = 0;
        }
      }
      if (ps.status !== 'complete') {
        if (ps.gate) {
          ps.gate.status = 'pending';
          ps.gate.retries = 0;
          // Preserve ps.gate.attempts (evaluation history)
        }
        ps.status = 'pending';
      }
    } else {
      // scope='all': reset everything
      for (const bs of Object.values(ps.branches)) {
        bs.status = 'pending';
        bs.completedAt = null;
        bs.restarts = 0;
      }
      if (ps.gate) {
        ps.gate.status = 'pending';
        ps.gate.retries = 0;
        // Preserve ps.gate.attempts
      }
      ps.status = 'pending';
      ps.startedAt = null;
    }
  }

  state.status = 'idle';
  saveState(dir, state);
  svc._broadcastStateChange?.('workflow', wf.id, 'idle');
  return { ok: true };
}
