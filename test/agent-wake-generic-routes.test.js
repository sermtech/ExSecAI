/**
 * The generic task and project routes must not make an agent wake task runnable.
 * A wake task (`Agent Wake:` header, core/agent-wake.js) is armed only by its own trigger and
 * by the agent's Pause / Play / Run now. The Tasks page and the project buttons used to write
 * `Pending` (which any supervisor sweep runs at once), or `Cancelled` (inert for good):
 *   POST /api/tasks/by-name/<task>/run|resume    -> 409, nothing written, nothing spawned
 *   POST /api/tasks/by-name/<task>/abort         -> the wake's idle state, never Cancelled/Pending
 *   POST /api/projects/<project>/pause|resume|run -> 409 when the project holds a wake task
 * Every root is a temp dir.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { EventEmitter } from 'node:events';
import tasksRouter from '../scripts/dashboard/server/routes/task/tasks.js';
import projectsRouter from '../scripts/dashboard/server/routes/system/projects.js';
import { runNowTaskText } from '../scripts/core/agent-wake.js';
import { isBatchEligiblePending, shouldRunRecurring } from '../scripts/core/task-eligibility.js';
import { parseTaskField, updateFieldInContent } from '../scripts/core/parse-task.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

const LAST = '2026-11-17T07:00:00.000Z';
const wake = (status, extra = '') => `# Wake a\nStatus: ${status}\n${extra}Last Run: ${LAST}\nAgent: a\nAgent Wake: a\nSchedule: daily 07:00\nCatch Up: no\n\nbody\n`;
const plain = (status) => `# Plain\nStatus: ${status}\n\nbody\n`;

async function seed(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-generic-'));
  const tasksDir = path.join(root, 'TASKS');
  const configDir = path.join(root, 'CONFIG');
  for (const d of ['TASKS/AGENTS', 'TASKS/WORK', 'CONFIG', 'MEMORY/locks']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'projects-config.json'), JSON.stringify({
    General: { enabled: true, order: 0 }, AGENTS: { enabled: true, order: 1 }, WORK: { enabled: true, order: 2 },
  }));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(tasksDir, name), text);
  const spawned = [];
  const reloaded = [];
  const scheduler = { reloadTask: (n) => reloaded.push(n), reloadAll: () => reloaded.push('*') };
  const app = express();
  app.use(express.json());
  app.use('/api/tasks', tasksRouter(tasksDir, configDir, scheduler, {
    taskChanges: new EventEmitter(), spawnForTask: (name) => { spawned.push(name); },
  }));
  app.use('/api/projects', projectsRouter(tasksDir, configDir, scheduler, { list: async () => [], invalidate() {} }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  const call = async (p) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api${p}`, { method: 'POST' });
    return { status: r.status, body: await r.json() };
  };
  const read = (n) => fs.readFileSync(path.join(tasksDir, n), 'utf8');
  return { call, read, spawned, reloaded, all: () => Object.fromEntries(Object.keys(files).map((n) => [n, read(n)])) };
}
const sweepRuns = (text) => isBatchEligiblePending(text) || shouldRunRecurring(text, new Date(Date.parse(LAST) + 60000)).eligible;

test('Tasks page run and resume of a wake task: 409 naming Pause/Play and Run now; nothing written, nothing spawned', async () => {
  for (const status of ['Paused', 'Completed', 'Failed']) {
    const s = await seed({ 'AGENTS/agent-a-schedule.md': wake(status, status === 'Paused' ? 'Paused From: Completed\n' : '') });
    const before = s.all();
    for (const action of ['run', 'resume']) {
      const r = await s.call(`/tasks/by-name/AGENTS/agent-a-schedule.md/${action}`);
      assert.equal(r.status, 409, `${action} from ${status}`);
      assert.match(r.body.error, /Play/);
      assert.match(r.body.error, /Run now/);
    }
    assert.deepEqual(s.all(), before);
    assert.deepEqual(s.spawned, []);
  }
});

test('an ordinary task in the same folder still runs and resumes from the Tasks page', async () => {
  const s = await seed({ 'AGENTS/plain.md': plain('Paused') });
  assert.equal((await s.call('/tasks/by-name/AGENTS/plain.md/resume')).status, 200);
  assert.equal(parseTaskField(s.read('AGENTS/plain.md'), 'Status'), 'Pending');
  assert.deepEqual(s.spawned, ['AGENTS/plain.md']);
});

test('abort of a running wake-up ends it idle (its slot is used), never Cancelled or Pending', async () => {
  const s = await seed({ 'AGENTS/agent-a-schedule.md': wake('In Progress'), 'AGENTS/plain.md': plain('In Progress') });
  const r = await s.call('/tasks/by-name/AGENTS/agent-a-schedule.md/abort');
  assert.equal(r.status, 200);
  const text = s.read('AGENTS/agent-a-schedule.md');
  assert.equal(parseTaskField(text, 'Status'), 'Completed');
  assert.equal(r.body.newStatus, 'Completed');
  assert.equal(parseTaskField(text, 'Last Run'), LAST);
  assert.equal(sweepRuns(text), false, 'no sweep runs it before its next slot');
  assert.deepEqual(s.reloaded, ['AGENTS/agent-a-schedule.md']);
  // an ordinary stuck task (no process to kill) still goes back to Pending
  await s.call('/tasks/by-name/AGENTS/plain.md/abort');
  assert.equal(parseTaskField(s.read('AGENTS/plain.md'), 'Status'), 'Pending');
});

test('abort of a running Run now cancels it with a reason (it is one run, never re-pended)', async () => {
  const s = await seed({ 'AGENTS/run-now-a.md': updateFieldInContent(runNowTaskText('a', new Date()), 'Status', 'In Progress') });
  assert.equal((await s.call('/tasks/by-name/AGENTS/run-now-a.md/abort')).status, 200);
  const text = s.read('AGENTS/run-now-a.md');
  assert.equal(parseTaskField(text, 'Status'), 'Cancelled');
  assert.match(text, /^Failure Reason: Run now did not run: /m);
});

test('project pause, resume and run are refused (409) for a project that holds a wake task; nothing is written', async () => {
  const s = await seed({
    'AGENTS/agent-a-schedule.md': wake('Paused', 'Paused From: Completed\n'),
    'AGENTS/agent-a-email.md': wake('Completed').replace('Schedule: daily 07:00\nCatch Up: no', 'Trigger: email'),
    'AGENTS/plain.md': plain('Paused'),
  });
  const before = s.all();
  for (const action of ['pause', 'resume', 'run']) {
    const r = await s.call(`/projects/AGENTS/${action}`);
    assert.equal(r.status, 409, action);
    assert.match(r.body.error, /agent/i);
    assert.match(r.body.error, /Play/);
  }
  assert.deepEqual(s.all(), before);
  assert.deepEqual(s.reloaded, []);
});

test('a project with no wake task is paused, resumed and run as before', async () => {
  const s = await seed({ 'WORK/one.md': plain('Paused'), 'WORK/two.md': plain('Completed') });
  assert.deepEqual((await s.call('/projects/WORK/resume')).body, { ok: true, resumed: 1 });
  assert.equal(parseTaskField(s.read('WORK/one.md'), 'Status'), 'Pending');
  assert.deepEqual((await s.call('/projects/WORK/run')).body, { ok: true, set: 2 });
  assert.deepEqual((await s.call('/projects/WORK/pause')).body, { ok: true, paused: 2 });
});
