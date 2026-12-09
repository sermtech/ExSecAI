import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { loadWorkflow, loadOrCreateState, reconcileState } from '../scripts/supervisor/workflow-state.js';
import { saveState } from '../scripts/supervisor/workflow-utils.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'wf-state-test-'));
}

function freshBranch(overrides = {}) {
  return {
    status: 'pending', ralphLoopId: null, startedAt: null,
    completedAt: null, pid: null, restarts: 0, ...overrides,
  };
}

function freshPhase(branchIds, overrides = {}) {
  const branches = {};
  for (const id of branchIds) branches[id] = freshBranch();
  return {
    status: 'pending', startedAt: null,
    branches,
    gate: { status: 'pending', retries: 0, attempts: [] },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// loadWorkflow
// ---------------------------------------------------------------------------

describe('loadWorkflow', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = makeTmpDir(); });
  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  it('parses workflow.json from dir', () => {
    const wf = { id: 'wf-1', name: 'Test WF', phases: [] };
    fs.writeFileSync(path.join(tmpDir, 'workflow.json'), JSON.stringify(wf), 'utf8');
    const result = loadWorkflow(tmpDir);
    assert.equal(result.id, 'wf-1');
    assert.equal(result.name, 'Test WF');
  });

  it('throws when workflow.json is missing', () => {
    assert.throws(() => loadWorkflow(tmpDir), /workflow\.json not found/);
  });
});

// ---------------------------------------------------------------------------
// reconcileState
// ---------------------------------------------------------------------------

describe('reconcileState', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = makeTmpDir(); });
  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); });

  it('adds missing phases from workflow definition', () => {
    const workflow = {
      id: 'wf-new',
      phases: [
        { id: 'phase-1', branches: [{ id: 'b1' }] },
        { id: 'phase-2', branches: [{ id: 'b2' }] },
      ],
    };
    const staleState = {
      workflowId: 'wf-old',
      status: 'idle',
      phases: {
        'phase-1': freshPhase(['b1'], { status: 'complete', branches: { 'b1': freshBranch({ status: 'complete' }) } }),
      },
    };

    const result = reconcileState(staleState, workflow, tmpDir);

    assert.equal(result.phases['phase-1'].status, 'complete');
    assert.equal(result.phases['phase-1'].branches['b1'].status, 'complete');
    assert.ok(result.phases['phase-2']);
    assert.equal(result.phases['phase-2'].status, 'pending');
    assert.equal(result.phases['phase-2'].branches['b2'].status, 'pending');
    assert.equal(result.workflowId, 'wf-new');
  });

  it('adds missing branches within existing phases', () => {
    const workflow = {
      id: 'wf-1',
      phases: [{ id: 'p1', branches: [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }] }],
    };
    const state = {
      workflowId: 'wf-1',
      status: 'idle',
      phases: { 'p1': freshPhase(['b1']) },
    };

    const result = reconcileState(state, workflow, tmpDir);

    assert.ok(result.phases['p1'].branches['b1']);
    assert.ok(result.phases['p1'].branches['b2']);
    assert.ok(result.phases['p1'].branches['b3']);
    assert.equal(result.phases['p1'].branches['b2'].status, 'pending');
  });

  it('removes orphaned phases not in workflow definition', () => {
    const workflow = {
      id: 'wf-1',
      phases: [{ id: 'phase-2', branches: [{ id: 'b1' }] }],
    };
    const state = {
      workflowId: 'wf-1',
      status: 'idle',
      phases: {
        'phase-1': freshPhase(['old-b'], { status: 'complete' }),
        'phase-2': freshPhase(['b1']),
      },
    };

    const result = reconcileState(state, workflow, tmpDir);

    assert.equal(result.phases['phase-1'], undefined);
    assert.ok(result.phases['phase-2']);
  });

  it('removes orphaned branches not in workflow definition', () => {
    const workflow = {
      id: 'wf-1',
      phases: [{ id: 'p1', branches: [{ id: 'b2' }] }],
    };
    const state = {
      workflowId: 'wf-1',
      status: 'idle',
      phases: {
        'p1': { ...freshPhase(['b1', 'b2']), branches: {
          'b1': freshBranch({ status: 'complete' }),
          'b2': freshBranch(),
        }},
      },
    };

    const result = reconcileState(state, workflow, tmpDir);

    assert.equal(result.phases['p1'].branches['b1'], undefined);
    assert.ok(result.phases['p1'].branches['b2']);
  });

  it('preserves existing statuses (no reset)', () => {
    const workflow = {
      id: 'wf-1',
      phases: [{ id: 'p1', branches: [{ id: 'b1' }, { id: 'b2' }] }],
    };
    const state = {
      workflowId: 'wf-1',
      status: 'running',
      events: [],
      phases: {
        'p1': { ...freshPhase(['b1', 'b2']), status: 'running', branches: {
          'b1': freshBranch({ status: 'running', ralphLoopId: 'loop-99' }),
          'b2': freshBranch(),
        }},
      },
    };

    // Write state file so saveState has a path if called
    fs.writeFileSync(path.join(tmpDir, 'workflow-state.json'), JSON.stringify(state, null, 2), 'utf8');
    const beforeMtime = fs.statSync(path.join(tmpDir, 'workflow-state.json')).mtimeMs;

    const result = reconcileState(structuredClone(state), workflow, tmpDir);

    // No mutations -> file not re-saved
    const afterMtime = fs.statSync(path.join(tmpDir, 'workflow-state.json')).mtimeMs;
    assert.equal(beforeMtime, afterMtime);

    assert.equal(result.status, 'running');
    assert.equal(result.phases['p1'].branches['b1'].status, 'running');
    assert.equal(result.phases['p1'].branches['b1'].ralphLoopId, 'loop-99');
  });

  it('ensures events array when missing', () => {
    const workflow = {
      id: 'wf-1',
      phases: [{ id: 'p1', branches: [{ id: 'b1' }] }],
    };
    const state = {
      workflowId: 'wf-1',
      status: 'idle',
      phases: { 'p1': freshPhase(['b1']) },
      // events field deliberately absent
    };

    const result = reconcileState(state, workflow, tmpDir);
    assert.ok(Array.isArray(result.events));
  });
});

// ---------------------------------------------------------------------------
// loadOrCreateState
// ---------------------------------------------------------------------------

describe('loadOrCreateState', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = makeTmpDir(); });
  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); });

  it('creates fresh state when no file exists', () => {
    const workflow = {
      id: 'wf-new',
      phases: [
        { id: 'p1', branches: [{ id: 'b1' }] },
        { id: 'p2', branches: [{ id: 'b2' }, { id: 'b3' }] },
      ],
    };

    const result = loadOrCreateState(tmpDir, workflow);

    assert.equal(result.workflowId, 'wf-new');
    assert.equal(result.status, 'idle');
    assert.ok(result.phases['p1']);
    assert.ok(result.phases['p2']);
    assert.equal(result.phases['p1'].branches['b1'].status, 'pending');
    assert.equal(result.phases['p2'].branches['b2'].status, 'pending');
    // State should be persisted to disk
    assert.ok(fs.existsSync(path.join(tmpDir, 'workflow-state.json')));
  });

  it('reconciles stale state from disk', () => {
    const staleState = {
      workflowId: 'wf-old',
      status: 'failed',
      updatedAt: '2026-01-01',
      phases: {
        'p1': freshPhase(['branch-a']),
      },
    };
    fs.writeFileSync(path.join(tmpDir, 'workflow-state.json'), JSON.stringify(staleState, null, 2), 'utf8');

    const workflow = {
      id: 'wf-new',
      phases: [
        { id: 'p1', branches: [{ id: 'branch-a' }, { id: 'branch-b' }] },
        { id: 'p2', branches: [{ id: 'branch-c' }] },
      ],
    };

    const result = loadOrCreateState(tmpDir, workflow);

    assert.equal(result.workflowId, 'wf-new');
    assert.ok(result.phases['p1'].branches['branch-a']);
    assert.ok(result.phases['p1'].branches['branch-b']);
    assert.ok(result.phases['p2']);
    assert.ok(result.phases['p2'].branches['branch-c']);
  });
});

// ---------------------------------------------------------------------------
// saveState
// ---------------------------------------------------------------------------

describe('saveState', () => {
  let tmpDir;
  const realRename = fs.renameSync;
  beforeEach(() => { tmpDir = makeTmpDir(); });
  afterEach(() => {
    fs.renameSync = realRename;
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  });

  // A watcher or scanner holding workflow-state.json for an instant makes Windows
  // refuse the rename with EPERM; one refusal used to fail the save (and the run).
  it('lands the state when the rename over workflow-state.json is refused for a moment', () => {
    let calls = 0;
    fs.renameSync = (from, to) => {
      calls += 1;
      if (calls <= 2) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      return realRename(from, to);
    };

    saveState(tmpDir, { workflowId: 'wf-1', status: 'running', phases: {} });

    const saved = JSON.parse(fs.readFileSync(path.join(tmpDir, 'workflow-state.json'), 'utf8'));
    assert.equal(saved.status, 'running');
    assert.ok(saved.updatedAt, 'saveState stamps updatedAt');
    assert.equal(calls, 3, 'two refusals, then the rename that succeeded');
  });
});
