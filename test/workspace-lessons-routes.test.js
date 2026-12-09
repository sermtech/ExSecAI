// ATDD (RED): Lessons REST API (course/module/lesson/block CRUD + progression).
// Target: scripts/dashboard/server/routes/workspace/lessons.js (does not exist yet).
// Mirrors workspace-space-routes.test.js. Generate/runtime routes land in Phase 3/4.
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import workspaceLessonRouter from '../scripts/dashboard/server/routes/workspace/lessons.js';

const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesson-routes-'));
const ok = 'fw-lesson-test';
const wsManager = { get: (id) => (id === ok ? { id, directory: wsDir } : null) };

const app = express();
app.use(express.json());
app.use('/api/workspaces/:id/lessons', workspaceLessonRouter(wsManager));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const J = { 'Content-Type': 'application/json' };
const post = (p, body) => fetch(`${base()}${p}`, { method: 'POST', headers: J, body: JSON.stringify(body) });
const patch = (p, body) => fetch(`${base()}${p}`, { method: 'PATCH', headers: J, body: JSON.stringify(body) });
const put = (p, body) => fetch(`${base()}${p}`, { method: 'PUT', headers: J, body: JSON.stringify(body) });
const del = (p) => fetch(`${base()}${p}`, { method: 'DELETE' });
const get = (p) => fetch(`${base()}${p}`);
const api = (p) => `/api/workspaces/${ok}/lessons${p}`;

// Seed a course + module + lesson; return {courseId, moduleId, lessonId}.
async function seed() {
  const c = await (await post(api('/courses'), { title: 'C' })).json();
  const m = await (await post(api(`/courses/${c.id}/modules`), { title: 'M' })).json();
  const l = await (await post(api(`/courses/${c.id}/modules/${m.id}/lessons`), { title: 'L' })).json();
  return { courseId: c.id, moduleId: m.id, lessonId: l.id };
}

test('GET /courses on an unknown workspace -> 404', async () => {
  const res = await get(`/api/workspaces/fw-nope/lessons/courses`);
  assert.equal(res.status, 404);
});

test('POST /courses without title -> 400; with title -> 201 lesson-course/v1', async () => {
  assert.equal((await post(api('/courses'), {})).status, 400);
  const res = await post(api('/courses'), { title: 'My Course' });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).schemaVersion, 'lesson-course/v1');
});

test('module + lesson create -> 201; GET lesson returns lesson/v1', async () => {
  const { lessonId } = await seed();
  const l = await (await get(api(`/lessons/${lessonId}`))).json();
  assert.equal(l.schemaVersion, 'lesson/v1');
  assert.equal(l.status, 'in_progress');
});

test('POST /blocks invalid -> 422 nothing persisted; valid -> 201 placed', async () => {
  const { lessonId } = await seed();
  const bad = await post(api(`/lessons/${lessonId}/blocks`), { block: { kind: 'paragraph', text: '' } });
  assert.equal(bad.status, 422);
  const good = await post(api(`/lessons/${lessonId}/blocks`), { block: { kind: 'paragraph', text: 'hi' } });
  assert.equal(good.status, 201);
  assert.match((await good.json()).id, /^b-/);
  const l = await (await get(api(`/lessons/${lessonId}`))).json();
  assert.equal(l.blocks.length, 1);
});

test('PATCH /blocks/:bid updates a field and moves by index', async () => {
  const { lessonId } = await seed();
  const a = await (await post(api(`/lessons/${lessonId}/blocks`), { block: { kind: 'paragraph', text: 'a' } })).json();
  const b = await (await post(api(`/lessons/${lessonId}/blocks`), { block: { kind: 'paragraph', text: 'b' } })).json();
  assert.equal((await patch(api(`/lessons/${lessonId}/blocks/${a.id}`), { patch: { text: 'A2' } })).status, 200);
  assert.equal((await patch(api(`/lessons/${lessonId}/blocks/${b.id}`), { index: 0 })).status, 200);
  const l = await (await get(api(`/lessons/${lessonId}`))).json();
  assert.deepEqual(l.blocks.map((x) => x.id), [b.id, a.id]);
  assert.equal(l.blocks.find((x) => x.id === a.id).text, 'A2');
});

test('DELETE /blocks/:bid removes the block', async () => {
  const { lessonId } = await seed();
  const a = await (await post(api(`/lessons/${lessonId}/blocks`), { block: { kind: 'paragraph', text: 'a' } })).json();
  assert.equal((await del(api(`/lessons/${lessonId}/blocks/${a.id}`))).status, 200);
  assert.equal((await (await get(api(`/lessons/${lessonId}`))).json()).blocks.length, 0);
});

test('POST /progress completes a lesson and unlocks the next', async () => {
  const c = await (await post(api('/courses'), { title: 'C' })).json();
  const m = await (await post(api(`/courses/${c.id}/modules`), { title: 'M' })).json();
  const l1 = await (await post(api(`/courses/${c.id}/modules/${m.id}/lessons`), { title: 'L1' })).json();
  const l2 = await (await post(api(`/courses/${c.id}/modules/${m.id}/lessons`), { title: 'L2' })).json();
  const res = await post(api(`/courses/${c.id}/lessons/${l1.id}/progress`), { status: 'done' });
  assert.equal(res.status, 200);
  assert.equal((await (await get(api(`/lessons/${l2.id}`))).json()).status, 'in_progress');
});

test('GET /courses/:cid/lessons returns lesson summaries for the rail', async () => {
  const { courseId, lessonId } = await seed();
  const res = await get(api(`/courses/${courseId}/lessons`));
  assert.equal(res.status, 200);
  const { lessons } = await res.json();
  assert.equal(lessons[lessonId].status, 'in_progress');
  assert.equal(lessons[lessonId].title, 'L');
});

test('PATCH /courses renames, DELETE /courses removes it', async () => {
  const c = await (await post(api('/courses'), { title: 'C' })).json();
  assert.equal((await patch(api(`/courses/${c.id}`), { title: 'Renamed' })).status, 200);
  assert.equal((await (await get(api(`/courses/${c.id}`))).json()).title, 'Renamed');
  assert.equal((await del(api(`/courses/${c.id}`))).status, 200);
  assert.equal((await get(api(`/courses/${c.id}`))).status, 404);
});

test('DELETE /courses/:cid/lessons/:lid removes a lesson from its module', async () => {
  const { courseId, moduleId, lessonId } = await seed();
  assert.equal((await del(api(`/courses/${courseId}/lessons/${lessonId}`))).status, 200);
  const c = await (await get(api(`/courses/${courseId}`))).json();
  assert.deepEqual(c.modules.find((m) => m.id === moduleId).lessonIds, []);
});

test('PUT /lessons/:lid/restore rewrites the lesson; invalid block -> 422', async () => {
  const { lessonId } = await seed();
  await post(api(`/lessons/${lessonId}/blocks`), { block: { kind: 'paragraph', text: 'kept' } });
  const snapshot = await (await get(api(`/lessons/${lessonId}`))).json();
  const res = await put(api(`/lessons/${lessonId}/restore`), { lesson: snapshot });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).blocks[0].text, 'kept');
  const bad = await put(api(`/lessons/${lessonId}/restore`), {
    lesson: { ...snapshot, blocks: [{ kind: 'paragraph', text: '' }] },
  });
  assert.equal(bad.status, 422);
});
