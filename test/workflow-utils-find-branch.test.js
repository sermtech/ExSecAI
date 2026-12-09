/**
 * `findBranch` -- "which phase is this branch in", and the only part of
 * `workflow-commands.js` that outlived it.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS FILE EXISTS INSTEAD OF `workflow-commands.test.js`
 * ---------------------------------------------------------------------------
 *
 * Stage 6 deleted `workflow-orchestrator.js` and `workflow-commands.js`. That
 * file's 567 lines were almost entirely `processCommands` tests, which went with
 * the command processor -- the graph engine has its own control plane and its own
 * coverage of it (`test/workflow-graph-runner.test.js`,
 * `scripts/automation/test/controller.test.ts`).
 *
 * `findBranch` did NOT go with it. It is DEFINED in `workflow-utils.js`, which
 * survives, and `workflow-commands.js` only ever re-exported it -- so these three
 * cases were testing a surviving function through a dying door. They are repointed
 * at the definition rather than deleted, because `workflow-graph-runner.js` and
 * `workflow-service.js` both still call it.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findBranch } from '../scripts/supervisor/workflow-utils.js';

/** A workflow-state.json shaped enough for a branch lookup. */
function createMockState(phaseDefs = {}) {
  const phases = {};
  for (const [phaseId, branches] of Object.entries(phaseDefs)) {
    const branchState = {};
    for (const [branchId, overrides] of Object.entries(branches)) {
      branchState[branchId] = {
        status: 'pending',
        ralphLoopId: null,
        startedAt: null,
        completedAt: null,
        pid: null,
        restarts: 0,
        restartAfter: null,
        ...overrides,
      };
    }
    phases[phaseId] = {
      status: 'running',
      startedAt: new Date().toISOString(),
      branches: branchState,
      gate: { status: 'pending', retries: 0, attempts: [] },
    };
  }
  return { id: 'test-wf', status: 'running', phases, updatedAt: new Date().toISOString() };
}

describe('findBranch', () => {
  it('finds a branch in the first phase', () => {
    const state = createMockState({ p1: { b1: { status: 'running' } } });
    const result = findBranch(state, 'b1');
    assert.ok(result);
    assert.equal(result.phaseId, 'p1');
    assert.equal(result.bs.status, 'running');
  });

  it('finds a branch in a LATER phase, not just the first', () => {
    const state = createMockState({
      p1: { b1: { status: 'complete' } },
      p2: { b2: { status: 'running' } },
    });
    const result = findBranch(state, 'b2');
    assert.ok(result);
    assert.equal(result.phaseId, 'p2');
  });

  it('returns null for an unknown branchId rather than throwing', () => {
    // Callers branch on the null -- `workflow-service.js` turns it into a 404
    // naming the branch, which a throw here would turn into a 500.
    const state = createMockState({ p1: { b1: { status: 'running' } } });
    assert.equal(findBranch(state, 'nonexistent'), null);
  });
});
