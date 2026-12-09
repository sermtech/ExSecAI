/**
 * Pinned node outputs (Slice F2): "in a PREVIEW, do not run this node; use this
 * recorded value". Three claims carry the feature and each has its own test:
 *
 *   1. a pinned node's body is NEVER CALLED in a preview, and its successors
 *      read the pin;
 *   2. a LIVE run ignores pins entirely (a pin that reached a live run would
 *      send real mail on stale data);
 *   3. a pin is not part of the automation: it changes neither `graph.json` nor
 *      the plan hash the owner approved.
 *
 * Temp roots only. Preview tests spawn `scripts/preview-automation.js`.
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
import { resolveAutomationPreviewsDir, resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';
import { runAutomationTask } from '../scripts/supervisor/automation-task.js';
import { approvePlan } from '../scripts/supervisor/automation-plan-hash.js';
import {
  PINS_FILE, applyPins, assertPinsApply, pinsFile, readPins, removePin, setPin,
} from '../scripts/supervisor/automation-pins.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const servers = [];
after(() => { for (const s of servers) s.close(); });

const GRAPH = {
  id: 'smoke', label: 'Smoke', uses: [],
  nodes: [
    { id: 'start', kind: 'trigger' },
    { id: 'make', kind: 'step' },
    { id: 'check', kind: 'branch', outputs: ['yes', 'no'] },
    { id: 'finish', kind: 'step' },
  ],
  edges: [
    { from: 'start', to: 'make' }, { from: 'make', to: 'check' },
    { from: 'check', to: 'finish', port: 0 },
  ],
};

// `make` THROWS if its body runs: a pin that fails to replace it fails the run loudly.
const BODIES = [
  'export default () => ({',
  "  make: async () => { throw new Error('MAKE BODY WAS CALLED'); },",
  '  check: async () => 0,',
  '  finish: async (ctx) => ({ saw: ctx.upstream.make }),',
  '});',
  '',
].join('\n');

function seed(t, { bodies = BODIES, graph = GRAPH } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pins-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = resolveAutomationSplitDir(root, 'smoke');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(graph), 'utf8');
  fs.writeFileSync(path.join(dir, 'bodies.ts'), bodies, 'utf8');
  return { root, dir, svc: new AutomationService(root, CODE_ROOT) };
}

async function settled(svc, name, ms = 90_000) {
  const until = Date.now() + ms;
  for (;;) {
    const job = svc.previewJob(name);
    if (job && job.state !== 'running') return job;
    if (Date.now() > until) throw new Error(`preview still running after ${ms}ms`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** A recorded preview run folder holding `nodes` in node-outputs.json. */
function recordRun(root, runId, nodes) {
  const dir = path.join(resolveAutomationPreviewsDir(root, 'smoke'), runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run-record.json'), JSON.stringify({
    runId, automationId: 'smoke', status: 'complete', startedAt: '2026-09-29T00:00:00.000Z',
    updatedAt: '2026-09-29T00:00:01.000Z', nodes: {}, events: [],
  }), 'utf8');
  fs.writeFileSync(path.join(dir, 'node-outputs.json'), JSON.stringify({ runId, nodes }), 'utf8');
}

// ---------------------------------------------------------------------------
// the store
// ---------------------------------------------------------------------------

test('pins live beside the previews, round-trip, and unpin', (t) => {
  const { root } = seed(t);
  assert.deepEqual(readPins(root, 'smoke'), {});
  setPin(root, 'smoke', { id: 'make', kind: 'step' }, { a: [1, 2] }, { runId: 'preview-1' });
  assert.equal(path.basename(pinsFile(root, 'smoke')), PINS_FILE);
  assert.equal(path.dirname(pinsFile(root, 'smoke')), resolveAutomationPreviewsDir(root, 'smoke'));
  const pins = readPins(root, 'smoke');
  assert.deepEqual(pins.make.value, { a: [1, 2] });
  assert.deepEqual(pins.make.source, { runId: 'preview-1' });
  removePin(root, 'smoke', 'make');
  assert.deepEqual(readPins(root, 'smoke'), {});
  assert.throws(() => removePin(root, 'smoke', 'make'), (e) => e.status === 404);
});

test('a branch, loop or subgraph cannot be pinned; a stale pin is named', (t) => {
  const { root } = seed(t);
  for (const kind of ['branch', 'loop', 'subgraph']) {
    assert.throws(() => setPin(root, 'smoke', { id: 'x', kind }, 1), (e) => e.status === 422 && /cannot be pinned/.test(e.message));
  }
  assert.throws(() => setPin(root, 'smoke', { id: 'x', kind: 'step' }, undefined), (e) => e.status === 400);
  assert.throws(() => assertPinsApply({ gone: { value: 1 } }, [{ id: 'make', kind: 'step' }]), /"gone" is pinned but no longer exists/);
  assert.throws(() => assertPinsApply({ check: { value: 1 } }, [{ id: 'check', kind: 'branch' }]), /cannot be pinned/);
});

test('applyPins: the pinned body returns a fresh copy, never calls the original, and marks the journal when it runs', async () => {
  let called = false;
  const journal = { pinned: [] };
  const bodies = applyPins({ a: async () => { called = true; }, b: async () => 'kept' },
    { a: { value: { n: 1 }, source: null, pinnedAt: 't' } }, journal);
  assert.equal(journal.pinned.length, 0, 'nothing is marked until the pinned body runs');
  const first = await bodies.a();
  first.n = 99;
  assert.deepEqual(await bodies.a(), { n: 1 });
  assert.equal(called, false);
  assert.equal(await bodies.b(), 'kept');
  assert.deepEqual(journal.pinned.map((p) => p.node), ['a', 'a']);
});

// ---------------------------------------------------------------------------
// a preview honours pins
// ---------------------------------------------------------------------------

test('PREVIEW: the pinned node body is not called and its successor reads the pin; the journal says pinned', async (t) => {
  const { root, svc } = seed(t);
  await svc.setPin('smoke', 'make', { value: { hello: 'pinned' } });
  const { runId } = await svc.startPreview('smoke', {});
  const job = await settled(svc, 'smoke');
  assert.equal(job.state, 'done', job.logTail);
  const run = await svc.run('smoke', runId);
  assert.equal(run.record.nodes.make.status, 'ok');
  assert.deepEqual(run.outputs.nodes.make.output, { hello: 'pinned' });
  assert.deepEqual(run.outputs.nodes.finish.output, { saw: { hello: 'pinned' } });
  assert.deepEqual(run.journal.pinned.map((p) => p.node), ['make']);
  assert.ok(fs.existsSync(pinsFile(root, 'smoke')), 'the pin outlives the preview');
});

test('PREVIEW with pins:false runs the real body (the mutation guard for the test above)', async (t) => {
  const { svc } = seed(t);
  await svc.setPin('smoke', 'make', { value: 1 });
  await svc.startPreview('smoke', { pins: false });
  const job = await settled(svc, 'smoke');
  assert.equal(job.state, 'failed');
  assert.match(job.logTail, /MAKE BODY WAS CALLED/);
});

test('a stale pin stops the preview BEFORE it is spawned, naming the node', async (t) => {
  const { root, svc } = seed(t);
  fs.mkdirSync(resolveAutomationPreviewsDir(root, 'smoke'), { recursive: true });
  fs.writeFileSync(pinsFile(root, 'smoke'), JSON.stringify({ pins: { gone: { value: 1, source: null, pinnedAt: 't' } } }));
  await assert.rejects(svc.startPreview('smoke', {}), (err) => err.status === 422 && /"gone"/.test(err.message));
  assert.equal(svc.previewJob('smoke'), null);
});

// ---------------------------------------------------------------------------
// pinning from a recorded run
// ---------------------------------------------------------------------------

test('pin from a recorded run copies its output and remembers the run', async (t) => {
  const { root, svc } = seed(t);
  recordRun(root, 'preview-src', { make: { outcome: 'ok', at: 't', output: { rows: [1, 2, 3] }, items: 1 } });
  const entry = await svc.setPin('smoke', 'make', { runId: 'preview-src' });
  assert.deepEqual(entry.value, { rows: [1, 2, 3] });
  assert.deepEqual(entry.source, { runId: 'preview-src' });
  assert.deepEqual((await svc.pins('smoke')).pins.make.value, { rows: [1, 2, 3] });
});

test('pin from a run refuses a CUT snapshot, a failed node, an unknown node and a branch', async (t) => {
  const { root, svc } = seed(t);
  recordRun(root, 'preview-cut', { make: { outcome: 'ok', at: 't', output: 'abc\n[truncated 500 chars]' } });
  recordRun(root, 'preview-bad', { make: { outcome: 'failed', at: 't', output: { message: 'x' } } });
  await assert.rejects(svc.setPin('smoke', 'make', { runId: 'preview-cut' }), (e) => e.status === 422 && /cut when it was recorded/.test(e.message));
  await assert.rejects(svc.setPin('smoke', 'make', { runId: 'preview-bad' }), (e) => e.status === 422 && /did not finish ok/.test(e.message));
  await assert.rejects(svc.setPin('smoke', 'nope', { value: 1 }), (e) => e.status === 422 && /no node "nope"/.test(e.message));
  await assert.rejects(svc.setPin('smoke', 'check', { value: 1 }), (e) => e.status === 422 && /cannot be pinned/.test(e.message));
  await assert.rejects(svc.setPin('smoke', 'make', {}), (e) => e.status === 400);
  await assert.rejects(svc.setPin('smoke', 'make', { value: 1, runId: 'preview-cut' }), (e) => e.status === 400);
  assert.deepEqual((await svc.pins('smoke')).pins, {});
});

// ---------------------------------------------------------------------------
// a pin is not part of the automation
// ---------------------------------------------------------------------------

test('pinning changes neither graph.json nor the plan hash', async (t) => {
  const { dir, svc } = seed(t);
  const graphBefore = fs.readFileSync(path.join(dir, 'graph.json'), 'utf8');
  const hashBefore = (await svc.arming('smoke')).planHash;
  await svc.setPin('smoke', 'make', { value: { x: 1 } });
  assert.equal(fs.readFileSync(path.join(dir, 'graph.json'), 'utf8'), graphBefore);
  assert.equal((await svc.arming('smoke')).planHash, hashBefore);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['bodies.ts', 'graph.json'].sort());
});

// ---------------------------------------------------------------------------
// a LIVE run never sees a pin
// ---------------------------------------------------------------------------

test('LIVE: a run with a pins.json beside it still runs every body for real', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pins-live-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const d of ['TASKS', 'AGENTS', 'MEMORY']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, 'AGENTS', 'r.md'), '# Role\n', 'utf8');
  const dir = resolveAutomationSplitDir(root, 'demo');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify({
    id: 'demo', label: 'Demo',
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'prep', kind: 'step', type: 'set', config: { fields: { greeting: 'LIVE-VALUE' } } },
      { id: 'fin', kind: 'step', type: 'set', config: { fields: { out: '{{ prep.greeting }}' } } },
    ],
    edges: [{ from: 'wake', to: 'prep' }, { from: 'prep', to: 'fin' }],
  }), 'utf8');
  const taskPath = path.join(root, 'TASKS', 'demo-automation.md');
  fs.writeFileSync(taskPath, '# Demo\n\nStatus: Pending\nPriority: High\nType: automation\nAutomation: demo\n\nRun.\n', 'utf8');
  const outputDir = path.join(root, 'TASKS', 'demo-automation_output');
  fs.mkdirSync(path.join(outputDir, '_input'), { recursive: true });
  fs.writeFileSync(path.join(outputDir, '_input', 'event.json'), JSON.stringify({ type: 'webhook' }), 'utf8');
  approvePlan({ dataRoot: root, name: 'demo', taskName: 'demo-automation.md' });

  setPin(root, 'demo', { id: 'prep', kind: 'step' }, { greeting: 'PINNED-VALUE' });

  const content = fs.readFileSync(taskPath, 'utf8');
  const outcome = await runAutomationTask({
    task: { name: 'demo-automation.md', automation: 'demo', content, path: taskPath, type: 'automation' },
    outputDir, eventDir: outputDir, dataRoot: root, projectRoot: CODE_ROOT, log: () => {}, trace: null,
  });
  assert.equal(outcome.status, 'Completed');
  const result = JSON.parse(fs.readFileSync(path.join(outputDir, 'result.json'), 'utf8'));
  const outputs = JSON.parse(fs.readFileSync(path.join(path.dirname(result.metadata.runRecord), 'node-outputs.json'), 'utf8'));
  const text = JSON.stringify(outputs);
  assert.match(text, /LIVE-VALUE/);
  assert.equal(text.includes('PINNED-VALUE'), false, 'a live run must never read a pin');
});

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

test('GET/PUT/DELETE /:name/pins', async (t) => {
  const { root } = seed(t);
  recordRun(root, 'preview-src', { make: { outcome: 'ok', at: 't', output: 'from-run' } });
  const app = express();
  app.use(express.json());
  app.use('/api/automations', automationsRouter(root, CODE_ROOT));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/automations/smoke/pins`;
  const json = { 'content-type': 'application/json' };

  assert.deepEqual(await (await fetch(base)).json(), { pins: {} });
  let res = await fetch(`${base}/make`, { method: 'PUT', headers: json, body: JSON.stringify({ value: { a: 1 } }) });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).value, { a: 1 });
  res = await fetch(`${base}/make`, { method: 'PUT', headers: json, body: JSON.stringify({ runId: 'preview-src' }) });
  assert.equal((await res.json()).value, 'from-run');
  assert.equal((await (await fetch(base)).json()).pins.make.value, 'from-run');
  res = await fetch(`${base}/check`, { method: 'PUT', headers: json, body: JSON.stringify({ value: 1 }) });
  assert.equal(res.status, 422);
  res = await fetch(`${base}/make`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.deepEqual(await (await fetch(base)).json(), { pins: {} });
  res = await fetch(`${base}/make`, { method: 'DELETE' });
  assert.equal(res.status, 404);
});
