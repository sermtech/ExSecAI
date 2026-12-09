/**
 * Starting a preview from the dashboard -- the server half of "Run up to here".
 *
 * WHAT IS AT STAKE: the button spawns a real preview (real reads, captured
 * writes), so the server must refuse a target that does not exist BEFORE
 * spawning, never run two previews of one automation at once, report a run that
 * died as failed rather than leave it "running" forever, and reuse a recorded
 * run's EVENT exactly -- that is n8n's pinned data, and a wrong event would show
 * the owner a confident preview of mail that never arrived.
 *
 * Temp roots only. Each start spawns `scripts/preview-automation.js`.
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

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const servers = [];
after(() => { for (const s of servers) s.close(); });

const GRAPH = {
  id: 'smoke', label: 'Smoke', uses: [],
  nodes: [
    { id: 'start', kind: 'trigger' },
    { id: 'make', kind: 'step' },
    { id: 'finish', kind: 'step' },
  ],
  edges: [{ from: 'start', to: 'make' }, { from: 'make', to: 'finish' }],
};

function seed(t, bodies = "export default () => ({ make: async (ctx) => ({ saw: ctx.event.payload }), finish: async () => 'F' });\n") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-job-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = resolveAutomationSplitDir(root, 'smoke');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(GRAPH), 'utf8');
  fs.writeFileSync(path.join(dir, 'bodies.ts'), bodies, 'utf8');
  return { root, svc: new AutomationService(root, CODE_ROOT) };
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

test('a started preview runs up to the node, lands as a PREVIEW run, and the job says done', async (t) => {
  const { svc } = seed(t);
  const { runId } = await svc.startPreview('smoke', { until: 'make' });
  assert.match(runId, /^preview-/);
  assert.equal(svc.previewJob('smoke').state, 'running');

  const job = await settled(svc, 'smoke');
  assert.equal(job.state, 'done', job.logTail);
  const run = await svc.run('smoke', runId);
  assert.equal(run.source, 'preview');
  assert.equal(run.record.nodes.make.status, 'ok');
  assert.equal(run.record.nodes.finish.status, 'skipped');
});

test('a target that is not a node is refused BEFORE anything is spawned', async (t) => {
  const { svc } = seed(t);
  await assert.rejects(svc.startPreview('smoke', { until: 'nope' }), (err) => err.status === 422 && /nope/.test(err.message));
  assert.equal(svc.previewJob('smoke'), null);
});

test('the EVENT of a recorded run is reused exactly -- pinned data, not a guess', async (t) => {
  const { root, svc } = seed(t);
  // A recorded run whose trigger emitted a known event.
  const pinned = path.join(resolveAutomationPreviewsDir(root, 'smoke'), 'preview-pinned');
  fs.mkdirSync(pinned, { recursive: true });
  fs.writeFileSync(path.join(pinned, 'run-record.json'), JSON.stringify({
    runId: 'preview-pinned', automationId: 'smoke', status: 'complete', startedAt: '2026-09-26T00:00:00.000Z',
    updatedAt: '2026-09-26T00:00:01.000Z', nodes: { start: { status: 'ok' } }, events: [],
  }), 'utf8');
  fs.writeFileSync(path.join(pinned, 'node-outputs.json'), JSON.stringify({
    runId: 'preview-pinned', nodes: { start: { outcome: 'ok', at: 't', output: { type: 'email', messages: [{ id: 'm1', threadId: 't1', subject: 'hello' }] } } },
  }), 'utf8');

  const { runId } = await svc.startPreview('smoke', { until: 'make', payloadRunId: 'preview-pinned' });
  assert.equal((await settled(svc, 'smoke')).state, 'done');
  const run = await svc.run('smoke', runId);
  assert.deepEqual(run.outputs.nodes.make.output, { saw: { type: 'email', messages: [{ id: 'm1', threadId: 't1', subject: 'hello' }] } });
});

test('a run whose event was never recorded cannot be reused, and says so', async (t) => {
  const { root, svc } = seed(t);
  const old = path.join(resolveAutomationPreviewsDir(root, 'smoke'), 'preview-old');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'run-record.json'), JSON.stringify({
    runId: 'preview-old', automationId: 'smoke', status: 'complete', startedAt: 'x', updatedAt: 'x', nodes: {}, events: [],
  }), 'utf8');
  await assert.rejects(svc.startPreview('smoke', { payloadRunId: 'preview-old' }), (err) => err.status === 422);
});

test('ONE preview per automation at a time', async (t) => {
  const { svc } = seed(t, "export default () => ({ make: async () => { await new Promise((r) => setTimeout(r, 3000)); return 1; }, finish: async () => 2 });\n");
  await svc.startPreview('smoke', {});
  await assert.rejects(svc.startPreview('smoke', {}), (err) => err.status === 409);
  assert.equal((await settled(svc, 'smoke')).state, 'done');
});

test('a preview that FAILS is reported as failed, with the reason in its log', async (t) => {
  const { svc } = seed(t, "export default () => ({ make: async () => { throw new Error('deliberate'); }, finish: async () => 2 });\n");
  await svc.startPreview('smoke', {});
  const job = await settled(svc, 'smoke');
  assert.equal(job.state, 'failed');
  assert.match(job.logTail, /deliberate/);
});

test('POST /:name/preview answers 202 with the run id, and GET /:name/preview-job follows it', async (t) => {
  const { root } = seed(t);
  const app = express();
  app.use(express.json());
  app.use('/api/automations', automationsRouter(root, CODE_ROOT));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/automations/smoke`;
  const res = await fetch(`${base}/preview`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ until: 'make' }),
  });
  assert.equal(res.status, 202);
  const { runId } = await res.json();
  const job = await (await fetch(`${base}/preview-job`)).json();
  assert.equal(job.runId, runId);
  const until = Date.now() + 90_000;
  while ((await (await fetch(`${base}/preview-job`)).json()).state === 'running') {
    if (Date.now() > until) throw new Error('still running');
    await new Promise((r) => setTimeout(r, 250));
  }
});

// ---------------------------------------------------------------------------
// Verifier findings, 2026-09-26
// ---------------------------------------------------------------------------

test('two starts in the same tick: exactly ONE preview runs, the other is 409', async (t) => {
  // The "already running" check sat before two awaits, so two quick requests
  // both passed it and spawned two children.
  const { svc } = seed(t);
  const results = await Promise.allSettled([svc.startPreview('smoke', {}), svc.startPreview('smoke', {})]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter((r) => r.status === 'rejected' && r.reason.status === 409).length, 1);
  await settled(svc, 'smoke');
});

test('a refused start leaves NO job behind -- the next start is not locked out', async (t) => {
  const { svc } = seed(t);
  await assert.rejects(svc.startPreview('smoke', { until: 'nope' }), (err) => err.status === 422);
  const { runId } = await svc.startPreview('smoke', {});
  assert.match(runId, /^preview-/);
  await settled(svc, 'smoke');
});

test('an account carrying a control character is refused before anything spawns', async (t) => {
  const { svc } = seed(t);
  await assert.rejects(svc.startPreview('smoke', { account: 'me@example.com\u0000' }), (err) => err.status === 400);
  await assert.rejects(svc.startPreview('smoke', { account: 'me@example.com\nx' }), (err) => err.status === 400);
  assert.equal(svc.previewJob('smoke'), null);
});

test('an event that was CUT when recorded cannot be reused -- it would not be the event', async (t) => {
  // node-outputs.json snapshots values: long strings are truncated and marked,
  // long arrays capped. Reusing that as the event would preview against mail
  // that never arrived, silently.
  const { root, svc } = seed(t);
  const cut = path.join(resolveAutomationPreviewsDir(root, 'smoke'), 'preview-cut');
  fs.mkdirSync(cut, { recursive: true });
  fs.writeFileSync(path.join(cut, 'run-record.json'), JSON.stringify({
    runId: 'preview-cut', automationId: 'smoke', status: 'complete', startedAt: 'x', updatedAt: 'x', nodes: {}, events: [],
  }), 'utf8');
  fs.writeFileSync(path.join(cut, 'node-outputs.json'), JSON.stringify({
    runId: 'preview-cut',
    nodes: { start: { outcome: 'ok', at: 't', output: { type: 'webhook', body: 'x'.repeat(10) + '\n[truncated 2000 chars]' } } },
  }), 'utf8');
  await assert.rejects(svc.startPreview('smoke', { payloadRunId: 'preview-cut' }), (err) => err.status === 422 && /cut|truncated/i.test(err.message));
  assert.equal(svc.previewJob('smoke'), null);
});
