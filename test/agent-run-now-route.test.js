/**
 * "Run now" routes of agentsRouter, called with injected deps (temp dirs only; nothing is spawned):
 *   POST /api/agents/:name/wake/run-now   -> 202 { started, task }, the injected starter gets the task name
 *   GET  /api/agents/run-now-state        -> [{ slug, status, active }]
 * The scheduled wake tasks are never written; the one-off task is Queued (never Pending), and a
 * starter that fails or a supervisor that exits without running it leaves it Cancelled.
 * Also: the Tasks page's run and resume routes refuse a Run now task (it runs only through here).
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { EventEmitter } from 'events';
import express from 'express';
import agentsRouter from '../scripts/dashboard/server/routes/agent/agents.js';
import tasksRouter from '../scripts/dashboard/server/routes/task/tasks.js';
import { parseTaskField } from '../scripts/core/parse-task.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

const AGENT = `---\ndescription: d\nkind: owner\nprivate: false\nbudget_runs_per_week: 5\nwake_schedule: daily 07:00\nwake_email:\nwake_email_account:\nwake_deadline_within:\nskills:\ncolor: #22c55e\n---\n# Agent: A\n`;
const PAUSED = '# Wake a\nStatus: Paused\nPaused From: Completed\nLast Run: 2026-11-17T07:00:00.000Z\nAgent: a\nAgent Wake: a\nSchedule: daily 07:00\nCatch Up: no\n';

async function seed({ starter, wired = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-now-route-'));
  const tasksDir = path.join(root, 'TASKS');
  fs.mkdirSync(path.join(tasksDir, 'AGENTS'), { recursive: true });
  for (const d of ['AGENTS/a', 'AGENTS/b', 'MEMORY/locks', 'CONFIG']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, 'AGENTS', 'a', 'agent.md'), AGENT);
  fs.writeFileSync(path.join(root, 'AGENTS', 'b', 'agent.md'), AGENT);
  fs.writeFileSync(path.join(tasksDir, 'AGENTS', 'agent-a-schedule.md'), PAUSED);
  const started = [];
  const reloaded = [];
  const spawned = [];
  const startWakeRun = starter ?? ((taskName, handlers) => { started.push({ taskName, ...handlers }); });
  const app = express();
  app.use(express.json());
  app.use('/api/agents', agentsRouter(path.join(root, 'AGENTS'), {
    homedir: root, configDir: path.join(root, 'CONFIG'), memoryDir: path.join(root, 'MEMORY'), projectRoot: root, skillsDirs: [],
    tasksDir, onWakeChanged: async (names) => { reloaded.push(...names); },
    ...(wired ? { startWakeRun } : {}),
  }));
  app.use('/api/tasks', tasksRouter(tasksDir, path.join(root, 'CONFIG'), null, {
    taskChanges: new EventEmitter(), spawnForTask: (name) => { spawned.push(name); },
  }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  const call = async (method, p) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api${p}`, { method });
    return { status: r.status, body: await r.json() };
  };
  const file = (n) => path.join(tasksDir, 'AGENTS', n);
  return {
    call, started, reloaded, spawned, read: (n) => fs.readFileSync(file(n), 'utf8'), exists: (n) => fs.existsSync(file(n)),
    write: (n, text) => fs.writeFileSync(file(n), text),
    lock: (n, pid) => fs.writeFileSync(path.join(root, 'MEMORY', 'locks', `${n}.lock`), `${pid}:${Date.now()}`),
  };
}

test('run-now on a PAUSED agent: 202, the starter gets the one-off task (Queued), the paused task is untouched', async () => {
  const s = await seed();
  const r = await s.call('POST', '/agents/a/wake/run-now');
  assert.equal(r.status, 202);
  assert.deepEqual(r.body, { started: true, task: 'AGENTS/run-now-a.md' });
  assert.deepEqual(s.started.map((x) => x.taskName), ['AGENTS/run-now-a.md']);
  assert.equal(s.read('agent-a-schedule.md'), PAUSED);
  assert.equal(parseTaskField(s.read('run-now-a.md'), 'Agent Wake'), 'a');
  assert.equal(parseTaskField(s.read('run-now-a.md'), 'Status'), 'Queued');
  // Nothing about the scheduled tasks changed, so the scheduler is not told to reload anything.
  assert.deepEqual(s.reloaded, []);
  assert.deepEqual((await s.call('GET', '/agents/wake-state')).body.map((w) => [w.slug, w.state]), [['a', 'paused']]);
});

test('run-now-state reports the queued run as active; a second run-now is 409', async () => {
  const s = await seed();
  assert.deepEqual((await s.call('GET', '/agents/run-now-state')).body, []);
  await s.call('POST', '/agents/a/wake/run-now');
  assert.deepEqual((await s.call('GET', '/agents/run-now-state')).body, [{ slug: 'a', status: 'Queued', active: true }]);
  const again = await s.call('POST', '/agents/a/wake/run-now');
  assert.equal(again.status, 409);
  assert.equal(s.started.length, 1);
});

test('H1: two requests at the same moment start ONE supervisor', async () => {
  const s = await seed();
  const both = await Promise.all([s.call('POST', '/agents/a/wake/run-now'), s.call('POST', '/agents/a/wake/run-now')]);
  assert.deepEqual(both.map((r) => r.status).sort(), [202, 409]);
  assert.equal(s.started.length, 1);
});

test('the supervisor exits without taking the task: it is cancelled, never left to be run later', async () => {
  const s = await seed();
  await s.call('POST', '/agents/a/wake/run-now');
  await s.started[0].onClose(0);
  assert.equal(parseTaskField(s.read('run-now-a.md'), 'Status'), 'Cancelled');
  assert.deepEqual((await s.call('GET', '/agents/run-now-state')).body, [{ slug: 'a', status: 'Cancelled', active: false }]);
});

test('H2: the supervisor died mid-run (In Progress, no live lock): the exit handler cancels it and the card stops saying running', async () => {
  const s = await seed();
  await s.call('POST', '/agents/a/wake/run-now');
  s.write('run-now-a.md', s.read('run-now-a.md').replace('Status: Queued', 'Status: In Progress'));
  // Even before the exit is seen, a run with no live lock is not reported as running.
  assert.deepEqual((await s.call('GET', '/agents/run-now-state')).body, [{ slug: 'a', status: 'In Progress', active: false }]);
  await s.started[0].onClose(1);
  assert.equal(parseTaskField(s.read('run-now-a.md'), 'Status'), 'Cancelled');
  // And Run now works again.
  assert.equal((await s.call('POST', '/agents/a/wake/run-now')).status, 202);
});

test('a run under a live lock is active, blocks a second Run now, and its exit handler leaves it alone', async () => {
  const s = await seed();
  await s.call('POST', '/agents/a/wake/run-now');
  const running = s.read('run-now-a.md').replace('Status: Queued', 'Status: In Progress');
  s.write('run-now-a.md', running);
  s.lock('run-now-a.md', process.pid);
  assert.deepEqual((await s.call('GET', '/agents/run-now-state')).body, [{ slug: 'a', status: 'In Progress', active: true }]);
  assert.equal((await s.call('POST', '/agents/a/wake/run-now')).status, 409);
  await s.started[0].onClose(0);
  assert.equal(s.read('run-now-a.md'), running);
});

test('the supervisor ran it: the exit handler leaves the finished task alone', async () => {
  const s = await seed();
  await s.call('POST', '/agents/a/wake/run-now');
  const done = s.read('run-now-a.md').replace('Status: Queued', 'Status: Completed');
  s.write('run-now-a.md', done);
  await s.started[0].onClose(0);
  assert.equal(s.read('run-now-a.md'), done);
});

test('a starter that throws: 500 and the task is cancelled', async () => {
  const s = await seed({ starter: () => { throw new Error('spawn ENOENT'); } });
  const r = await s.call('POST', '/agents/a/wake/run-now');
  assert.equal(r.status, 500);
  assert.match(r.body.error, /spawn ENOENT/);
  assert.equal(parseTaskField(s.read('run-now-a.md'), 'Status'), 'Cancelled');
});

test('M1: 409 while a scheduled wake-up of the agent is In Progress', async () => {
  const s = await seed();
  s.write('agent-a-schedule.md', PAUSED.replace('Status: Paused\nPaused From: Completed', 'Status: In Progress'));
  const r = await s.call('POST', '/agents/a/wake/run-now');
  assert.equal(r.status, 409);
  assert.match(r.body.error, /scheduled wake-up .* is running/);
  assert.equal(s.started.length, 0);
});

test('an agent with no wake-ups is 409, an unknown one 404; nothing is started', async () => {
  const s = await seed();
  assert.equal((await s.call('POST', '/agents/b/wake/run-now')).status, 409);
  assert.equal((await s.call('POST', '/agents/nobody/wake/run-now')).status, 404);
  assert.equal(s.started.length, 0);
  assert.equal(s.exists('run-now-b.md'), false);
});

test('not wired (no startWakeRun): 501 and nothing is written', async () => {
  const s = await seed({ wired: false });
  assert.equal((await s.call('POST', '/agents/a/wake/run-now')).status, 501);
  assert.equal(s.exists('run-now-a.md'), false);
});

test('H2: the Tasks page cannot run or resume a Run now task -- 409, file untouched, nothing spawned', async () => {
  const s = await seed();
  await s.call('POST', '/agents/a/wake/run-now');
  for (const status of ['Queued', 'Completed', 'Cancelled', 'Paused']) {
    const text = s.read('run-now-a.md').replace(/^Status: .*$/m, `Status: ${status}`);
    s.write('run-now-a.md', text);
    for (const action of ['run', 'resume']) {
      const r = await s.call('POST', `/tasks/by-name/AGENTS/run-now-a.md/${action}`);
      assert.equal(r.status, 409, `${action} from ${status}`);
      assert.match(r.body.error, /Run now/);
      assert.equal(s.read('run-now-a.md'), text);
    }
  }
  assert.deepEqual(s.spawned, []);
  // An ordinary task still runs from the Tasks page.
  s.write('plain.md', '# Plain\nStatus: Completed\n\nbody\n');
  assert.equal((await s.call('POST', '/tasks/by-name/AGENTS/plain.md/run')).status, 200);
  assert.deepEqual(s.spawned, ['AGENTS/plain.md']);
});
