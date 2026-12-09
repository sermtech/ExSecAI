/**
 * Workflow shared utilities -- single source of truth for helpers used
 * across workflow-orchestrator.js, workflow-commands.js, and workflow-service.js.
 */

import fs from 'fs';
import path from 'path';
import { now } from '../core/utils.js';
import { ServiceError } from '../core/service-error.js';
import { atomicWrite } from '../core/file-ops.js';

export { now };

export function appendLog(logPath, message) {
  fs.appendFileSync(logPath, `[${now()}] ${message}\n`, 'utf8');
}

/** Tmp file then rename, retried on a transient Windows lock (core/file-ops.js#atomicWrite). */
export function atomicWriteJson(filePath, data) {
  atomicWrite(filePath, JSON.stringify(data, null, 2));
}

export function saveState(dir, state) {
  state.updatedAt = now();
  atomicWriteJson(path.join(dir, 'workflow-state.json'), state);
}

/**
 * Find a branch across all phases by branchId.
 * @returns {{ phaseId: string, bs: object }} or null
 */
export function findBranch(state, branchId) {
  for (const [phaseId, ps] of Object.entries(state.phases)) {
    if (ps.branches[branchId]) {
      return { phaseId, bs: ps.branches[branchId] };
    }
  }
  return null;
}

export function createBranchState() {
  return {
    status: 'pending', ralphLoopId: null, startedAt: null,
    completedAt: null, pid: null, restarts: 0,
  };
}

export function createPhaseState(branches) {
  const ps = {
    status: 'pending', startedAt: null, branches: {},
    gate: { status: 'pending', retries: 0, attempts: [] },
  };
  for (const branch of branches) {
    ps.branches[branch.id] = createBranchState();
  }
  return ps;
}

export class WorkflowError extends ServiceError {}

// ---------------------------------------------------------------------------
// Branch mode (prd | goal | evolve | gan)
// ---------------------------------------------------------------------------

/**
 * The ralph modes a workflow branch may run in. Mirrors RalphLoopService's own
 * dispatch (createLoop -> _createPrdLoop / _createGoalLoop / _createEvolveLoop /
 * _createGanLoop), which has supported all four for a long time while
 * `startBranch` passed no mode at all and every branch therefore ran as 'prd'.
 *
 * Lives here rather than in the orchestrator so the generator and the gate
 * evaluator can share ONE list -- three copies of a vocabulary is how the copies
 * start disagreeing.
 */
export const BRANCH_MODES = ['prd', 'goal', 'evolve', 'gan'];

/**
 * The spec file a mode's loop reads, relative to the branch dir. Follows
 * RalphLoopService's own conventions: _createGoalLoop writes goal.md,
 * _createEvolveLoop writes evolve.md, prd and gan both use the PRD.
 */
export const BRANCH_MODE_SPEC_FILE = {
  prd: 'prd.md',
  gan: 'prd.md',
  goal: 'goal.md',
  evolve: 'evolve.md',
};

/** The createLoop field a mode's spec content must be passed as. */
export const BRANCH_MODE_CONTENT_FIELD = {
  prd: 'prdContent',
  gan: 'prdContent',
  goal: 'goalContent',
  evolve: 'evolveContent',
};

/**
 * Resolve a branch's mode, defaulting to 'prd'.
 *
 * ABSENT MEANS 'prd' -- every workflow.json written before 2026-08-06 has no
 * `mode` field and must behave exactly as it did. An unknown value throws rather
 * than falling back, so a typo in workflow.json is reported instead of quietly
 * running the wrong engine.
 *
 * @param {{id?: string, mode?: string}} branch
 * @returns {'prd'|'goal'|'evolve'|'gan'}
 */
export function resolveBranchMode(branch) {
  const mode = branch?.mode || 'prd';
  if (!BRANCH_MODES.includes(mode)) {
    throw new Error(
      `Branch "${branch?.id ?? '(unnamed)'}" has unsupported mode "${mode}" ` +
      `(expected one of: ${BRANCH_MODES.join(', ')})`,
    );
  }
  return mode;
}

/**
 * The spec filename inside the branch dir for this branch's mode.
 *
 * prd/gan honour an explicit `prdFile` (workflow.json stores it workflow-relative,
 * e.g. `branches/branch-1a/prd.md`, so only the basename is used); goal/evolve are
 * fixed by RalphLoopService's own conventions.
 */
export function branchSpecFileName(branch) {
  const mode = resolveBranchMode(branch);
  if (mode === 'goal' || mode === 'evolve') return BRANCH_MODE_SPEC_FILE[mode];
  return path.basename(branch.prdFile || BRANCH_MODE_SPEC_FILE.prd);
}

/**
 * Record an audit event into state.events.
 * @param {object} state
 * @param {string} type
 * @param {object} details
 */
export function recordEvent(state, type, details) {
  if (!state.events) state.events = [];
  state.events.push({ type, ...details, at: now() });
}
