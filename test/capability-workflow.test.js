import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import workflowsRouter from '../scripts/dashboard/server/routes/orchestration/workflows.js';
import workflowCapability, { mapWorkflowStatus } from '../scripts/dashboard/server/lib/capabilities/workflow.js';
import { makeApi } from './fixtures/capabilities/make-api.js';

// Real router mounted on a throwaway data root (never the live D:\ExSecAI-Data
// root). NOTHING in this file calls POST /:id/start against the real router --
// that fires `runGraphWorkflow`, which spawns real Ralph loop branches and
// burns real model tokens. Real-router coverage is limited to list, status
// (read) and stop on a workflow that is NOT running (a safe no-op: `stopWorkflow`
// returns `{ok:true}` without touching `_runningWorkflows`). The 'spend' action
// (start) is proved against a RECORDING fake api that never touches the router.
//
// Workflows are always planted AFTER the router is constructed for the SAME
// reason as the ralph suite: `new WorkflowService(...)` (built once inside
// `workflowsRouter`) calls `reconcileWorkflows()` at construction, which treats
// any persisted `status: 'running'` as a zombie from a crashed process and
// flips it to 'halted' on the spot. Planting first would silently erase a
// 'running' scenario before a router-based test ever reads it. `job.snapshot`
// itself has no such hazard -- see the comment at the top of capabilities/workflow.js.

const fixturesDir = path.join(process.cwd(), 'test', 'fixtures', 'capabilities', 'workflow');

function mkDataRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-workflow-'));
  fs.mkdirSync(path.join(dir, 'CONFIG', 'ralph-loops'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'WORKFLOWS'), { recursive: true });
  return dir;
}

function branchState(overrides = {}) {
  return { status: 'pending', ralphLoopId: null, startedAt: null, completedAt: null, pid: null, restarts: 0, ...overrides };
}

function phaseState(branchId, overrides = {}, branchOverrides = {}) {
  return {
    status: 'pending',
    startedAt: null,
    branches: { [branchId]: branchState(branchOverrides) },
    gate: { status: 'pending', retries: 0, attempts: [] },
    ...overrides,
  };
}

function defaultState(overrides = {}) {
  return {
    workflowId: 'wf_fixture1',
    status: 'idle',
    startedAt: null,
    updatedAt: '2026-09-20T08:01:10.000Z',
    currentPhase: null,
    cost: { total: 0, byPhase: {}, budget: null },
    phases: {
      'phase-1': phaseState('branch-1a', { status: 'pending' }),
      'phase-2': phaseState('branch-2a', { status: 'pending' }),
    },
    events: [],
    ...overrides,
  };
}

/** Plant a fixture workflow.json + workflow.log, with an explicit workflow-state.json. */
function plantWorkflow(dataRoot, folder, stateOverrides = {}) {
  const dir = path.join(dataRoot, 'WORKFLOWS', folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(fixturesDir, 'workflow.json'), path.join(dir, 'workflow.json'));
  fs.copyFileSync(path.join(fixturesDir, 'workflow.log'), path.join(dir, 'workflow.log'));
  fs.writeFileSync(path.join(dir, 'workflow-state.json'), JSON.stringify(defaultState(stateOverrides), null, 2), 'utf8');
  return dir;
}

const servers = [];
function startServer(dataRoot) {
  const app = express();
  app.use(express.json());
  app.use('/api/workflows', workflowsRouter(path.join(dataRoot, 'CONFIG'), dataRoot));
  const server = app.listen(0);
  servers.push(server);
  const api = makeApi(`http://127.0.0.1:${server.address().port}`);
  return { api };
}

after(() => { for (const s of servers) s.close(); });

function ctxFor(dataRoot, api) {
  return { api, projectRoot: dataRoot, dataRoot };
}

/** Recording fake api for the 'spend' action test: never touches a real router. */
function fakeApi(handlers) {
  const calls = [];
  const api = async (method, p, body) => {
    calls.push({ method, path: p, body });
    const handler = handlers[`${method} ${p}`] || handlers[p];
    if (handler) return typeof handler === 'function' ? handler(body) : handler;
    throw new Error(`unexpected api call: ${method} ${p}`);
  };
  return { api, calls };
}

// ---------------------------------------------------------------------------
// mapWorkflowStatus -- pure mapping, mutation-checkable in isolation
// ---------------------------------------------------------------------------

test('mapWorkflowStatus -- running/complete/failed/idle/pending map directly', () => {
  assert.equal(mapWorkflowStatus({ status: 'running' }), 'working');
  assert.equal(mapWorkflowStatus({ status: 'complete' }), 'completed');
  assert.equal(mapWorkflowStatus({ status: 'failed' }), 'failed');
  assert.equal(mapWorkflowStatus({ status: 'idle' }), 'submitted');
  assert.equal(mapWorkflowStatus({ status: 'pending' }), 'submitted');
  assert.equal(mapWorkflowStatus({ status: 'not-a-real-status' }), 'submitted');
});

test('mapWorkflowStatus -- halted splits on haltReason: user_stopped -> canceled, else input_required', () => {
  assert.equal(mapWorkflowStatus({ status: 'halted', haltReason: 'user_stopped' }), 'canceled');
  assert.equal(mapWorkflowStatus({ status: 'halted', haltReason: 'gate_exhausted' }), 'input_required');
  assert.equal(mapWorkflowStatus({ status: 'halted' }), 'input_required'); // no reason recorded
});

// ---------------------------------------------------------------------------
// Read actions against the REAL router
// ---------------------------------------------------------------------------

test('workflow.list -- no workflows yet', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const result = await workflowCapability.actions.list.run({}, ctxFor(dataRoot, api));
  assert.equal(result.text, 'No workflows exist yet.');
});

test('workflow.list -- real router, real planted workflow', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  plantWorkflow(dataRoot, 'fixture-wf', { status: 'idle' });
  const result = await workflowCapability.actions.list.run({}, ctxFor(dataRoot, api));
  assert.match(result.text, /1 workflow\(s\)/);
  assert.match(result.text, /Fixture Workflow/);
  assert.match(result.text, /status=idle/);
  assert.match(result.text, /phases=2/);
});

test('workflow.status -- real router surfaces name, status and phase', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  plantWorkflow(dataRoot, 'fixture-wf', { status: 'halted', currentPhase: 'phase-2', haltReason: 'gate_exhausted' });
  const result = await workflowCapability.actions.status.run({ id: 'fixture-wf' }, ctxFor(dataRoot, api));
  assert.match(result.text, /Fixture Workflow/);
  assert.match(result.text, /status=halted/);
  assert.match(result.text, /phase=phase-2/);
});

test('workflow.status -- unknown id/folder propagates the route\'s 404 message', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  await assert.rejects(
    () => workflowCapability.actions.status.run({ id: 'nope' }, ctxFor(dataRoot, api)),
    /not found/i,
  );
});

test('workflow.stop -- write action, real router, an already-halted workflow is a safe no-op', async () => {
  // stopWorkflow() only short-circuits to {ok:true} for 'halted'/'failed'; the FSM
  // (workflow-fsm.js#WORKFLOW_TRANSITIONS) refuses idle -> halted directly, so
  // 'idle' is NOT the safe case here the way an idle council's /stop is.
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  plantWorkflow(dataRoot, 'fixture-wf', { status: 'halted', haltReason: 'user_stopped' });
  const result = await workflowCapability.actions.stop.run({ id: 'fixture-wf' }, ctxFor(dataRoot, api));
  assert.match(result.text, /fixture-wf stopped/);
});

// ---------------------------------------------------------------------------
// Spend action -- RECORDING fake api only, never a real workflow start
// ---------------------------------------------------------------------------

test('workflow.start -- spend action calls exactly the start route and returns a job', async () => {
  const { api, calls } = fakeApi({
    'POST /api/workflows/fixture-wf/start': () => ({ ok: true, workflowId: 'wf_fixture1' }),
  });
  const result = await workflowCapability.actions.start.run({ id: 'fixture-wf' }, ctxFor('/x', api));
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /api/workflows/fixture-wf/start']);
  assert.match(result.text, /fixture-wf started/);
  assert.deepEqual(result.job, { id: 'fixture-wf' });
});

test('workflow.start -- describe() warns it spends money across multiple branches', () => {
  const text = workflowCapability.actions.start.describe({ id: 'fixture-wf' });
  assert.match(text, /fixture-wf/);
  assert.match(text, /spends money/);
});

// ---------------------------------------------------------------------------
// job.snapshot / job.watch -- read straight off disk via loadWorkflow/loadOrCreateState
// ---------------------------------------------------------------------------

test('job.snapshot -- idle maps to submitted, start control, no progress (never started)', async () => {
  const dataRoot = mkDataRoot();
  plantWorkflow(dataRoot, 'fixture-wf', { status: 'idle' });
  const snap = await workflowCapability.job.snapshot('fixture-wf', { dataRoot });
  assert.equal(snap.capability, 'workflow');
  assert.equal(snap.status, 'submitted');
  assert.equal(snap.title, 'Fixture Workflow');
  assert.deepEqual(snap.progress, { done: 0, total: 2 });
  assert.deepEqual(snap.controls, [{ action: 'start', label: 'Start', risk: 'spend' }]);
  assert.equal(snap.result, undefined);
  assert.equal(snap.page, '/workflows/fixture-wf');
});

test('job.snapshot -- running maps to working, phase progress and the log feed, stop control', async () => {
  const dataRoot = mkDataRoot();
  plantWorkflow(dataRoot, 'fixture-wf', {
    status: 'running',
    currentPhase: 'phase-2',
    startedAt: '2026-09-20T08:00:00.000Z',
    phases: {
      'phase-1': phaseState('branch-1a', { status: 'complete' }, { status: 'complete' }),
      'phase-2': phaseState('branch-2a', { status: 'running' }, { status: 'running' }),
    },
  });
  const snap = await workflowCapability.job.snapshot('fixture-wf', { dataRoot });
  assert.equal(snap.status, 'working');
  assert.deepEqual(snap.progress, { done: 2, total: 2, label: 'Phase Two' });
  assert.equal(snap.startedAt, '2026-09-20T08:00:00.000Z');
  assert.ok(snap.feed.some((f) => f.text.includes('Phase phase-2 started')));
  assert.deepEqual(snap.controls, [{ action: 'stop', label: 'Stop', risk: 'write' }]);
});

test('job.snapshot -- halted by the user maps to canceled', async () => {
  const dataRoot = mkDataRoot();
  plantWorkflow(dataRoot, 'fixture-wf', { status: 'halted', haltReason: 'user_stopped', currentPhase: 'phase-2', cost: { total: 1.5, byPhase: {}, budget: null } });
  const snap = await workflowCapability.job.snapshot('fixture-wf', { dataRoot });
  assert.equal(snap.status, 'canceled');
  assert.match(snap.result.text, /user_stopped/);
  assert.match(snap.result.text, /\$1\.50/);
});

test('job.snapshot -- halted by a failed gate maps to input_required', async () => {
  const dataRoot = mkDataRoot();
  plantWorkflow(dataRoot, 'fixture-wf', { status: 'halted', haltReason: 'gate_exhausted', currentPhase: 'phase-2' });
  const snap = await workflowCapability.job.snapshot('fixture-wf', { dataRoot });
  assert.equal(snap.status, 'input_required');
  assert.match(snap.result.text, /gate_exhausted/);
});

test('job.snapshot -- complete maps to completed', async () => {
  const dataRoot = mkDataRoot();
  plantWorkflow(dataRoot, 'fixture-wf', {
    status: 'complete',
    stoppedBy: 'all_phases_complete',
    currentPhase: 'phase-2',
    cost: { total: 2.4, byPhase: {}, budget: null },
    phases: {
      'phase-1': phaseState('branch-1a', { status: 'complete' }, { status: 'complete' }),
      'phase-2': phaseState('branch-2a', { status: 'complete' }, { status: 'complete' }),
    },
  });
  const snap = await workflowCapability.job.snapshot('fixture-wf', { dataRoot });
  assert.equal(snap.status, 'completed');
  assert.deepEqual(snap.controls, [{ action: 'start', label: 'Start', risk: 'spend' }]);
  assert.match(snap.result.text, /all_phases_complete/);
  assert.match(snap.result.text, /\$2\.40/);
});

test('job.snapshot -- failed maps to failed', async () => {
  const dataRoot = mkDataRoot();
  plantWorkflow(dataRoot, 'fixture-wf', { status: 'failed', currentPhase: 'phase-1' });
  const snap = await workflowCapability.job.snapshot('fixture-wf', { dataRoot });
  assert.equal(snap.status, 'failed');
});

test('job.snapshot -- unknown id/folder throws', async () => {
  const dataRoot = mkDataRoot();
  await assert.rejects(
    () => workflowCapability.job.snapshot('does-not-exist', { dataRoot }),
    /not found/i,
  );
});

test('job.snapshot -- resolves by the workflow\'s internal id, not just its folder name', async () => {
  const dataRoot = mkDataRoot();
  plantWorkflow(dataRoot, 'oddly-named-folder', { status: 'idle' }); // workflow.json fixture's id is wf_fixture1
  const snap = await workflowCapability.job.snapshot('wf_fixture1', { dataRoot });
  assert.equal(snap.title, 'Fixture Workflow');
});

test('job.snapshot -- feed lines are truncated at 2000 chars', async () => {
  const dataRoot = mkDataRoot();
  const dir = plantWorkflow(dataRoot, 'fixture-wf', { status: 'idle' });
  const long = 'w'.repeat(2500);
  fs.appendFileSync(path.join(dir, 'workflow.log'), long + '\n');
  const snap = await workflowCapability.job.snapshot('fixture-wf', { dataRoot });
  const last = snap.feed[snap.feed.length - 1];
  assert.equal(last.text.length, 2003); // 2000 chars + '...'
});

test('job.snapshot -- a genuinely running workflow is reported working, never silently reconciled to halted', async () => {
  // This is the regression the file header warns about: constructing a fresh
  // WorkflowService for a snapshot would zombie-reconcile any 'running' state.
  const dataRoot = mkDataRoot();
  plantWorkflow(dataRoot, 'fixture-wf', { status: 'running', currentPhase: 'phase-1' });
  const snap = await workflowCapability.job.snapshot('fixture-wf', { dataRoot });
  assert.equal(snap.status, 'working');
  const onDisk = JSON.parse(fs.readFileSync(path.join(dataRoot, 'WORKFLOWS', 'fixture-wf', 'workflow-state.json'), 'utf8'));
  assert.equal(onDisk.status, 'running'); // not rewritten to 'halted' by the read
});

test('job.watch -- returns the workflow\'s state and log files, [] for an unknown id', () => {
  const dataRoot = mkDataRoot();
  const dir = plantWorkflow(dataRoot, 'fixture-wf', { status: 'idle' });
  const paths = workflowCapability.job.watch('fixture-wf', { dataRoot });
  assert.deepEqual(paths, [path.join(dir, 'workflow-state.json'), path.join(dir, 'workflow.log')]);
  assert.deepEqual(workflowCapability.job.watch('nope', { dataRoot }), []);
});
