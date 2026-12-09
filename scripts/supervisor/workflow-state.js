/**
 * Workflow state management -- load, create, and reconcile workflow-state.json.
 *
 * Extracted from workflow-orchestrator.js so state logic can be tested
 * and imported independently.
 */

import fs from 'fs';
import path from 'path';
import { now, saveState, createBranchState, createPhaseState, appendLog } from './workflow-utils.js';

/**
 * Load workflow.json from a workflow directory.
 * @param {string} dir - absolute path to WORKFLOWS/{name}/
 * @returns {object} parsed workflow.json
 */
export function loadWorkflow(dir) {
  const wfPath = path.join(dir, 'workflow.json');
  if (!fs.existsSync(wfPath)) {
    throw new Error(`workflow.json not found in ${dir}`);
  }
  return JSON.parse(fs.readFileSync(wfPath, 'utf8'));
}

/**
 * Load or create workflow-state.json.
 * @param {string} dir
 * @param {object} workflow
 * @returns {object} state
 */
export function loadOrCreateState(dir, workflow) {
  const statePath = path.join(dir, 'workflow-state.json');
  if (fs.existsSync(statePath)) {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return reconcileState(state, workflow, dir);
  }

  const state = {
    workflowId: workflow.id,
    status: 'idle',
    startedAt: null,
    updatedAt: now(),
    currentPhase: null,
    cost: { total: 0, byPhase: {}, budget: workflow.budget || null },
    phases: {},
    events: [],
  };

  for (const phase of workflow.phases) {
    state.phases[phase.id] = createPhaseState(phase.branches);
  }

  saveState(dir, state);
  return state;
}

/**
 * Reconcile an existing state file against the current workflow definition.
 * Adds missing phases/branches, removes orphaned ones, and updates workflowId.
 * Existing entries keep their current status (no reset).
 * @param {object} state
 * @param {object} workflow
 * @param {string} dir
 * @returns {object} state (mutated in place if needed)
 */
export function reconcileState(state, workflow, dir) {
  let mutated = false;
  const wfPhaseIds = new Set(workflow.phases.map(p => p.id));

  // Update workflowId if it changed (workflow was regenerated)
  if (state.workflowId !== workflow.id) {
    state.workflowId = workflow.id;
    mutated = true;
  }

  // Ensure events array exists
  if (!state.events) {
    state.events = [];
    mutated = true;
  }

  // Remove orphaned phases (exist in state but not in workflow)
  for (const phaseId of Object.keys(state.phases)) {
    if (!wfPhaseIds.has(phaseId)) {
      // Stop any orphaned Ralph loops before deleting phase state (m12)
      const ps = state.phases[phaseId];
      for (const bs of Object.values(ps.branches || {})) {
        if (bs.ralphLoopId && bs.status === 'running') {
          appendLog(path.join(dir, 'workflow.log'), `Reconcile: removing orphaned phase state for ${phaseId} (loop ${bs.ralphLoopId} may need manual cleanup)`);
        }
      }
      delete state.phases[phaseId];
      mutated = true;
    }
  }

  // Add missing phases and reconcile branches within existing phases
  for (const phase of workflow.phases) {
    if (!state.phases[phase.id]) {
      // Entire phase is missing -- create fresh
      state.phases[phase.id] = createPhaseState(phase.branches);
      mutated = true;
    } else {
      // Phase exists -- reconcile its branches
      const phaseState = state.phases[phase.id];
      const wfBranchIds = new Set(phase.branches.map(b => b.id));

      // Remove orphaned branches
      for (const branchId of Object.keys(phaseState.branches)) {
        if (!wfBranchIds.has(branchId)) {
          delete phaseState.branches[branchId];
          mutated = true;
        }
      }

      // Add missing branches
      for (const branch of phase.branches) {
        if (!phaseState.branches[branch.id]) {
          phaseState.branches[branch.id] = createBranchState();
          mutated = true;
        }
      }
    }
  }

  if (mutated) {
    saveState(dir, state);
  }

  return state;
}
