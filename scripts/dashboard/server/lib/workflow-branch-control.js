import fs from 'fs';
import path from 'path';
import { loadWorkflow, loadOrCreateState } from '../../../supervisor/workflow-state.js';
import { startBranch } from '../../../supervisor/workflow-branch-launcher.js';
import { transition, BRANCH_TRANSITIONS } from '../../../supervisor/workflow-fsm.js';
import { saveState, findBranch, now, WorkflowError } from '../../../supervisor/workflow-utils.js';

/**
 * Branch control operations for WorkflowService.
 * All methods receive the service instance as `svc` to access loopService,
 * _runningWorkflows, and _resolveDirOrThrow.
 */

export function _branchCommand(svc, idOrFolder, branchId, commandType) {
  const dir = svc._resolveDirOrThrow(idOrFolder);
  const wf = loadWorkflow(dir);
  const entry = svc._runningWorkflows.get(wf.id);
  if (entry) {
    return new Promise((resolve, reject) => {
      entry.commands.push({ type: commandType, branchId, resolve, reject });
    });
  }
  const state = loadOrCreateState(dir, wf);
  const found = findBranch(state, branchId);
  if (!found) throw new WorkflowError('Branch not found', 404);
  const { bs } = found;
  return { dir, state, wf, bs, found };
}

export function pauseBranch(svc, idOrFolder, branchId) {
  const ctx = _branchCommand(svc, idOrFolder, branchId, 'pause_branch');
  if (ctx instanceof Promise) return ctx;
  const { dir, state, bs } = ctx;
  transition(BRANCH_TRANSITIONS, bs.status, 'paused', 'branch');
  if (bs.ralphLoopId) {
    try { svc.loopService.stopLoop(bs.ralphLoopId); } catch { /* best effort */ }
  }
  bs.status = 'paused';
  saveState(dir, state);
  return { ok: true };
}

export function stopBranch(svc, idOrFolder, branchId) {
  const ctx = _branchCommand(svc, idOrFolder, branchId, 'stop_branch');
  if (ctx instanceof Promise) return ctx;
  const { dir, state, bs } = ctx;
  if (bs.ralphLoopId && (bs.status === 'running' || bs.status === 'paused')) {
    try { svc.loopService.stopLoop(bs.ralphLoopId); } catch { /* best effort */ }
  }
  bs.status = transition(BRANCH_TRANSITIONS, bs.status, 'failed', 'branch');
  bs.completedAt = now();
  bs.pid = null;
  saveState(dir, state);
  return { ok: true };
}

export function playBranch(svc, idOrFolder, branchId) {
  const ctx = _branchCommand(svc, idOrFolder, branchId, 'play_branch');
  if (ctx instanceof Promise) return ctx;
  const { dir, state, wf, bs, found } = ctx;
  transition(BRANCH_TRANSITIONS, bs.status, 'running', 'branch');

  if (bs.ralphLoopId) {
    const branchDir = path.join(dir, 'branches', branchId);
    const statePath = path.join(branchDir, 'ralph-state.json');
    if (fs.existsSync(statePath)) {
      try {
        const stateData = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
        const blocked = Object.entries(stateData).filter(([, v]) => v.blocked);
        if (blocked.length > 0) {
          console.log(`[workflow-service] Clearing ${blocked.length} blocked stories for ${branchId}: ${blocked.map(([k]) => k).join(', ')}`);
          fs.writeFileSync(statePath, '{}', 'utf-8');
        }
      } catch { /* ignore */ }
    }
    svc.loopService.startLoop(bs.ralphLoopId);
  } else {
    // Never started -- find branch definition and create loop
    let branchDef = null;
    for (const phase of wf.phases) {
      branchDef = phase.branches.find(b => b.id === branchId);
      if (branchDef) break;
    }
    if (!branchDef) throw new WorkflowError('Branch definition not found', 404);
    const result = startBranch(dir, branchDef, svc.loopService);
    bs.ralphLoopId = result.loopId;
    bs.startedAt = now();
  }

  bs.status = 'running';
  if (bs.completedAt) bs.completedAt = null;
  bs.restarts = 0;

  // If the workflow itself is not actively running (complete/halted/failed),
  // reset its status and restart the orchestrator so it monitors this branch.
  if (state.status === 'complete' || state.status === 'halted' || state.status === 'failed') {
    state.status = 'idle';
    const phaseState = state.phases[found.phaseId];
    if (phaseState && phaseState.status !== 'running') phaseState.status = 'pending';
    saveState(dir, state);
    // Re-enter startWorkflow to register the orchestrator (state is now idle/pending)
    return svc.startWorkflow(idOrFolder);
  }

  saveState(dir, state);
  return { ok: true };
}

export function skipBranch(svc, idOrFolder, branchId) {
  const ctx = _branchCommand(svc, idOrFolder, branchId, 'skip_branch');
  if (ctx instanceof Promise) return ctx;
  const { dir, state, bs } = ctx;
  transition(BRANCH_TRANSITIONS, bs.status, 'skipped', 'branch');
  if (bs.ralphLoopId && bs.status === 'running') {
    try { svc.loopService.stopLoop(bs.ralphLoopId); } catch { /* best effort */ }
  }
  bs.status = 'skipped';
  bs.completedAt = now();
  saveState(dir, state);
  return { ok: true };
}

export function resetBranch(svc, idOrFolder, branchId, { clearLog = false } = {}) {
  const dir = svc._resolveDirOrThrow(idOrFolder);
  const wf = loadWorkflow(dir);

  if (svc._runningWorkflows.has(wf.id)) {
    throw new WorkflowError('Cannot reset branch while workflow is running', 409);
  }

  const state = loadOrCreateState(dir, wf);
  const found = findBranch(state, branchId);
  if (!found) throw new WorkflowError('Branch not found', 404);
  const { bs } = found;

  if (bs.status === 'running') {
    throw new WorkflowError('Cannot reset a running branch', 409);
  }

  // Stop ralph loop if it exists and is running
  if (bs.ralphLoopId) {
    try { svc.loopService.stopLoop(bs.ralphLoopId); } catch { /* best effort */ }
  }

  // Reset branch state
  bs.status = 'pending';
  bs.completedAt = null;
  bs.restarts = 0;

  // Clear ralph-state.json (story progress)
  const branchDir = path.join(dir, 'branches', branchId);
  const statePath = path.join(branchDir, 'ralph-state.json');
  if (fs.existsSync(statePath)) {
    fs.writeFileSync(statePath, '{}', 'utf-8');
  }

  // Optionally clear log
  if (clearLog) {
    const logPath = path.join(branchDir, 'ralph-loop.log');
    if (fs.existsSync(logPath)) fs.writeFileSync(logPath, '', 'utf-8');
  }

  // Reset parent phase if needed
  const ps = state.phases[found.phaseId];
  if (ps && ps.status === 'complete') {
    ps.status = 'pending';
    if (ps.gate) {
      ps.gate.status = 'pending';
      ps.gate.retries = 0;
    }
  }

  saveState(dir, state);
  return { ok: true };
}
