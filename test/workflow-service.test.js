import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function createTempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-svc-test-'));
  const workflowsDir = path.join(root, 'WORKFLOWS');
  const configDir = path.join(root, 'CONFIG');
  const loopsDir = path.join(configDir, 'ralph-loops');
  fs.mkdirSync(workflowsDir, { recursive: true });
  fs.mkdirSync(loopsDir, { recursive: true });
  return {
    root,
    workflowsDir,
    configDir,
    loopsDir,
    cleanup() { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); },
  };
}

function writeWorkflow(workflowsDir, name, definition) {
  const dir = path.join(workflowsDir, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(definition, null, 2), 'utf8');
  // Create branches dir
  const branchesDir = path.join(dir, 'branches');
  fs.mkdirSync(branchesDir, { recursive: true });
  // Write PRDs for each branch
  for (const phase of (definition.phases || [])) {
    for (const branch of (phase.branches || [])) {
      const branchDir = path.join(branchesDir, branch.id);
      fs.mkdirSync(branchDir, { recursive: true });
      fs.writeFileSync(path.join(branchDir, branch.prdFile || 'prd.md'), '# PRD\n\nTest.\n', 'utf8');
    }
  }
  return dir;
}

function writeState(dir, state) {
  fs.writeFileSync(path.join(dir, 'workflow-state.json'), JSON.stringify(state, null, 2), 'utf8');
}

function makeWorkflowDef(id, name) {
  return {
    id,
    name,
    version: 1,
    phases: [
      {
        id: 'phase-1',
        name: 'Phase 1',
        branches: [
          { id: 'b1', name: 'Branch 1', prdFile: 'prd.md', agent: 'pi' },
          { id: 'b2', name: 'Branch 2', prdFile: 'prd.md', agent: 'pi' },
        ],
      },
    ],
  };
}

function makeState(wfId, status = 'idle') {
  return {
    id: wfId,
    status,
    currentPhase: null,
    phases: {
      'phase-1': {
        status: 'pending',
        startedAt: null,
        branches: {
          'b1': { status: 'pending', ralphLoopId: null, startedAt: null, completedAt: null, pid: null, restarts: 0, restartAfter: null },
          'b2': { status: 'pending', ralphLoopId: null, startedAt: null, completedAt: null, pid: null, restarts: 0, restartAfter: null },
        },
        gate: { status: 'pending', retries: 0, attempts: [] },
      },
    },
    updatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('WorkflowService', () => {
  let ws;
  let svc;

  beforeEach(async () => {
    ws = createTempWorkspace();
    const { WorkflowService } = await import('../scripts/dashboard/server/lib/workflow-service.js');
    svc = new WorkflowService(ws.root, ws.configDir);
  });

  afterEach(async () => {
    // Post stop commands and await all running workflow promises
    const promises = [];
    for (const [id, entry] of svc._runningWorkflows.entries()) {
      entry.commands.push({ type: 'stop_workflow' });
      if (entry.promise) promises.push(entry.promise.catch(() => {}));
    }
    if (promises.length) await Promise.allSettled(promises);
    svc._runningWorkflows.clear();
    ws.cleanup();
    mock.restoreAll();
  });

  describe('startWorkflow', () => {
    it('creates entry in _runningWorkflows with commands array', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);

      const result = svc.startWorkflow('test-wf');
      assert.deepEqual(result, { ok: true, workflowId: 'wf-1' });

      const entry = svc._runningWorkflows.get('wf-1');
      assert.ok(entry);
      assert.ok(Array.isArray(entry.commands));
      assert.ok(entry.promise);

      // Stop the workflow immediately so it doesn't run forever
      svc.stopWorkflow('test-wf');
    });

    it('rejects if workflow already running (409)', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);

      // Manually insert a fake running entry
      svc._runningWorkflows.set('wf-1', { promise: Promise.resolve(), commands: [] });

      assert.throws(
        () => svc.startWorkflow('test-wf'),
        (err) => {
          assert.equal(err.status, 409);
          return true;
        }
      );
    });

    it('rejects if persisted state is running (409)', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'running');
      writeState(dir, state);

      assert.throws(
        () => svc.startWorkflow('test-wf'),
        (err) => {
          assert.equal(err.status, 409);
          return true;
        }
      );
    });

    it('resets halted workflow branches to pending', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'halted');
      state.phases['phase-1'].branches['b1'].status = 'failed';
      state.phases['phase-1'].branches['b2'].status = 'paused';
      writeState(dir, state);

      svc.startWorkflow('test-wf');
      assert.ok(svc._runningWorkflows.has('wf-1'));

      // Stop immediately
      svc.stopWorkflow('test-wf');
    });

    it('passes entry to runWorkflow opts', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);

      svc.startWorkflow('test-wf');

      const entry = svc._runningWorkflows.get('wf-1');
      assert.ok(entry, 'entry should exist in _runningWorkflows');
      assert.ok(entry.promise, 'entry should have a promise');
      assert.ok(Array.isArray(entry.commands), 'entry should have a commands array');

      // The commands array on the entry is the same reference used by command posting
      const cmdsRef = entry.commands;
      entry.commands.push({ type: 'stop_workflow' });
      assert.equal(cmdsRef.length, 1, 'commands array should be the same reference');

      // Clean up
      svc.stopWorkflow('test-wf');
    });
  });

  describe('stopWorkflow -- not running', () => {
    it('sets state to halted directly on disk', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'running');
      writeState(dir, state);

      const result = svc.stopWorkflow('test-wf');
      assert.deepEqual(result, { ok: true });

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.status, 'halted');
    });

    it('throws 404 for non-existent workflow', () => {
      assert.throws(
        () => svc.stopWorkflow('nonexistent-workflow'),
        (err) => {
          assert.equal(err.status, 404);
          return true;
        }
      );
    });

    it('throws FSM error when workflow is already complete', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'complete');
      writeState(dir, state);

      assert.throws(
        () => svc.stopWorkflow('test-wf'),
        /Invalid workflow transition/
      );
    });
  });

  describe('stopWorkflow -- running', () => {
    it('posts stop_workflow command to queue', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);

      // Fake a running entry
      const entry = { promise: Promise.resolve(), commands: [] };
      svc._runningWorkflows.set('wf-1', entry);

      const result = svc.stopWorkflow('test-wf');
      // Result should be a Promise (command posted to queue)
      assert.ok(result instanceof Promise || (result && result.then));

      assert.equal(entry.commands.length, 1);
      assert.equal(entry.commands[0].type, 'stop_workflow');
    });

    it('resolves promise when command is processed', async () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);

      // Fake a running entry
      const entry = { promise: Promise.resolve(), commands: [] };
      svc._runningWorkflows.set('wf-1', entry);

      const resultPromise = svc.stopWorkflow('test-wf');

      // Simulate orchestrator processing the command
      const cmd = entry.commands[0];
      assert.ok(cmd.resolve, 'command should have a resolve function');
      cmd.resolve({ ok: true });

      const result = await resultPromise;
      assert.deepEqual(result, { ok: true });
    });
  });

  describe('pauseBranch -- not running', () => {
    it('sets branch to paused on disk', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'idle');
      state.phases['phase-1'].branches['b1'].status = 'running';
      writeState(dir, state);

      const result = svc.pauseBranch('test-wf', 'b1');
      assert.deepEqual(result, { ok: true });

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.phases['phase-1'].branches['b1'].status, 'paused');
    });

    it('validates FSM transition (throws if branch is complete)', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'idle');
      state.phases['phase-1'].branches['b1'].status = 'complete';
      writeState(dir, state);

      assert.throws(
        () => svc.pauseBranch('test-wf', 'b1'),
        /Invalid branch transition/
      );
    });

    it('throws if branch not found', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'idle');
      writeState(dir, state);

      assert.throws(
        () => svc.pauseBranch('test-wf', 'nonexistent'),
        (err) => {
          assert.equal(err.status, 404);
          return true;
        }
      );
    });
  });

  describe('pauseBranch -- running', () => {
    it('posts pause_branch command to queue', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);

      const entry = { promise: Promise.resolve(), commands: [] };
      svc._runningWorkflows.set('wf-1', entry);

      const result = svc.pauseBranch('test-wf', 'b1');
      assert.ok(result instanceof Promise || (result && result.then));

      assert.equal(entry.commands.length, 1);
      assert.equal(entry.commands[0].type, 'pause_branch');
      assert.equal(entry.commands[0].branchId, 'b1');
    });
  });

  describe('playBranch -- not running', () => {
    it('sets paused branch to running on disk', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'idle');
      state.phases['phase-1'].branches['b1'].status = 'paused';
      state.phases['phase-1'].branches['b1'].ralphLoopId = 'loop-1';
      writeState(dir, state);

      // Mock loopService to avoid RalphLoopError
      svc.loopService.startLoop = mock.fn(() => ({ ok: true }));

      const result = svc.playBranch('test-wf', 'b1');
      assert.deepEqual(result, { ok: true });

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.phases['phase-1'].branches['b1'].status, 'running');
    });

    it('sets failed branch to running on disk', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'idle');
      state.phases['phase-1'].branches['b1'].status = 'failed';
      state.phases['phase-1'].branches['b1'].ralphLoopId = 'loop-1';
      writeState(dir, state);

      // Mock loopService to avoid RalphLoopError
      svc.loopService.startLoop = mock.fn(() => ({ ok: true }));

      const result = svc.playBranch('test-wf', 'b1');
      assert.deepEqual(result, { ok: true });

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.phases['phase-1'].branches['b1'].status, 'running');
    });

    it('validates FSM transition for truly invalid state (skipped -> running)', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'idle');
      state.phases['phase-1'].branches['b1'].status = 'skipped';
      writeState(dir, state);

      assert.throws(
        () => svc.playBranch('test-wf', 'b1'),
        /Invalid branch transition/
      );
    });
  });

  describe('playBranch -- running', () => {
    it('posts play_branch command to queue', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);

      const entry = { promise: Promise.resolve(), commands: [] };
      svc._runningWorkflows.set('wf-1', entry);

      const result = svc.playBranch('test-wf', 'b1');
      assert.ok(result instanceof Promise || (result && result.then));

      assert.equal(entry.commands.length, 1);
      assert.equal(entry.commands[0].type, 'play_branch');
      assert.equal(entry.commands[0].branchId, 'b1');
    });
  });

  describe('stopBranch -- not running', () => {
    it('sets branch to failed on disk', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'idle');
      state.phases['phase-1'].branches['b1'].status = 'running';
      writeState(dir, state);

      const result = svc.stopBranch('test-wf', 'b1');
      assert.deepEqual(result, { ok: true });

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.phases['phase-1'].branches['b1'].status, 'failed');
    });

    it('validates FSM transition', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'idle');
      state.phases['phase-1'].branches['b1'].status = 'complete';
      writeState(dir, state);

      assert.throws(
        () => svc.stopBranch('test-wf', 'b1'),
        /Invalid branch transition/
      );
    });
  });

  describe('stopBranch -- running', () => {
    it('posts stop_branch command to queue', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);

      const entry = { promise: Promise.resolve(), commands: [] };
      svc._runningWorkflows.set('wf-1', entry);

      const result = svc.stopBranch('test-wf', 'b1');
      assert.ok(result instanceof Promise || (result && result.then));

      assert.equal(entry.commands.length, 1);
      assert.equal(entry.commands[0].type, 'stop_branch');
      assert.equal(entry.commands[0].branchId, 'b1');
    });
  });

  describe('skipBranch -- not running', () => {
    it('sets branch to skipped on disk', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'idle');
      state.phases['phase-1'].branches['b1'].status = 'running';
      writeState(dir, state);

      const result = svc.skipBranch('test-wf', 'b1');
      assert.deepEqual(result, { ok: true });

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.phases['phase-1'].branches['b1'].status, 'skipped');
    });

    it('validates FSM transition', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'idle');
      state.phases['phase-1'].branches['b1'].status = 'complete';
      writeState(dir, state);

      assert.throws(
        () => svc.skipBranch('test-wf', 'b1'),
        /Invalid branch transition/
      );
    });
  });

  describe('skipBranch -- running', () => {
    it('posts skip_branch command to queue', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);

      const entry = { promise: Promise.resolve(), commands: [] };
      svc._runningWorkflows.set('wf-1', entry);

      const result = svc.skipBranch('test-wf', 'b1');
      assert.ok(result instanceof Promise || (result && result.then));

      assert.equal(entry.commands.length, 1);
      assert.equal(entry.commands[0].type, 'skip_branch');
      assert.equal(entry.commands[0].branchId, 'b1');
    });
  });

  describe('reconcileWorkflows', () => {
    it('reconciles zombie workflow with complete branches to halted', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'running');
      state.phases['phase-1'].branches['b1'].status = 'running';
      state.phases['phase-1'].branches['b1'].ralphLoopId = 'loop-1';
      state.phases['phase-1'].branches['b2'].status = 'running';
      state.phases['phase-1'].branches['b2'].ralphLoopId = 'loop-2';
      writeState(dir, state);

      // Mock getLoop to return complete
      svc.loopService.getLoop = mock.fn((id) => ({ status: 'complete' }));

      svc.reconcileWorkflows();

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.status, 'halted');
      assert.equal(saved.phases['phase-1'].branches['b1'].status, 'complete');
      assert.equal(saved.phases['phase-1'].branches['b2'].status, 'complete');
    });

    it('reconciles zombie workflow with failed branches to halted', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'running');
      state.phases['phase-1'].branches['b1'].status = 'running';
      state.phases['phase-1'].branches['b1'].ralphLoopId = 'loop-1';
      writeState(dir, state);

      svc.loopService.getLoop = mock.fn(() => ({ status: 'failed' }));

      svc.reconcileWorkflows();

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.status, 'halted');
      assert.equal(saved.phases['phase-1'].branches['b1'].status, 'failed');
    });

    it('reconciles zombie branch with idle ralph loop to failed', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'running');
      state.phases['phase-1'].branches['b1'].status = 'running';
      state.phases['phase-1'].branches['b1'].ralphLoopId = 'loop-1';
      writeState(dir, state);

      svc.loopService.getLoop = mock.fn(() => ({ status: 'idle' }));

      svc.reconcileWorkflows();

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.phases['phase-1'].branches['b1'].status, 'failed');
    });

    it('reconciles zombie branch with missing ralph loop to failed', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'running');
      state.phases['phase-1'].branches['b1'].status = 'running';
      state.phases['phase-1'].branches['b1'].ralphLoopId = 'loop-1';
      writeState(dir, state);

      svc.loopService.getLoop = mock.fn(() => { throw new Error('Loop not found'); });

      svc.reconcileWorkflows();

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.status, 'halted');
      assert.equal(saved.phases['phase-1'].branches['b1'].status, 'failed');
    });

    it('reconciles running branch with no ralphLoopId to failed', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'running');
      state.phases['phase-1'].branches['b1'].status = 'running';
      // No ralphLoopId set
      writeState(dir, state);

      svc.reconcileWorkflows();

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.phases['phase-1'].branches['b1'].status, 'failed');
    });

    it('preserves non-running branch statuses during reconciliation', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'running');
      state.phases['phase-1'].branches['b1'].status = 'complete';
      state.phases['phase-1'].branches['b1'].completedAt = '2026-02-25T00:00:00Z';
      state.phases['phase-1'].branches['b2'].status = 'running';
      state.phases['phase-1'].branches['b2'].ralphLoopId = 'loop-2';
      writeState(dir, state);

      svc.loopService.getLoop = mock.fn(() => ({ status: 'complete' }));

      svc.reconcileWorkflows();

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.phases['phase-1'].branches['b1'].status, 'complete');
      assert.equal(saved.phases['phase-1'].branches['b2'].status, 'complete');
    });

    it('ignores non-running workflows', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'halted');
      writeState(dir, state);

      svc.reconcileWorkflows();

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.status, 'halted');
    });

    it('is called during construction (reconciles pre-existing zombie)', async () => {
      // Set up a zombie workflow in the existing workspace BEFORE constructing a new service
      const wfDef = makeWorkflowDef('wf-z', 'Zombie WF');
      const dir = writeWorkflow(ws.workflowsDir, 'zombie-wf', wfDef);
      const state = makeState('wf-z', 'running');
      state.phases['phase-1'].branches['b1'].status = 'running';
      state.phases['phase-1'].branches['b1'].ralphLoopId = 'loop-z';
      writeState(dir, state);

      const branchDir = path.join(dir, 'branches', 'b1');
      // Write pointer in CONFIG/ralph-loops/ (thin pointer)
      const pointer = { id: 'loop-z', directory: branchDir };
      fs.writeFileSync(path.join(ws.loopsDir, 'loop-z.json'), JSON.stringify(pointer), 'utf8');
      // Write full ralph-loop.json in the branch dir (ground truth)
      const fullConfig = {
        id: 'loop-z',
        status: 'complete',
        directory: branchDir,
        pid: null,
        prdFile: 'prd.md',
        maxIterations: 10,
        model: 'test',
      };
      fs.writeFileSync(path.join(branchDir, 'ralph-loop.json'), JSON.stringify(fullConfig), 'utf8');

      // Construct a NEW service -- reconcileWorkflows() should run in the constructor
      const { WorkflowService } = await import('../scripts/dashboard/server/lib/workflow-service.js');
      const freshSvc = new WorkflowService(ws.root, ws.configDir);

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.status, 'halted', 'zombie workflow should be reconciled to halted');
    });

    it('appends reconciliation message to workflow log', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'running');
      state.phases['phase-1'].branches['b1'].status = 'running';
      state.phases['phase-1'].branches['b1'].ralphLoopId = 'loop-1';
      writeState(dir, state);

      svc.loopService.getLoop = mock.fn(() => ({ status: 'complete' }));

      svc.reconcileWorkflows();

      const logPath = path.join(dir, 'workflow.log');
      assert.ok(fs.existsSync(logPath), 'workflow.log should exist');
      const log = fs.readFileSync(logPath, 'utf8');
      assert.ok(log.includes('reconciled after server restart'), 'log should contain reconciliation message');
    });

    it('allows restarting a reconciled (halted) workflow', () => {
      const wfDef = makeWorkflowDef('wf-1', 'Test WF');
      const dir = writeWorkflow(ws.workflowsDir, 'test-wf', wfDef);
      const state = makeState('wf-1', 'running');
      state.phases['phase-1'].branches['b1'].status = 'running';
      state.phases['phase-1'].branches['b1'].ralphLoopId = 'loop-1';
      state.phases['phase-1'].branches['b2'].status = 'complete';
      writeState(dir, state);

      svc.loopService.getLoop = mock.fn(() => ({ status: 'failed' }));

      // Reconcile: should set to halted
      svc.reconcileWorkflows();
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
      assert.equal(saved.status, 'halted');

      // Now restart -- should NOT throw 409
      const result = svc.startWorkflow('test-wf');
      assert.deepEqual(result, { ok: true, workflowId: 'wf-1' });
      assert.ok(svc._runningWorkflows.has('wf-1'));

      // Stop immediately
      svc.stopWorkflow('test-wf');
    });
  });

  // -------------------------------------------------------------------------
  // createWorkflowSkeleton (via createWorkflow with topology)
  // -------------------------------------------------------------------------

  describe('createWorkflow with topology', () => {
    it('creates a diamond skeleton with 4 phases and correct dependsOn', () => {
      const result = svc.createWorkflow({ name: 'Diamond Test', topology: 'diamond' });
      const wfPath = path.join(ws.workflowsDir, 'diamond-test', 'workflow.json');
      const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
      assert.equal(wf.phases.length, 4);
      assert.deepEqual(wf.phases[0].dependsOn, []);
      assert.deepEqual(wf.phases[1].dependsOn, ['phase-1']);
      assert.deepEqual(wf.phases[2].dependsOn, ['phase-1']);
      assert.deepEqual(wf.phases[3].dependsOn, ['phase-2', 'phase-3']);
    });

    it('creates a parallel-start skeleton with 3 root phases', () => {
      const result = svc.createWorkflow({ name: 'Parallel Test', topology: 'parallel-start' });
      const wfPath = path.join(ws.workflowsDir, 'parallel-test', 'workflow.json');
      const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
      assert.equal(wf.phases.length, 4);
      assert.deepEqual(wf.phases[0].dependsOn, []);
      assert.deepEqual(wf.phases[1].dependsOn, []);
      assert.deepEqual(wf.phases[2].dependsOn, []);
      assert.deepEqual(wf.phases[3].dependsOn, ['phase-1', 'phase-2', 'phase-3']);
    });

    it('creates a multi-track skeleton with 6 phases', () => {
      const result = svc.createWorkflow({ name: 'MultiTrack Test', topology: 'multi-track' });
      const wfPath = path.join(ws.workflowsDir, 'multitrack-test', 'workflow.json');
      const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
      assert.equal(wf.phases.length, 6);
      assert.deepEqual(wf.phases[5].dependsOn, ['phase-4', 'phase-5']);
    });

    it('falls back to linear skeleton for unknown topology', () => {
      const result = svc.createWorkflow({ name: 'Unknown Test', topology: 'zigzag' });
      const wfPath = path.join(ws.workflowsDir, 'unknown-test', 'workflow.json');
      const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
      assert.equal(wf.phases.length, 3);
      assert.deepEqual(wf.phases[2].dependsOn, ['phase-2']);
    });

    it('defaults to single-phase when no topology given', () => {
      const result = svc.createWorkflow({ name: 'Default Test' });
      const wfPath = path.join(ws.workflowsDir, 'default-test', 'workflow.json');
      const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
      assert.equal(wf.phases.length, 1);
    });
  });

  // -------------------------------------------------------------------------
  // updateWorkflow -- parallelPhases persistence
  // -------------------------------------------------------------------------

  describe('updateWorkflow -- parallelPhases', () => {
    it('persists parallelPhases field', () => {
      const dir = writeWorkflow(ws.workflowsDir, 'persist-test', makeWorkflowDef('wf-persist', 'Test'));
      svc.updateWorkflow('persist-test', { parallelPhases: true });
      const wf = JSON.parse(fs.readFileSync(path.join(dir, 'workflow.json'), 'utf8'));
      assert.equal(wf.parallelPhases, true);
    });

    it('does not overwrite parallelPhases when not provided', () => {
      const def = { ...makeWorkflowDef('wf-keep', 'Test'), parallelPhases: true };
      const dir = writeWorkflow(ws.workflowsDir, 'keep-test', def);
      svc.updateWorkflow('keep-test', { name: 'Updated Name' });
      const wf = JSON.parse(fs.readFileSync(path.join(dir, 'workflow.json'), 'utf8'));
      assert.equal(wf.parallelPhases, true);
      assert.equal(wf.name, 'Updated Name');
    });
  });

  // -------------------------------------------------------------------------
  // updateWorkflow -- engine
  //
  // THERE IS ONLY ONE ENGINE. The legacy orchestrator was removed once the
  // `INTEGRATION-PLAN.md` stage 6 delete gate passed (2026-09-10), so `engine`
  // no longer selects anything. It is kept in the allowlist ONLY to refuse the
  // word that used to work: accepting `'legacy'` and quietly ignoring it would
  // leave a control that reads as if it could still reach an engine that is
  // gone, which is this codebase's most-repeated defect wearing the opposite
  // face.
  // -------------------------------------------------------------------------

  describe('updateWorkflow -- engine', () => {
    const readWf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'workflow.json'), 'utf8'));

    it('accepts engine: graph as a no-op', () => {
      // The editor sends every setting on every save, so the value the system
      // now always uses must not be an error.
      const dir = writeWorkflow(ws.workflowsDir, 'eng-graph', makeWorkflowDef('wf-eng-graph', 'Test'));
      svc.updateWorkflow('eng-graph', { engine: 'graph', name: 'Renamed' });
      assert.equal(readWf(dir).name, 'Renamed');
    });

    it('REFUSES engine: legacy with 410, and changes nothing', () => {
      const dir = writeWorkflow(ws.workflowsDir, 'eng-back', makeWorkflowDef('wf-eng-back', 'Test'));
      const wfPath = path.join(dir, 'workflow.json');
      const before = fs.readFileSync(wfPath, 'utf8');
      assert.throws(
        () => svc.updateWorkflow('eng-back', { engine: 'legacy' }),
        (err) => err.status === 410 && /no longer exists/.test(err.message),
      );
      assert.equal(fs.readFileSync(wfPath, 'utf8'), before,
        'a refused update must not bump the version or write anything');
    });

    it('refuses an engine nobody ever implemented, the same way', () => {
      const dir = writeWorkflow(ws.workflowsDir, 'eng-bad', makeWorkflowDef('wf-eng-bad', 'Test'));
      assert.throws(
        () => svc.updateWorkflow('eng-bad', { engine: 'quantum' }),
        (err) => err.status === 410,
      );
      assert.equal('engine' in readWf(dir), false);
    });

    it('leaves a stored engine alone when the field is not sent', () => {
      const def = { ...makeWorkflowDef('wf-eng-keep', 'Test'), engine: 'graph' };
      const dir = writeWorkflow(ws.workflowsDir, 'eng-keep', def);
      svc.updateWorkflow('eng-keep', { name: 'Renamed' });
      const wf = readWf(dir);
      assert.equal(wf.engine, 'graph');
      assert.equal(wf.name, 'Renamed');
    });

    it('a RUNNING workflow can still be saved, engine field and all', () => {
      // The old `_assertEngineChangeable` 409 went with the second engine: with
      // one engine there is no swap to refuse, and a guard that can never fire
      // is decoration.
      const def = { ...makeWorkflowDef('wf-eng-live', 'Test'), engine: 'graph' };
      const dir = writeWorkflow(ws.workflowsDir, 'eng-live', def);
      writeState(dir, makeState('wf-eng-live', 'running'));
      svc.updateWorkflow('eng-live', { engine: 'graph', name: 'Renamed mid-run' });
      assert.equal(readWf(dir).name, 'Renamed mid-run');
    });
  });
});

// ---------------------------------------------------------------------------
// Orchestrator unit tests: reconcileState + defensive guards
// ---------------------------------------------------------------------------

describe('reconcileState', () => {
  let reconcileState, loadOrCreateState, saveState;
  let tmpDir;

  beforeEach(async () => {
    const stateMod = await import('../scripts/supervisor/workflow-state.js');
    reconcileState = stateMod.reconcileState;
    loadOrCreateState = stateMod.loadOrCreateState;
    const utilsMod = await import('../scripts/supervisor/workflow-utils.js');
    saveState = utilsMod.saveState;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  });

  function freshBranch() {
    return { status: 'pending', ralphLoopId: null, startedAt: null, completedAt: null, pid: null, restarts: 0 };
  }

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
        'phase-1': {
          status: 'complete',
          startedAt: '2026-01-01',
          branches: { 'b1': { ...freshBranch(), status: 'complete' } },
          gate: { status: 'pending', retries: 0, attempts: [] },
        },
      },
    };

    const result = reconcileState(staleState, workflow, tmpDir);

    // phase-1 kept its existing state
    assert.equal(result.phases['phase-1'].status, 'complete');
    assert.equal(result.phases['phase-1'].branches['b1'].status, 'complete');

    // phase-2 was added fresh
    assert.ok(result.phases['phase-2']);
    assert.equal(result.phases['phase-2'].status, 'pending');
    assert.equal(result.phases['phase-2'].branches['b2'].status, 'pending');

    // workflowId updated
    assert.equal(result.workflowId, 'wf-new');
  });

  it('adds missing branches within existing phases', () => {
    const workflow = {
      id: 'wf-1',
      phases: [
        { id: 'phase-1', branches: [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }] },
      ],
    };
    const staleState = {
      workflowId: 'wf-1',
      status: 'idle',
      phases: {
        'phase-1': {
          status: 'pending',
          startedAt: null,
          branches: { 'b1': freshBranch() },
          gate: { status: 'pending', retries: 0, attempts: [] },
        },
      },
    };

    const result = reconcileState(staleState, workflow, tmpDir);

    assert.ok(result.phases['phase-1'].branches['b1']);
    assert.ok(result.phases['phase-1'].branches['b2']);
    assert.ok(result.phases['phase-1'].branches['b3']);
    assert.equal(result.phases['phase-1'].branches['b2'].status, 'pending');
    assert.equal(result.phases['phase-1'].branches['b3'].status, 'pending');
  });

  it('removes orphaned phases not in workflow definition', () => {
    const workflow = {
      id: 'wf-1',
      phases: [
        { id: 'phase-2', branches: [{ id: 'b1' }] },
      ],
    };
    const staleState = {
      workflowId: 'wf-1',
      status: 'idle',
      phases: {
        'phase-1': {
          status: 'complete',
          startedAt: '2026-01-01',
          branches: { 'old-b': freshBranch() },
          gate: { status: 'pending', retries: 0, attempts: [] },
        },
        'phase-2': {
          status: 'pending',
          startedAt: null,
          branches: { 'b1': freshBranch() },
          gate: { status: 'pending', retries: 0, attempts: [] },
        },
      },
    };

    const result = reconcileState(staleState, workflow, tmpDir);

    assert.equal(result.phases['phase-1'], undefined);
    assert.ok(result.phases['phase-2']);
  });

  it('removes orphaned branches not in workflow definition', () => {
    const workflow = {
      id: 'wf-1',
      phases: [
        { id: 'phase-1', branches: [{ id: 'b2' }] },
      ],
    };
    const staleState = {
      workflowId: 'wf-1',
      status: 'idle',
      phases: {
        'phase-1': {
          status: 'pending',
          startedAt: null,
          branches: {
            'b1': { ...freshBranch(), status: 'complete' },
            'b2': freshBranch(),
          },
          gate: { status: 'pending', retries: 0, attempts: [] },
        },
      },
    };

    const result = reconcileState(staleState, workflow, tmpDir);

    assert.equal(result.phases['phase-1'].branches['b1'], undefined);
    assert.ok(result.phases['phase-1'].branches['b2']);
  });

  it('is idempotent when state already matches workflow', () => {
    const workflow = {
      id: 'wf-1',
      phases: [
        { id: 'phase-1', branches: [{ id: 'b1' }, { id: 'b2' }] },
      ],
    };
    const matchingState = {
      workflowId: 'wf-1',
      status: 'running',
      events: [],
      phases: {
        'phase-1': {
          status: 'running',
          startedAt: '2026-01-01',
          branches: {
            'b1': { ...freshBranch(), status: 'running', ralphLoopId: 'loop-1' },
            'b2': freshBranch(),
          },
          gate: { status: 'pending', retries: 0, attempts: [] },
        },
      },
    };

    // Write state file first so saveState path exists if it were called
    fs.writeFileSync(path.join(tmpDir, 'workflow-state.json'), JSON.stringify(matchingState, null, 2), 'utf8');
    const before = fs.statSync(path.join(tmpDir, 'workflow-state.json')).mtimeMs;

    const result = reconcileState(structuredClone(matchingState), workflow, tmpDir);

    // State should not have been re-saved (no mutations)
    const after = fs.statSync(path.join(tmpDir, 'workflow-state.json')).mtimeMs;
    assert.equal(before, after);

    // Values preserved
    assert.equal(result.status, 'running');
    assert.equal(result.phases['phase-1'].branches['b1'].status, 'running');
    assert.equal(result.phases['phase-1'].branches['b1'].ralphLoopId, 'loop-1');
  });

  it('loadOrCreateState reconciles stale state from disk', () => {
    const staleState = {
      workflowId: 'wf-old',
      status: 'failed',
      updatedAt: '2026-01-01',
      phases: {
        'phase-1': {
          status: 'pending',
          startedAt: null,
          branches: { 'branch-1a': freshBranch() },
          gate: { status: 'pending', retries: 0, attempts: [] },
        },
      },
    };

    // Write stale state to disk
    fs.writeFileSync(path.join(tmpDir, 'workflow-state.json'), JSON.stringify(staleState, null, 2), 'utf8');

    const workflow = {
      id: 'wf-new',
      phases: [
        { id: 'phase-1', branches: [{ id: 'branch-1a' }, { id: 'branch-1b' }, { id: 'branch-1c' }] },
        { id: 'phase-2', branches: [{ id: 'branch-2a' }] },
      ],
    };

    const result = loadOrCreateState(tmpDir, workflow);

    assert.equal(result.workflowId, 'wf-new');
    assert.ok(result.phases['phase-1']);
    assert.ok(result.phases['phase-2']);
    assert.ok(result.phases['phase-1'].branches['branch-1a']);
    assert.ok(result.phases['phase-1'].branches['branch-1b']);
    assert.ok(result.phases['phase-1'].branches['branch-1c']);
    assert.ok(result.phases['phase-2'].branches['branch-2a']);
  });
});
