/**
 * The automation-run stream topic, the graph topic's ignore rule, and Stop for a
 * running preview (slice A of docs/plans/2026-09-29-automation-canvas-n8n-pass.md).
 *
 * Temp roots only. Nothing here touches a live data root. Two tests spawn a real
 * preview child (`scripts/preview-automation.js`).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';

import automationsRouter from '../scripts/dashboard/server/routes/orchestration/automations.js';
import { AutomationService } from '../scripts/dashboard/server/lib/automation-service.js';
import { StreamHub } from '../scripts/dashboard/server/lib/stream-hub.js';
import { createSnapshotSource } from '../scripts/dashboard/server/lib/snapshot-sse.js';
import {
  chooseRun,
  computeRunSnapshot,
  STALE_RUNNING_MS,
} from '../scripts/dashboard/server/lib/automation-run-stream.js';
import { resolveAutomationPreviewsDir, resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const servers = [];
after(() => { for (const s of servers) s.close(); });

const GRAPH = {
  id: 'smoke', label: 'Smoke', uses: [],
  nodes: [{ id: 'start', kind: 'trigger' }, { id: 'make', kind: 'step' }, { id: 'finish', kind: 'step' }],
  edges: [{ from: 'start', to: 'make' }, { from: 'make', to: 'finish' }],
};
const FAST = "export default () => ({ make: async () => [1, 2, 3], finish: async () => 'F' });\n";

function seed(t, bodies = FAST) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-stream-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = resolveAutomationSplitDir(root, 'smoke');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(GRAPH), 'utf8');
  fs.writeFileSync(path.join(dir, 'bodies.ts'), bodies, 'utf8');
  const hub = new StreamHub();
  const router = automationsRouter(root, CODE_ROOT, { hub });
  return { root, dir, hub, router };
}

/** Subscribe to a hub topic the way the hub does, collecting each snapshot with its arrival time. */
async function follow(t, hub, topic, { settleMs = 1200 } = {}) {
  const options = hub.optionsFor(topic);
  const frames = [];
  let computes = 0;
  const source = createSnapshotSource(
    { ...options, compute: async () => { computes += 1; return options.compute(); } },
    { onSnapshot: (payload) => frames.push({ at: Date.now(), payload }), onError: (message) => frames.push({ at: Date.now(), error: message }) },
  );
  source.start();
  t.after(() => source.close());
  await sleep(settleMs); // chokidar import + initial scan
  return { frames, computes: () => computes };
}

async function until(fn, ms = 20_000, what = 'condition') {
  const stop = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > stop) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

// ---------------------------------------------------------------------------
// the suspected bug: does the graph topic re-fire on run writes?
// ---------------------------------------------------------------------------

test('MEASURED: automation-graph does not recompute when a run is recorded under runs/', async (t) => {
  // Before the `ignored` rule this counted 2 recomputes for one run folder, so every
  // node settle of a live run would have re-run svc.graph() and repainted the canvas.
  const { dir, hub } = seed(t);
  const w = await follow(t, hub, 'automation-graph:smoke');
  const base = w.computes();

  const runDir = path.join(dir, 'runs', '2026-09-29_1200_smoke-1');
  fs.mkdirSync(runDir, { recursive: true });
  for (let i = 0; i < 3; i += 1) {
    fs.writeFileSync(path.join(runDir, 'run-record.json'), JSON.stringify({ i }));
    fs.writeFileSync(path.join(runDir, 'node-outputs.json'), JSON.stringify({ i }));
    await sleep(120);
  }
  await sleep(1200);
  assert.equal(w.computes() - base, 0);
});

test('automation-graph does not recompute for a preview either, and still does for a real edit', async (t) => {
  const { root, dir, hub } = seed(t);
  const w = await follow(t, hub, 'automation-graph:smoke');
  const base = w.computes();

  const prev = path.join(resolveAutomationPreviewsDir(root, 'smoke'), 'preview-1');
  fs.mkdirSync(prev, { recursive: true });
  fs.writeFileSync(path.join(prev, 'run-record.json'), '{}');
  await sleep(1200);
  assert.equal(w.computes() - base, 0, 'a preview lives outside the watched folder');

  fs.writeFileSync(path.join(dir, 'graph.json'), `${JSON.stringify(GRAPH)}\n`);
  await sleep(1500);
  assert.ok(w.computes() - base >= 1, 'control: an edit to graph.json still recomputes');
});

// ---------------------------------------------------------------------------
// choosing the run to follow
// ---------------------------------------------------------------------------

const rec = (runId, status, startedAt, updatedAt = startedAt) => ({ record: { runId, status, startedAt, updatedAt, nodes: {} } });

test('chooseRun: a fresh running run beats a newer finished one; otherwise the latest start wins', () => {
  const now = Date.parse('2026-09-29T12:00:00.000Z');
  const runningOld = rec('a', 'running', '2026-09-29T11:50:00.000Z', '2026-09-29T11:59:00.000Z');
  const doneNew = rec('b', 'complete', '2026-09-29T11:58:00.000Z');
  assert.equal(chooseRun([doneNew, runningOld], now).record.runId, 'a');
  assert.equal(chooseRun([doneNew, rec('c', 'failed', '2026-09-29T11:00:00.000Z')], now).record.runId, 'b');
  assert.equal(chooseRun([], now), null);
});

test('chooseRun: a `running` record nobody has written to for a long time (a crashed process) does not win', () => {
  const now = Date.parse('2026-09-29T12:00:00.000Z');
  const dead = rec('dead', 'running', '2026-09-29T09:00:00.000Z', new Date(now - STALE_RUNNING_MS - 60_000).toISOString());
  const done = rec('done', 'complete', '2026-09-29T11:00:00.000Z');
  assert.equal(chooseRun([dead, done], now).record.runId, 'done');
});

// ---------------------------------------------------------------------------
// the snapshot
// ---------------------------------------------------------------------------

function writeRun(root, runId, record, outputs) {
  const dir = path.join(resolveAutomationPreviewsDir(root, 'smoke'), runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run-record.json'), JSON.stringify(record));
  if (outputs) fs.writeFileSync(path.join(dir, 'node-outputs.json'), JSON.stringify(outputs));
  return dir;
}

test('computeRunSnapshot: statuses, item counts, errors and edges - and no output values', (t) => {
  const { root } = seed(t);
  writeRun(root, 'preview-5', {
    runId: 'preview-5', status: 'failed', startedAt: '2026-09-29T10:00:00.000Z', updatedAt: '2026-09-29T10:00:05.000Z',
    nodes: {
      start: { status: 'ok', startedAt: 's', completedAt: 'c', attempts: 1 },
      make: { status: 'ok', startedAt: 's', completedAt: 'c', attempts: 1 },
      finish: { status: 'failed', startedAt: 's', completedAt: 'c', attempts: 1 },
    },
  }, {
    runId: 'preview-5',
    nodes: {
      start: { outcome: 'ok', at: 'x', output: { secret: 'SECRET-BODY' }, items: 1 },
      make: { outcome: 'ok', at: 'x', output: [1, 2, 3], items: 3 },
      finish: { outcome: 'failed', at: 'x', output: { $type: 'Error', name: 'Error', message: 'mailbox down' } },
    },
    edges: { 'start>make#main:0:0': 'fired', 'make>finish#main:0:0': 'fired' },
  });
  const snap = computeRunSnapshot(root, 'smoke');
  assert.equal(snap.runId, 'preview-5');
  assert.equal(snap.source, 'preview');
  assert.equal(snap.status, 'failed');
  assert.equal(snap.nodes.make.items, 3);
  assert.equal(snap.nodes.make.status, 'ok');
  assert.equal(snap.nodes.finish.error, 'mailbox down');
  assert.equal(snap.nodes.finish.items, null, 'absent is null, never 0');
  assert.deepEqual(snap.edges, { 'start>make#main:0:0': 'fired', 'make>finish#main:0:0': 'fired' });
  assert.ok(!JSON.stringify(snap).includes('SECRET-BODY'), 'output values never ride the topic');
});

test('computeRunSnapshot: a run recorded before item counts and edges still reads (items null, edges empty)', (t) => {
  const { root } = seed(t);
  writeRun(root, 'preview-1', {
    runId: 'preview-1', status: 'complete', startedAt: '2026-09-29T10:00:00.000Z', updatedAt: '2026-09-29T10:00:01.000Z',
    nodes: { start: { status: 'ok', startedAt: 's', completedAt: 'c', attempts: 1 } },
  }, { runId: 'preview-1', nodes: { start: { outcome: 'ok', at: 'x', output: 1 } } });
  const snap = computeRunSnapshot(root, 'smoke');
  assert.equal(snap.nodes.start.items, null);
  assert.deepEqual(snap.edges, {});
});

test('computeRunSnapshot: a name with no runs is an idle answer, a malformed name throws', (t) => {
  const { root } = seed(t);
  assert.deepEqual(computeRunSnapshot(root, 'smoke'), {
    name: 'smoke', runId: null, source: null, status: null, startedAt: null, updatedAt: null, nodes: {}, edges: {},
  });
  assert.equal(computeRunSnapshot(root, 'nothing-here').runId, null);
  assert.throws(() => computeRunSnapshot(root, '../escape'), /not a usable automation name/);
});

test('computeRunSnapshot: a preview the dashboard stopped is halted, and its running node is not left spinning', (t) => {
  const { root } = seed(t);
  writeRun(root, 'preview-9', {
    runId: 'preview-9', status: 'running', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    nodes: { start: { status: 'ok' }, make: { status: 'running' }, finish: { status: 'pending' } },
  });
  const live = computeRunSnapshot(root, 'smoke', { previewJob: () => ({ runId: 'preview-9', state: 'running' }) });
  assert.equal(live.status, 'running');
  assert.equal(live.nodes.make.status, 'running');

  const stopped = computeRunSnapshot(root, 'smoke', { previewJob: () => ({ runId: 'preview-9', state: 'stopped' }) });
  assert.equal(stopped.status, 'halted');
  assert.equal(stopped.nodes.make.status, 'failed');
  assert.equal(stopped.nodes.make.error, 'preview stopped');
  assert.equal(stopped.nodes.finish.status, 'pending');

  const other = computeRunSnapshot(root, 'smoke', { previewJob: () => ({ runId: 'preview-OTHER', state: 'stopped' }) });
  assert.equal(other.status, 'running', 'a job for a different run says nothing about this one');
});

// ---------------------------------------------------------------------------
// the topic, end to end on the real hub and a real preview
// ---------------------------------------------------------------------------

test('every rewrite of a record is a frame - not just the first (atomic rename over an existing file)', async (t) => {
  // Watched dirs that do not exist yet were silently never watched: this saw ONE frame
  // for four writes until the descriptor created them.
  const { root, hub } = seed(t);
  const w = await follow(t, hub, 'automation-run:smoke');
  const dir = path.join(resolveAutomationPreviewsDir(root, 'smoke'), 'preview-1');
  fs.mkdirSync(dir, { recursive: true });
  const seen = [];
  for (let i = 0; i < 4; i += 1) {
    const before = w.frames.length;
    const rec = {
      runId: 'preview-1', status: 'running', startedAt: '2026-09-29T10:00:00.000Z', updatedAt: `2026-09-29T10:00:0${i}.000Z`,
      nodes: { start: { status: i % 2 ? 'ok' : 'running' } },
    };
    fs.writeFileSync(path.join(dir, 'run-record.json.tmp'), JSON.stringify(rec));
    fs.renameSync(path.join(dir, 'run-record.json.tmp'), path.join(dir, 'run-record.json'));
    const t0 = Date.now();
    await until(() => w.frames.length > before, 3000, `frame for write ${i}`);
    seen.push(Date.now() - t0);
    await sleep(400);
  }
  assert.equal(w.frames.at(-1).payload.updatedAt, '2026-09-29T10:00:03.000Z');
  assert.ok(Math.max(...seen) < 1500, `frame latencies ms: ${seen.join(',')}`);
});

test('the topic is registered on the hub, and a bad name is reported against that topic', (t) => {
  const { hub } = seed(t);
  assert.ok(hub.has('automation-run'));
  assert.throws(() => hub.optionsFor('automation-run:../x'));
});

test('a real preview streams: running frames first, then the finished run with counts and fired edges', async (t) => {
  // `make` blocks until the test drops a gate file, so the "running" window lasts exactly
  // as long as the test needs to observe it. A fixed sleep (it was 2500ms) is a race against
  // the watcher + child start-up and lost it under a loaded full-suite run.
  const gate = path.join(os.tmpdir(), `run-stream-gate-${process.pid}-${Date.now()}`);
  t.after(() => fs.rmSync(gate, { force: true }));
  const slow = `import fs from 'node:fs';
export default () => ({ make: async () => { const stop = Date.now() + 120000; while (!fs.existsSync(${JSON.stringify(gate)}) && Date.now() < stop) await new Promise((r) => setTimeout(r, 50)); return [1, 2, 3]; }, finish: async () => 'F' });
`;
  const { root, hub } = seed(t, slow);
  const svc = new AutomationService(root, CODE_ROOT);
  const w = await follow(t, hub, 'automation-run:smoke'); // BEFORE the first preview exists: no previews dir yet
  assert.equal(w.frames.at(-1).payload.runId, null);

  const { runId } = await svc.startPreview('smoke', {});
  const last = () => w.frames.at(-1)?.payload;
  const midRun = await until(
    () => w.frames.map((f) => f.payload).find((p) => p.runId === runId && p.nodes.make?.status === 'running'),
    30_000, 'a frame with `make` running',
  );
  assert.equal(midRun.status, 'running');
  assert.equal(midRun.source, 'preview');
  assert.equal(midRun.nodes.start.status, 'ok');
  fs.writeFileSync(gate, 'go'); // release `make`

  await until(() => last()?.runId === runId && last().status === 'complete', 30_000, 'the finished frame');
  const done = last();
  assert.equal(done.nodes.make.items, 3);
  assert.equal(done.nodes.finish.items, 1);
  assert.deepEqual(done.edges, { 'start>make#main:0:0': 'fired', 'make>finish#main:0:0': 'fired' });
});

test('DELETE /:name/preview-job kills the child by PID, marks the job stopped, and the topic goes halted', async (t) => {
  const hang = "export default () => ({ make: async () => { await new Promise((r) => setTimeout(r, 120000)); return 1; }, finish: async () => 'F' });\n";
  const { hub, router } = seed(t, hang);
  const app = express();
  app.use(express.json());
  app.use('/api/automations', router);
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/automations/smoke`;

  // Nothing running: 404, not a silent 200.
  assert.equal((await fetch(`${base}/preview-job`, { method: 'DELETE' })).status, 404);

  const w = await follow(t, hub, 'automation-run:smoke');
  const started = await fetch(`${base}/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(started.status, 202);
  const { runId } = await started.json();
  await until(() => w.frames.some((f) => f.payload?.runId === runId && f.payload.nodes.make?.status === 'running'), 30_000, 'make running')
    .catch(async (err) => { throw new Error(`${err.message}; frames=${JSON.stringify(w.frames.slice(-3))} job=${JSON.stringify(await (await fetch(`${base}/preview-job`)).json())}`); });

  const res = await fetch(`${base}/preview-job`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { runId, state: 'stopped' });

  // The kill's exit code must not rewrite the operator's word.
  await sleep(1500);
  const job = await (await fetch(`${base}/preview-job`)).json();
  assert.equal(job.state, 'stopped');

  const halted = await until(
    () => w.frames.map((f) => f.payload).filter(Boolean).at(-1)?.status === 'halted' && w.frames.at(-1).payload,
    10_000, 'a halted frame',
  );
  assert.equal(halted.nodes.make.status, 'failed');
  assert.equal(halted.nodes.make.error, 'stopped by the owner');

  // A stopped job is not "running": a second preview may start, and can be stopped too.
  const again = await fetch(`${base}/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(again.status, 202);
  assert.equal((await fetch(`${base}/preview-job`, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(`${base}/preview-job`, { method: 'DELETE' })).status, 404);
});
