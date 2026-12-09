import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import ralphLoopsRouter from '../scripts/dashboard/server/routes/orchestration/ralph-loops.js';
import ralphCapability, { mapRalphStatus } from '../scripts/dashboard/server/lib/capabilities/ralph.js';
import { makeApi } from './fixtures/capabilities/make-api.js';

// Real router mounted on a throwaway data root (never the live D:\ExSecAI-Data
// root). NOTHING in this file calls POST /:id/start against the real router --
// that spawns a real `tsx ralph.ts` child process (RalphLoopService#startLoop)
// which runs a real agent loop and burns real model tokens. Real-router
// coverage is limited to list, status (read) and stop on an IDLE loop (a safe
// no-op: killProcess finds nothing, `ok:true, killed:false`). The 'spend'
// action (start) is proved against a RECORDING fake api that never touches the
// router, per the task's explicit ban on starting a real loop in a test.
//
// Loops are always planted AFTER the router is constructed:
// `ralphLoopsRouter` calls `reconcileRunningLoops()` once at construction,
// which flips any 'running' loop with no live PID back to 'idle' -- exactly
// the fixture shape a 'running' scenario needs, so planting first would
// silently erase the scenario before a test ever reads it.

const fixturesDir = path.join(process.cwd(), 'test', 'fixtures', 'capabilities', 'ralph');

function mkDataRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-ralph-'));
  fs.mkdirSync(path.join(dir, 'CONFIG', 'ralph-loops'), { recursive: true });
  return dir;
}

/** Plant a self-contained ralph loop (pointer + full config + PRD/progress/log) directly on disk. */
function plantLoop(dataRoot, id, { status = 'idle', maxIterations = 10, lastRunAt = null, withLog = true } = {}) {
  const directory = path.join(dataRoot, 'RALPH', id);
  fs.mkdirSync(directory, { recursive: true });
  fs.copyFileSync(path.join(fixturesDir, 'prd.md'), path.join(directory, 'prd.md'));
  fs.copyFileSync(path.join(fixturesDir, 'progress.md'), path.join(directory, 'progress.md'));
  if (withLog) fs.copyFileSync(path.join(fixturesDir, 'ralph-loop.log'), path.join(directory, 'ralph-loop.log'));

  const config = {
    id,
    name: `Fixture Loop ${id}`,
    directory,
    agent: 'pi',
    mode: 'prd',
    maxIterations,
    timeout: 3600000,
    delay: 2000,
    status,
    createdAt: '2026-09-20T08:00:00.000Z',
    lastRunAt,
    pid: null,
    prdFile: 'prd.md',
    progressFile: 'progress.md',
  };
  fs.writeFileSync(path.join(directory, 'ralph-loop.json'), JSON.stringify(config, null, 2), 'utf8');
  const loopsDir = path.join(dataRoot, 'CONFIG', 'ralph-loops');
  fs.mkdirSync(loopsDir, { recursive: true });
  fs.writeFileSync(path.join(loopsDir, `${id}.json`), JSON.stringify({ id, directory }, null, 2), 'utf8');
  return directory;
}

const servers = [];
function startServer(dataRoot) {
  const app = express();
  app.use(express.json());
  app.use('/api/ralph-loops', ralphLoopsRouter(path.join(dataRoot, 'CONFIG'), dataRoot, {}));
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
// mapRalphStatus -- pure mapping, mutation-checkable in isolation
// ---------------------------------------------------------------------------

test('mapRalphStatus -- running/complete/failed map directly', () => {
  assert.equal(mapRalphStatus({ status: 'running' }), 'working');
  assert.equal(mapRalphStatus({ status: 'complete' }), 'completed');
  assert.equal(mapRalphStatus({ status: 'failed' }), 'failed');
  assert.equal(mapRalphStatus({ status: 'something-unrecognized' }), 'submitted');
});

test('mapRalphStatus -- idle splits on lastRunAt: never run -> submitted, ran before -> canceled', () => {
  assert.equal(mapRalphStatus({ status: 'idle', lastRunAt: null }), 'submitted');
  assert.equal(mapRalphStatus({ status: 'idle', lastRunAt: '2026-09-20T08:00:00.000Z' }), 'canceled');
});

// ---------------------------------------------------------------------------
// Read actions against the REAL router
// ---------------------------------------------------------------------------

test('ralph.list -- no loops yet', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const result = await ralphCapability.actions.list.run({}, ctxFor(dataRoot, api));
  assert.equal(result.text, 'No Ralph loops exist yet.');
});

test('ralph.list -- real router, real planted loop', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  plantLoop(dataRoot, 'loop-1', { status: 'idle' });
  const result = await ralphCapability.actions.list.run({}, ctxFor(dataRoot, api));
  assert.match(result.text, /1 loop\(s\)/);
  assert.match(result.text, /loop-1/);
  assert.match(result.text, /status=idle/);
});

test('ralph.status -- real router surfaces mode and story progress', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  plantLoop(dataRoot, 'loop-2', { status: 'idle' });
  const result = await ralphCapability.actions.status.run({ id: 'loop-2' }, ctxFor(dataRoot, api));
  assert.match(result.text, /loop-2/);
  assert.match(result.text, /status=idle/);
  assert.match(result.text, /mode=prd/);
  assert.match(result.text, /stories=1\/2/);
});

test('ralph.status -- unknown id propagates the route\'s 404 message', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  await assert.rejects(
    () => ralphCapability.actions.status.run({ id: 'nope' }, ctxFor(dataRoot, api)),
    /not found/i,
  );
});

test('ralph.stop -- write action, real router, an idle loop is a safe no-op', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  plantLoop(dataRoot, 'loop-3', { status: 'idle' });
  const result = await ralphCapability.actions.stop.run({ id: 'loop-3' }, ctxFor(dataRoot, api));
  assert.match(result.text, /was not running/);
});

// ---------------------------------------------------------------------------
// Spend action -- RECORDING fake api only, never a real loop start
// ---------------------------------------------------------------------------

test('ralph.start -- spend action calls exactly the start route and returns a job', async () => {
  const { api, calls } = fakeApi({
    'POST /api/ralph-loops/loop-4/start': () => ({ ok: true, pid: 12345 }),
  });
  const result = await ralphCapability.actions.start.run({ id: 'loop-4' }, ctxFor('/x', api));
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /api/ralph-loops/loop-4/start']);
  assert.match(result.text, /loop-4 started/);
  assert.deepEqual(result.job, { id: 'loop-4' });
});

test('ralph.start -- describe() warns about an unbounded iterating agent', () => {
  const text = ralphCapability.actions.start.describe({ id: 'loop-4' });
  assert.match(text, /loop-4/);
  assert.match(text, /unbounded iterating agent/);
});

// ---------------------------------------------------------------------------
// job.snapshot / job.watch -- read straight off disk via RalphLoopService
// ---------------------------------------------------------------------------

test('job.snapshot -- idle & never run maps to submitted, start control, story progress', async () => {
  const dataRoot = mkDataRoot();
  plantLoop(dataRoot, 'loop-a', { status: 'idle', lastRunAt: null, withLog: false });
  const snap = await ralphCapability.job.snapshot('loop-a', { dataRoot });
  assert.equal(snap.capability, 'ralph');
  assert.equal(snap.status, 'submitted');
  assert.equal(snap.title, 'loop-a');
  assert.deepEqual(snap.progress, { done: 1, total: 2, label: '1 of 2 stories' });
  assert.deepEqual(snap.controls, [{ action: 'start', label: 'Start', risk: 'spend' }]);
  assert.equal(snap.page, '/ralph-loops/loop-a');
});

test('job.snapshot -- running maps to working, carries the log feed and iteration progress, stop control', async () => {
  const dataRoot = mkDataRoot();
  plantLoop(dataRoot, 'loop-b', { status: 'running', lastRunAt: '2026-09-20T08:00:00.000Z' });
  const snap = await ralphCapability.job.snapshot('loop-b', { dataRoot });
  assert.equal(snap.status, 'working');
  assert.deepEqual(snap.progress, { done: 3, total: 10, label: 'iteration 3 of 10' });
  assert.ok(snap.feed.some((f) => f.text.includes('starting Task B')));
  assert.deepEqual(snap.controls, [{ action: 'stop', label: 'Stop', risk: 'write' }]);
});

test('job.snapshot -- idle after a run maps to canceled', async () => {
  const dataRoot = mkDataRoot();
  plantLoop(dataRoot, 'loop-c', { status: 'idle', lastRunAt: '2026-09-20T08:00:00.000Z', withLog: false });
  const snap = await ralphCapability.job.snapshot('loop-c', { dataRoot });
  assert.equal(snap.status, 'canceled');
  assert.match(snap.result.text, /stories done/);
});

test('job.snapshot -- complete maps to completed', async () => {
  const dataRoot = mkDataRoot();
  plantLoop(dataRoot, 'loop-d', { status: 'complete' });
  const snap = await ralphCapability.job.snapshot('loop-d', { dataRoot });
  assert.equal(snap.status, 'completed');
  assert.match(snap.result.text, /1\/2 stories done/);
});

test('job.snapshot -- failed maps to failed', async () => {
  const dataRoot = mkDataRoot();
  plantLoop(dataRoot, 'loop-e', { status: 'failed' });
  const snap = await ralphCapability.job.snapshot('loop-e', { dataRoot });
  assert.equal(snap.status, 'failed');
});

test('job.snapshot -- unknown id throws', async () => {
  const dataRoot = mkDataRoot();
  await assert.rejects(
    () => ralphCapability.job.snapshot('does-not-exist', { dataRoot }),
    /not found/i,
  );
});

test('job.snapshot -- feed lines are truncated at 2000 chars', async () => {
  const dataRoot = mkDataRoot();
  const directory = plantLoop(dataRoot, 'loop-f', { status: 'running' });
  fs.appendFileSync(path.join(directory, 'ralph-loop.log'), 'z'.repeat(2500) + '\n');
  const snap = await ralphCapability.job.snapshot('loop-f', { dataRoot });
  const last = snap.feed[snap.feed.length - 1];
  assert.equal(last.text.length, 2003); // 2000 chars + '...'
});

test('job.watch -- returns the loop\'s state files, [] for an unknown id', () => {
  const dataRoot = mkDataRoot();
  const directory = plantLoop(dataRoot, 'loop-g', { status: 'idle' });
  const paths = ralphCapability.job.watch('loop-g', { dataRoot });
  assert.deepEqual(paths, [
    path.join(directory, 'ralph-loop.log'),
    path.join(directory, 'progress.md'),
    path.join(directory, 'evolve-state.json'),
    path.join(directory, 'goal-state.json'),
  ]);
  assert.deepEqual(ralphCapability.job.watch('nope', { dataRoot }), []);
});
