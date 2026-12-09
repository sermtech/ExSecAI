/**
 * Stopping a preview settles its run record; a dead preview is never reported
 * running; a pinned node's output is marked pinned.
 *
 * WHAT IS AT STAKE: Stop killed the child, and nothing was left to settle
 * `run-record.json`, so the canvas kept a spinner and, after a reload (the
 * in-memory job is gone), re-followed a dead run as `running`. The record on
 * disk must be the truth. Separately, a pinned node left no trace in the run
 * except `attempts: 0`.
 *
 * Temp roots only. Three tests spawn a real preview child.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { AutomationService } from '../scripts/dashboard/server/lib/automation-service.js';
import { computeRunSnapshot } from '../scripts/dashboard/server/lib/automation-run-stream.js';
import { resolveAutomationPreviewsDir, resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GRAPH = {
  id: 'smoke', label: 'Smoke', uses: [],
  nodes: [{ id: 'start', kind: 'trigger' }, { id: 'make', kind: 'step' }, { id: 'finish', kind: 'step' }],
  edges: [{ from: 'start', to: 'make' }, { from: 'make', to: 'finish' }],
};
const HANG = "export default () => ({ make: async () => { await new Promise((r) => setTimeout(r, 120000)); return 1; }, finish: async () => 'F' });\n";
const PINNED = "export default () => ({ make: async () => { throw new Error('MAKE BODY WAS CALLED'); }, finish: async (ctx) => ({ saw: ctx.upstream.make }) });\n";

function seed(t, bodies) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-stop-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = resolveAutomationSplitDir(root, 'smoke');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(GRAPH), 'utf8');
  fs.writeFileSync(path.join(dir, 'bodies.ts'), bodies, 'utf8');
  return { root, svc: new AutomationService(root, CODE_ROOT) };
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

async function until(fn, ms = 30_000, what = 'condition') {
  const stop = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > stop) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

async function settled(svc, ms = 60_000) {
  return until(() => { const j = svc.previewJob('smoke'); return j && j.state !== 'running' && j; }, ms, 'the preview to end');
}

/**
 * `make` is running on disk. A preview that ENDED first fails here at once, with its
 * log: `make` hangs for 120 s, so an ended job can only be a child that died, and
 * waiting out the budget for it hid why (an EPERM rename in the child, 2026-11-25).
 */
async function makeRunning(svc, dir) {
  return until(() => {
    const job = svc.previewJob('smoke');
    if (job.state !== 'running') throw new Error(`the preview ended (${job.state}, exit ${job.exitCode}) before make ran:\n${job.logTail}`);
    try { return readJson(path.join(dir, 'run-record.json')).nodes.make.status === 'running'; } catch { return false; }
  }, 120_000, 'make running on disk');
}

function writeRun(root, runId, record) {
  const dir = path.join(resolveAutomationPreviewsDir(root, 'smoke'), runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run-record.json'), JSON.stringify(record));
  return dir;
}

test('Stop settles the record ON DISK: run halted, the running node failed "stopped by the owner", other nodes and outputs intact', async (t) => {
  const { root, svc } = seed(t, HANG);
  const { runId } = await svc.startPreview('smoke', {});
  const dir = path.join(resolveAutomationPreviewsDir(root, 'smoke'), runId);
  await makeRunning(svc, dir);

  const answer = await svc.stopPreview('smoke');
  assert.deepEqual(answer, { runId, state: 'stopped' });

  // BEFORE the answer, not eventually: read straight away.
  const record = readJson(path.join(dir, 'run-record.json'));
  assert.equal(record.status, 'halted');
  assert.equal(record.nodes.make.status, 'failed');
  assert.ok(record.nodes.make.completedAt, 'a settled node carries completedAt');
  assert.equal(record.nodes.start.status, 'ok', 'a node that finished keeps its state');
  assert.equal(record.nodes.finish.status, 'pending', 'a node that never started is not rewritten');
  assert.ok(record.events.some((e) => e.type === 'preview-stopped'), JSON.stringify(record.events));

  const outputs = readJson(path.join(dir, 'node-outputs.json'));
  assert.equal(outputs.nodes.make.outcome, 'failed');
  assert.equal(outputs.nodes.make.output.message, 'stopped by the owner');
  assert.equal(outputs.nodes.start.outcome, 'ok', 'earlier outputs stay readable');

  // The service's own read path still works on the settled run.
  const run = await svc.run('smoke', runId);
  assert.equal(run.record.status, 'halted');

  // The kill's exit code must not rewrite the state, and the settled record must survive the child's death.
  await settled(svc);
  assert.equal(svc.previewJob('smoke').state, 'stopped');
  assert.equal(readJson(path.join(dir, 'run-record.json')).status, 'halted');

  // A RELOAD: no job in memory at all. The disk alone says halted.
  const reloaded = computeRunSnapshot(root, 'smoke', { previewJob: () => null });
  assert.equal(reloaded.status, 'halted');
  assert.equal(reloaded.nodes.make.status, 'failed');
  assert.equal(reloaded.nodes.make.error, 'stopped by the owner');
  // ...and with the live job present too.
  const withJob = computeRunSnapshot(root, 'smoke', svc);
  assert.equal(withJob.status, 'halted');
  assert.equal(withJob.nodes.make.error, 'stopped by the owner');
});

test('a second Stop is a 404 and does not disturb the settled record', async (t) => {
  const { root, svc } = seed(t, HANG);
  const { runId } = await svc.startPreview('smoke', {});
  const dir = path.join(resolveAutomationPreviewsDir(root, 'smoke'), runId);
  await makeRunning(svc, dir);
  await svc.stopPreview('smoke');
  const before = fs.readFileSync(path.join(dir, 'run-record.json'), 'utf8');
  await assert.rejects(async () => svc.stopPreview('smoke'), (err) => err.status === 404);
  assert.equal(fs.readFileSync(path.join(dir, 'run-record.json'), 'utf8'), before);
});

test('a preview left `running` with no live job from BEFORE this server booted is reported halted, and does not win over a newer run', (t) => {
  const { root } = seed(t, HANG);
  const old = '2026-09-29T10:00:00.000Z';
  writeRun(root, 'preview-1', {
    runId: 'preview-1', status: 'running', startedAt: old, updatedAt: old,
    nodes: { start: { status: 'ok' }, make: { status: 'running' }, finish: { status: 'pending' } },
  });
  const booted = Date.parse(old) + 60_000;

  const snap = computeRunSnapshot(root, 'smoke', { previewJob: () => null, bootedAtMs: booted, nowMs: booted });
  assert.equal(snap.status, 'halted');
  assert.equal(snap.nodes.make.status, 'failed');
  assert.equal(snap.nodes.make.error, 'preview process is gone');
  assert.equal(snap.nodes.start.status, 'ok');

  // It must not out-rank a newer finished run just because it says `running`.
  const newer = '2026-09-29T10:30:00.000Z';
  writeRun(root, 'preview-2', {
    runId: 'preview-2', status: 'complete', startedAt: newer, updatedAt: newer,
    nodes: { start: { status: 'ok' }, make: { status: 'ok' }, finish: { status: 'ok' } },
  });
  const both = computeRunSnapshot(root, 'smoke', { previewJob: () => null, bootedAtMs: booted, nowMs: Date.parse(old) + 120_000 });
  assert.equal(both.runId, 'preview-2');

  // A record written AFTER boot with no job could be a terminal preview that is alive: not accused.
  fs.rmSync(path.join(resolveAutomationPreviewsDir(root, 'smoke'), 'preview-2'), { recursive: true });
  const alive = computeRunSnapshot(root, 'smoke', { previewJob: () => null, bootedAtMs: Date.parse(old) - 1, nowMs: Date.parse(old) + 1000 });
  assert.equal(alive.status, 'running');

  // A live job for THIS run is never accused, whatever the timestamps say.
  const live = computeRunSnapshot(root, 'smoke', {
    previewJob: () => ({ runId: 'preview-1', state: 'running' }), bootedAtMs: booted, nowMs: booted,
  });
  assert.equal(live.status, 'running');
});

test('a pinned node is marked pinned:true in node-outputs.json and on the stream snapshot; unpinned nodes are not', async (t) => {
  const { root, svc } = seed(t, PINNED);
  await svc.setPin('smoke', 'make', { value: { hello: 'pinned' } });
  const { runId } = await svc.startPreview('smoke', {});
  const job = await settled(svc);
  assert.equal(job.state, 'done', job.logTail);

  const run = await svc.run('smoke', runId);
  assert.equal(run.outputs.nodes.make.pinned, true);
  assert.deepEqual(run.outputs.nodes.make.output, { hello: 'pinned' }, 'the stamp keeps the output');
  assert.equal(run.outputs.nodes.finish.pinned, undefined);
  assert.equal(run.outputs.nodes.start.pinned, undefined);
  assert.ok(run.outputs.edges && Object.keys(run.outputs.edges).length > 0, 'edges survive the stamp');

  const snap = computeRunSnapshot(root, 'smoke', svc);
  assert.equal(snap.nodes.make.pinned, true);
  assert.equal(snap.nodes.finish.pinned, false);
  assert.equal(snap.nodes.start.pinned, false);
});

test('pins:false leaves nothing marked pinned (mutation guard for the test above)', async (t) => {
  const { root, svc } = seed(t, "export default () => ({ make: async () => 'real', finish: async () => 'F' });\n");
  await svc.setPin('smoke', 'make', { value: 'pinned' });
  const { runId } = await svc.startPreview('smoke', { pins: false });
  const job = await settled(svc);
  assert.equal(job.state, 'done', job.logTail);
  const run = await svc.run('smoke', runId);
  assert.equal(run.outputs.nodes.make.output, 'real');
  assert.equal(run.outputs.nodes.make.pinned, undefined);
  assert.equal(computeRunSnapshot(root, 'smoke', svc).nodes.make.pinned, false);
});
