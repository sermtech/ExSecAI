/**
 * Wake pause routes of agentsRouter, called directly with injected deps (temp dirs only):
 *   GET  /api/agents/wake-state
 *   POST /api/agents/:name/wake/pause | /wake/play, POST /api/agents/wake/pause-all | /wake/play-all
 * Play restores the recorded status and spawns nothing; the reload callback gets the changed names.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import agentsRouter from '../scripts/dashboard/server/routes/agent/agents.js';
import { parseTaskField } from '../scripts/core/parse-task.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

const task = (slug, status, extra = '') => `# Wake ${slug}\nStatus: ${status}\nAgent: ${slug}\nAgent Wake: ${slug}\n${extra}Schedule: daily 07:00\n`;

async function seed(files, { wired = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-pause-route-'));
  const tasksDir = path.join(root, 'TASKS');
  fs.mkdirSync(path.join(tasksDir, 'AGENTS'), { recursive: true });
  for (const d of ['AGENTS', 'MEMORY', 'CONFIG']) fs.mkdirSync(path.join(root, d), { recursive: true });
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(tasksDir, 'AGENTS', n), t);
  const reloaded = [];
  const app = express();
  app.use(express.json());
  app.use('/api/agents', agentsRouter(path.join(root, 'AGENTS'), {
    homedir: root,
    configDir: path.join(root, 'CONFIG'),
    memoryDir: path.join(root, 'MEMORY'),
    projectRoot: root,
    skillsDirs: [],
    ...(wired ? { tasksDir, onWakeChanged: async (names) => { reloaded.push(...names); } } : {}),
  }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/agents`;
  const call = async (method, p) => {
    const r = await fetch(base + p, { method });
    return { status: r.status, body: await r.json() };
  };
  return { call, reloaded, read: (n) => fs.readFileSync(path.join(tasksDir, 'AGENTS', n), 'utf8') };
}

test('GET /wake-state lists agents with their tasks and state', async () => {
  const s = await seed({
    'agent-a-schedule.md': task('a', 'Completed'),
    'agent-b-schedule.md': task('b', 'Paused', 'Paused From: Pending\n'),
  });
  const r = await s.call('GET', '/wake-state');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, [
    { slug: 'a', state: 'running', tasks: [{ name: 'AGENTS/agent-a-schedule.md', status: 'Completed' }], lastRun: null },
    { slug: 'b', state: 'paused', tasks: [{ name: 'AGENTS/agent-b-schedule.md', status: 'Paused' }], lastRun: null },
  ]);
});

test('pause then play one agent: Completed comes back as Completed, the scheduler is told each time', async () => {
  const s = await seed({ 'agent-a-schedule.md': task('a', 'Completed'), 'agent-b-schedule.md': task('b', 'Completed') });
  const p = await s.call('POST', '/a/wake/pause');
  assert.equal(p.status, 200);
  assert.deepEqual(p.body.changed, ['AGENTS/agent-a-schedule.md']);
  assert.equal(parseTaskField(s.read('agent-a-schedule.md'), 'Status'), 'Paused');
  assert.equal(parseTaskField(s.read('agent-b-schedule.md'), 'Status'), 'Completed');
  const q = await s.call('POST', '/a/wake/play');
  assert.equal(q.status, 200);
  assert.equal(parseTaskField(s.read('agent-a-schedule.md'), 'Status'), 'Completed');
  assert.deepEqual(s.reloaded, ['AGENTS/agent-a-schedule.md', 'AGENTS/agent-a-schedule.md']);
});

test('pause-all and play-all act on every agent', async () => {
  const s = await seed({ 'agent-a-schedule.md': task('a', 'Completed'), 'agent-b-schedule.md': task('b', 'Pending') });
  assert.equal((await s.call('POST', '/wake/pause-all')).body.changed.length, 2);
  assert.deepEqual((await s.call('GET', '/wake-state')).body.map((a) => a.state), ['paused', 'paused']);
  assert.equal((await s.call('POST', '/wake/play-all')).body.changed.length, 2);
  // never back to Pending (a sweep would run it at once): idle, armed from the moment of Play
  assert.equal(parseTaskField(s.read('agent-b-schedule.md'), 'Status'), 'Completed');
  assert.ok(Date.now() - Date.parse(parseTaskField(s.read('agent-b-schedule.md'), 'Last Run')) < 60000);
});

test('a running task is reported as skipped', async () => {
  const s = await seed({ 'agent-a-schedule.md': task('a', 'In Progress') });
  const r = await s.call('POST', '/a/wake/pause');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.skipped, [{ name: 'AGENTS/agent-a-schedule.md', reason: 'running now' }]);
  assert.deepEqual(s.reloaded, []);
});

test('unknown agent is 404; a Paused task with no Paused From is 409 naming it, nothing written', async () => {
  const s = await seed({ 'agent-a-schedule.md': task('a', 'Paused') });
  assert.equal((await s.call('POST', '/nope/wake/pause')).status, 404);
  assert.equal((await s.call('POST', '/nope/wake/play')).status, 404);
  const r = await s.call('POST', '/a/wake/play');
  assert.equal(r.status, 409);
  assert.match(r.body.error, /agent-a-schedule\.md/);
  assert.equal(parseTaskField(s.read('agent-a-schedule.md'), 'Status'), 'Paused');
  assert.deepEqual(s.reloaded, []);
});

test('without tasksDir the wake routes answer 501', async () => {
  const s = await seed({}, { wired: false });
  assert.equal((await s.call('GET', '/wake-state')).status, 501);
  assert.equal((await s.call('POST', '/a/wake/pause')).status, 501);
});
