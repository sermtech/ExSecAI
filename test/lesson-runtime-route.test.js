// ATDD: the sandboxed-block runtime bridge for lessons.
// POST /api/workspaces/:id/lessons/lessons/:lessonId/blocks/:blockId/runtime
// runs the shared createRuntimeHost (sandbox-runtime.js) against a widget/embed
// block. SECURITY: untrusted blocks get zero host access; trusted blocks can
// read the workspace and persist their state via updateBlock.
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import workspaceLessonRouter from '../scripts/dashboard/server/routes/workspace/lessons.js';

const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesson-runtime-'));
const ok = 'fw-lesson-runtime';
const wsManager = { get: (id) => (id === ok ? { id, directory: wsDir } : null) };

const app = express();
app.use(express.json());
app.use('/api/workspaces/:id/lessons', workspaceLessonRouter(wsManager));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const J = { 'Content-Type': 'application/json' };
const post = (p, body) => fetch(`${base()}${p}`, { method: 'POST', headers: J, body: JSON.stringify(body) });
const api = (p) => `/api/workspaces/${ok}/lessons${p}`;

async function seedLessonWith(block) {
  const c = await (await post(api('/courses'), { title: 'C' })).json();
  const m = await (await post(api(`/courses/${c.id}/modules`), { title: 'M' })).json();
  const l = await (await post(api(`/courses/${c.id}/modules/${m.id}/lessons`), { title: 'L' })).json();
  const b = await (await post(api(`/lessons/${l.id}/blocks`), { block })).json();
  return { lessonId: l.id, blockId: b.id };
}

const rt = (lessonId, blockId, request) =>
  post(api(`/lessons/${lessonId}/blocks/${blockId}/runtime`), { request });

test('trusted widget block -> context.workspace returns the workspace dir', async () => {
  const { lessonId, blockId } = await seedLessonWith({ kind: 'widget', html: '<div>x</div>', trust: 'trusted', title: 'W' });
  const res = await rt(lessonId, blockId, { id: 'r1', method: 'context.workspace', params: {} });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.result.dir, wsDir);
});

test('untrusted widget block -> host access is denied', async () => {
  const { lessonId, blockId } = await seedLessonWith({ kind: 'widget', html: '<div>y</div>', trust: 'untrusted' });
  const res = await rt(lessonId, blockId, { id: 'r2', method: 'context.workspace', params: {} });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.match(body.error, /Untrusted/);
});

test('state.set then state.get round-trips through the block', async () => {
  const { lessonId, blockId } = await seedLessonWith({ kind: 'widget', html: '<div>z</div>', trust: 'trusted' });
  const set = await (await rt(lessonId, blockId, { id: 's1', method: 'state.set', params: { state: { count: 3 } } })).json();
  assert.equal(set.ok, true);
  const got = await (await rt(lessonId, blockId, { id: 's2', method: 'state.get', params: {} })).json();
  assert.equal(got.ok, true);
  assert.deepEqual(got.result, { count: 3 });
});

test('runtime on an unknown block -> 404', async () => {
  const { lessonId } = await seedLessonWith({ kind: 'widget', html: '<div>q</div>', trust: 'trusted' });
  const res = await rt(lessonId, 'b-nope', { id: 'r3', method: 'context.workspace', params: {} });
  assert.equal(res.status, 404);
});
