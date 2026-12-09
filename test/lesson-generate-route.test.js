// Lesson block generation SSE route. Mirrors the generate portion of
// workspace-space-routes.test.js. Target:
//   scripts/dashboard/server/routes/workspace/lessons.js (generate route)
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import workspaceLessonRouter from '../scripts/dashboard/server/routes/workspace/lessons.js';

const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesson-gen-routes-'));
const ok = 'fw-lesson-gen';
const wsManager = { get: (id) => (id === ok ? { id, directory: wsDir, model: null, agent: null } : null) };

const J = { 'Content-Type': 'application/json' };

// Fake generator: one valid block, one invalid (empty paragraph text), one valid.
function fakeGenerator(blocks) {
  return async function blockGenerator() { return blocks; };
}
const validBlocks = [
  { kind: 'paragraph', text: 'hello' },
  { kind: 'paragraph', text: '' } /* invalid */,
];

const app = express();
app.use(express.json());
app.use('/api/workspaces/:id/lessons', workspaceLessonRouter(wsManager, { blockGenerator: fakeGenerator(validBlocks) }));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const post = (p, body) => fetch(`${base()}${p}`, { method: 'POST', headers: J, body: JSON.stringify(body) });
const get = (p) => fetch(`${base()}${p}`);
const api = (p) => `/api/workspaces/${ok}/lessons${p}`;

// Seed a course + module + lesson; return {courseId, moduleId, lessonId}.
async function seed() {
  const c = await (await post(api('/courses'), { title: 'C' })).json();
  const m = await (await post(api(`/courses/${c.id}/modules`), { title: 'M' })).json();
  const l = await (await post(api(`/courses/${c.id}/modules/${m.id}/lessons`), { title: 'L' })).json();
  return { courseId: c.id, moduleId: m.id, lessonId: l.id };
}

test('POST /generate streams a block event then a done event; invalid blocks rejected + persisted', async () => {
  const { lessonId } = await seed();
  const res = await post(api(`/lessons/${lessonId}/generate`), { prompt: 'author me a lesson' });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
  const body = await res.text();
  const blockEvents = (body.match(/event: block/g) || []).length;
  assert.equal(blockEvents, 1, 'one valid block streamed, the empty-text one rejected');
  assert.match(body, /event: done/);
  assert.match(body, /"added":1/);
  assert.match(body, /"rejected":\[/);
  // The valid block was persisted onto the lesson.
  const l = await (await get(api(`/lessons/${lessonId}`))).json();
  assert.equal(l.blocks.length, 1);
  assert.equal(l.blocks[0].text, 'hello');
});

test('POST /generate without a prompt -> 400', async () => {
  const { lessonId } = await seed();
  const res = await fetch(`${base()}${api(`/lessons/${lessonId}/generate`)}`, { method: 'POST', headers: J, body: '{}' });
  assert.equal(res.status, 400);
});

test('POST /generate on an unknown lesson -> 404', async () => {
  const res = await post(api('/lessons/ls-nope-nope/generate'), { prompt: 'x' });
  assert.equal(res.status, 404);
});

test('generate is unavailable (501) when no generator is injected', async () => {
  const app2 = express();
  app2.use(express.json());
  app2.use('/api/workspaces/:id/lessons', workspaceLessonRouter(wsManager, {}));
  const srv2 = app2.listen(0);
  const b2 = `http://127.0.0.1:${srv2.address().port}`;
  const post2 = (p, body) => fetch(`${b2}${p}`, { method: 'POST', headers: J, body: JSON.stringify(body) });
  const c = await (await post2(api('/courses'), { title: 'C' })).json();
  const m = await (await post2(api(`/courses/${c.id}/modules`), { title: 'M' })).json();
  const l = await (await post2(api(`/courses/${c.id}/modules/${m.id}/lessons`), { title: 'L' })).json();
  const res = await post2(api(`/lessons/${l.id}/generate`), { prompt: 'x' });
  assert.equal(res.status, 501);
  srv2.close();
});

test('generate uses the injected resolveAgent for backend/model', async () => {
  let captured = null;
  const wsDir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'lesson-gen-resolve-'));
  const wsMgr3 = { get: (id) => (id === ok ? { id, directory: wsDir3, model: 'ws-model', agent: 'pi' } : null) };
  const app3 = express(); app3.use(express.json());
  app3.use('/api/workspaces/:id/lessons', workspaceLessonRouter(wsMgr3, {
    blockGenerator: async (ctx) => { captured = ctx; return [{ kind: 'paragraph', text: 'ok' }]; },
    resolveAgent: () => ({ agent: 'claude-code', model: 'resolved-model' }),
  }));
  const srv3 = app3.listen(0); const b3 = `http://127.0.0.1:${srv3.address().port}`;
  const post3 = (p, body) => fetch(`${b3}${p}`, { method: 'POST', headers: J, body: JSON.stringify(body) });
  const c = await (await post3(api('/courses'), { title: 'C' })).json();
  const m = await (await post3(api(`/courses/${c.id}/modules`), { title: 'M' })).json();
  const l = await (await post3(api(`/courses/${c.id}/modules/${m.id}/lessons`), { title: 'L' })).json();
  await (await post3(api(`/lessons/${l.id}/generate`), { prompt: 'x', agent: 'pi', model: 'req-model' })).text();
  assert.equal(captured.agent, 'claude-code');
  assert.equal(captured.model, 'resolved-model');
  srv3.close();
});

test('generate emits an error event when the generator throws', async () => {
  const wsDir4 = fs.mkdtempSync(path.join(os.tmpdir(), 'lesson-gen-err-'));
  const wsMgr4 = { get: (id) => (id === ok ? { id, directory: wsDir4, model: null, agent: null } : null) };
  const app4 = express(); app4.use(express.json());
  app4.use('/api/workspaces/:id/lessons', workspaceLessonRouter(wsMgr4, { blockGenerator: async () => { throw new Error('agent exploded'); } }));
  const srv4 = app4.listen(0); const b4 = `http://127.0.0.1:${srv4.address().port}`;
  const post4 = (p, body) => fetch(`${b4}${p}`, { method: 'POST', headers: J, body: JSON.stringify(body) });
  const c = await (await post4(api('/courses'), { title: 'C' })).json();
  const m = await (await post4(api(`/courses/${c.id}/modules`), { title: 'M' })).json();
  const l = await (await post4(api(`/courses/${c.id}/modules/${m.id}/lessons`), { title: 'L' })).json();
  const res = await post4(api(`/lessons/${l.id}/generate`), { prompt: 'x' });
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.match(body, /event: error/);
  assert.match(body, /agent exploded/);
  srv4.close();
});
