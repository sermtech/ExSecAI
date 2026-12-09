// "Run now" for an agent (scripts/core/agent-run-now.js): ONE wake run, started by the owner.
// It is its own one-off task file, TASKS/AGENTS/run-now-<slug>.md, born `Status: Queued` -- a
// status only `supervisor --task=` accepts, so no sweep ever runs it -- and never a scheduled
// wake task flipped to Pending: pause state, Paused From, Status and Last Run of the scheduled
// tasks are left byte for byte. Every root is a temp dir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareRunNow, settleRunNow, runNowStates, RunNowError } from '../scripts/core/agent-run-now.js';
import {
  runNowFileName, runNowTaskText, isRunNowTask, runNowQueuedFresh, cancelRunNowContent, wakeKind, wakeTasksFor,
  WAKE_FILE_RE, RUN_NOW_STATUS, RUN_NOW_QUEUE_STALE_MS,
} from '../scripts/core/agent-wake.js';
import { wakeState, listWakeTasks } from '../scripts/core/agent-wake-pause.js';
import { isBatchEligiblePending, shouldRunRecurring } from '../scripts/core/task-eligibility.js';
import { parseTaskField } from '../scripts/core/parse-task.js';

const AGENT = (budget = 5) => `---\ndescription: d\nkind: owner\nprivate: false\nbudget_runs_per_week: ${budget}\nwake_schedule: daily 07:00\nwake_email:\nwake_email_account:\nwake_deadline_within:\nskills:\ncolor: #22c55e\n---\n# Agent: A\n`;
const wake = (slug, status, extra = '') => `# Wake ${slug}\nStatus: ${status}\nAgent: ${slug}\nAgent Wake: ${slug}\n${extra}Schedule: daily 07:00\nCatch Up: no\n\nbody\n`;
const NOW = new Date('2026-11-18T10:00:00Z');
const runNow = (slug, status, at = NOW) => runNowTaskText(slug, at).replace(`Status: ${RUN_NOW_STATUS}`, `Status: ${status}`);

function seed({ tasks = {}, packs = { a: AGENT() }, index = {}, locks = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-now-'));
  const tasksDir = path.join(root, 'TASKS');
  const agentsDir = path.join(root, 'AGENTS');
  const memoryDir = path.join(root, 'MEMORY');
  fs.mkdirSync(path.join(tasksDir, 'AGENTS'), { recursive: true });
  fs.mkdirSync(path.join(memoryDir, 'locks'), { recursive: true });
  for (const [n, t] of Object.entries(tasks)) fs.writeFileSync(path.join(tasksDir, 'AGENTS', n), t);
  for (const [n, pid] of Object.entries(locks)) fs.writeFileSync(path.join(memoryDir, 'locks', `${n}.lock`), `${pid}:${Date.now()}`);
  for (const [slug, text] of Object.entries(packs)) {
    fs.mkdirSync(path.join(agentsDir, slug, 'runs'), { recursive: true });
    fs.writeFileSync(path.join(agentsDir, slug, 'agent.md'), text);
    if (index[slug]) fs.writeFileSync(path.join(agentsDir, slug, 'runs', 'INDEX.md'), index[slug]);
  }
  const file = (n) => path.join(tasksDir, 'AGENTS', n);
  const o = { tasksDir, agentsDir, memoryDir };
  return { ...o, file, read: (n) => fs.readFileSync(file(n), 'utf8'), exists: (n) => fs.existsSync(file(n)), prepare: (slug, now = NOW) => prepareRunNow({ ...o, slug, now }) };
}
/** A PID that is certainly not running. */
const DEAD_PID = 2 ** 22 + 12345;

test('the one-off task: Queued (never batch-eligible), a wake task by header, kind manual, not a generated wake file', () => {
  const text = runNowTaskText('a', NOW);
  assert.equal(RUN_NOW_STATUS, 'Queued');
  assert.equal(parseTaskField(text, 'Status'), 'Queued');
  assert.equal(parseTaskField(text, 'Queued At'), NOW.toISOString());
  assert.equal(parseTaskField(text, 'Agent'), 'a');
  assert.equal(parseTaskField(text, 'Agent Wake'), 'a');
  assert.equal(parseTaskField(text, 'Schedule'), null);
  assert.equal(parseTaskField(text, 'Trigger'), null);
  assert.equal(wakeKind(text), 'manual');
  assert.equal(isRunNowTask(text), true);
  // No sweep picks it up, and nothing re-arms it.
  assert.equal(isBatchEligiblePending(text), false);
  assert.equal(shouldRunRecurring(text, NOW).eligible, false);
  assert.equal(runNowFileName('a'), 'run-now-a.md');
  // The sync removes, and pause/play touch, only names matching WAKE_FILE_RE: this one must not.
  assert.equal(WAKE_FILE_RE.test(runNowFileName('a')), false);
  // Same instructions as a scheduled wake (steps 1-5), so the answer, SILENT and ASK rules are the same.
  const scheduled = wakeTasksFor('a', { wake_schedule: 'daily 07:00' })[0].text;
  const steps = (t) => t.split('\n').filter((l) => /^[1-5]\. /.test(l));
  assert.equal(steps(text).length, 5);
  assert.deepEqual(steps(text), steps(scheduled));
  assert.equal(wakeKind(scheduled), 'schedule');
  assert.equal(isRunNowTask(scheduled), false);
});

test('a queued task is fresh for RUN_NOW_QUEUE_STALE_MS, then stale; no Queued At is stale', () => {
  const text = runNowTaskText('a', NOW);
  assert.equal(runNowQueuedFresh(text, new Date(NOW.getTime() + RUN_NOW_QUEUE_STALE_MS - 1)), true);
  assert.equal(runNowQueuedFresh(text, new Date(NOW.getTime() + RUN_NOW_QUEUE_STALE_MS)), false);
  assert.equal(runNowQueuedFresh(text.replace(/^Queued At:.*\n/m, ''), NOW), false);
  assert.equal(runNowQueuedFresh(runNow('a', 'Completed'), NOW), false);
});

test('cancelRunNowContent: Cancelled with one Failure Reason line', () => {
  const once = cancelRunNowContent(runNowTaskText('a', NOW), 'x');
  assert.equal(parseTaskField(once, 'Status'), 'Cancelled');
  const twice = cancelRunNowContent(once, 'y');
  assert.deepEqual(twice.match(/^Failure Reason:.*$/gm), ['Failure Reason: Run now did not run: y']);
});

test('prepareRunNow writes the one-off task Queued and leaves a PAUSED agent paused, byte for byte', async () => {
  const paused = wake('a', 'Paused', 'Paused From: Completed\nLast Run: 2026-11-17T07:00:00.000Z\n');
  const s = seed({ tasks: { 'agent-a-schedule.md': paused } });
  const r = await s.prepare('a');
  assert.equal(r.taskName, 'AGENTS/run-now-a.md');
  assert.equal(s.read('run-now-a.md'), runNowTaskText('a', NOW));
  assert.equal(s.read('agent-a-schedule.md'), paused);
  // Pause state does not see the one-off task.
  assert.deepEqual((await wakeState(s.tasksDir)).map((w) => [w.slug, w.state, w.tasks.length]), [['a', 'paused', 1]]);
  assert.equal((await listWakeTasks(s.tasksDir)).get('a').length, 1);
});

test('H1: two Run now requests at once start ONE run -- the second is refused (409)', async () => {
  const s = seed({ tasks: { 'agent-a-schedule.md': wake('a', 'Completed') } });
  const results = await Promise.allSettled([s.prepare('a'), s.prepare('a'), s.prepare('a')]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected', 'rejected']);
  for (const r of results.filter((x) => x.status === 'rejected')) {
    assert.ok(r.reason instanceof RunNowError && r.reason.status === 409 && /already/.test(r.reason.message));
  }
  // Another agent is not held up by this one's queue.
  const t = seed({ tasks: { 'agent-a-schedule.md': wake('a', 'Completed'), 'agent-b-schedule.md': wake('b', 'Completed') }, packs: { a: AGENT(), b: AGENT() } });
  assert.deepEqual((await Promise.allSettled([t.prepare('a'), t.prepare('b')])).map((r) => r.status), ['fulfilled', 'fulfilled']);
});

test('M1: refused (409) while one of the agent\'s scheduled wake-ups is In Progress', async () => {
  const s = seed({ tasks: { 'agent-a-schedule-1.md': wake('a', 'Completed'), 'agent-a-schedule-2.md': wake('a', 'In Progress') } });
  await assert.rejects(s.prepare('a'), (e) => e.status === 409 && /scheduled wake-up .*agent-a-schedule-2\.md.* is running/.test(e.message));
  assert.equal(s.exists('run-now-a.md'), false);
});

test('an agent with no wake tasks is refused (409) and nothing is written', async () => {
  const s = seed({ packs: { a: AGENT(), b: AGENT(0) } });
  await assert.rejects(s.prepare('b'), (e) => e instanceof RunNowError && e.status === 409 && /no wake-ups/.test(e.message));
  assert.equal(s.exists('run-now-b.md'), false);
});

test('an unknown agent is 404; a slug that is not a pack name is 400', async () => {
  const s = seed({ tasks: { 'agent-gone-schedule.md': wake('gone', 'Completed') } });
  await assert.rejects(s.prepare('gone'), (e) => e.status === 404);
  await assert.rejects(s.prepare('../x'), (e) => e.status === 400);
  assert.equal(s.exists('run-now-gone.md'), false);
});

test('a run freshly queued, or running under a live lock, is refused (409) and the file is untouched', async () => {
  const cases = [
    [runNow('a', 'Queued'), {}],
    [runNow('a', 'In Progress'), { 'run-now-a.md': process.pid }],
  ];
  for (const [existing, locks] of cases) {
    const s = seed({ tasks: { 'agent-a-schedule.md': wake('a', 'Completed'), 'run-now-a.md': existing }, locks });
    await assert.rejects(s.prepare('a'), (e) => e.status === 409 && /already/.test(e.message));
    assert.equal(s.read('run-now-a.md'), existing);
  }
});

test('H2: a dead run does not block forever -- a stale Queued, an In Progress with no lock or a dead lock PID, are replaced', async () => {
  const later = new Date(NOW.getTime() + RUN_NOW_QUEUE_STALE_MS);
  const cases = [
    [runNow('a', 'Queued'), {}, later],
    [runNow('a', 'In Progress'), {}, NOW],
    [runNow('a', 'In Progress'), { 'run-now-a.md': DEAD_PID }, NOW],
    [runNow('a', 'Pending'), {}, NOW], // never a legal state: replaced, not run
    [`${runNow('a', 'Failed')}\nFailure Reason: boom\n`, {}, NOW],
  ];
  for (const [existing, locks, now] of cases) {
    const s = seed({ tasks: { 'agent-a-schedule.md': wake('a', 'Completed'), 'run-now-a.md': existing }, locks });
    await s.prepare('a', now);
    assert.equal(s.read('run-now-a.md'), runNowTaskText('a', now));
  }
});

test('over the weekly budget it is refused (409) before anything is written', async () => {
  const index = '- 2026-11-16T07:00:00.000Z | schedule | Completed | SILENT\n- 2026-11-17T07:00:00.000Z | schedule | skipped: budget | over\n- 2026-11-17T08:00:00.000Z | manual | Completed | x\n';
  const s = seed({ tasks: { 'agent-a-schedule.md': wake('a', 'Completed') }, packs: { a: AGENT(2) }, index: { a: index } });
  await assert.rejects(s.prepare('a'), (e) => e.status === 409 && /2\/2/.test(e.message));
  assert.equal(s.exists('run-now-a.md'), false);
});

test('settleRunNow: a task the supervisor never took (still Queued, or a stray Pending) is cancelled', async () => {
  for (const status of ['Queued', 'Pending']) {
    const s = seed({ tasks: { 'run-now-a.md': runNow('a', status) } });
    assert.equal(await settleRunNow(s, 'a', 'supervisor exited with code 1'), true);
    const text = s.read('run-now-a.md');
    assert.equal(parseTaskField(text, 'Status'), 'Cancelled');
    assert.match(text, /^Failure Reason: Run now did not run: supervisor exited with code 1$/m);
  }
});

test('settleRunNow: the supervisor is gone, so an In Progress task with no live lock died -- cancelled; with a live lock it is left', async () => {
  const dead = seed({ tasks: { 'run-now-a.md': runNow('a', 'In Progress') }, locks: { 'run-now-a.md': DEAD_PID } });
  assert.equal(await settleRunNow(dead, 'a', 'x'), true);
  assert.equal(parseTaskField(dead.read('run-now-a.md'), 'Status'), 'Cancelled');
  const live = seed({ tasks: { 'run-now-a.md': runNow('a', 'In Progress') }, locks: { 'run-now-a.md': process.pid } });
  assert.equal(await settleRunNow(live, 'a', 'x'), false);
  assert.equal(live.read('run-now-a.md'), runNow('a', 'In Progress'));
});

test('settleRunNow leaves a task that finished alone; no file is a no-op', async () => {
  for (const status of ['Completed', 'Failed', 'Cancelled']) {
    const text = runNow('a', status);
    const s = seed({ tasks: { 'run-now-a.md': text } });
    assert.equal(await settleRunNow(s, 'a', 'x'), false);
    assert.equal(s.read('run-now-a.md'), text);
  }
  assert.equal(await settleRunNow(seed(), 'a', 'x'), false);
});

test('runNowStates: status by slug, and `active` only for a run that can still happen', async () => {
  const s = seed({
    tasks: {
      'run-now-a.md': runNow('a', 'In Progress'),
      'run-now-b.md': runNow('b', 'Completed'),
      'run-now-c.md': runNow('c', 'Queued'),
      'run-now-d.md': runNow('d', 'In Progress'), // no lock: the run died
      'run-now-e.md': runNow('e', 'Queued', new Date(NOW.getTime() - RUN_NOW_QUEUE_STALE_MS)), // stale
      'run-now-x.md': '# hand written\nStatus: Pending\n', // no Agent Wake header: not ours
    },
    locks: { 'run-now-a.md': process.pid },
  });
  assert.deepEqual(await runNowStates({ tasksDir: s.tasksDir, memoryDir: s.memoryDir, now: NOW }), [
    { slug: 'a', status: 'In Progress', active: true },
    { slug: 'b', status: 'Completed', active: false },
    { slug: 'c', status: 'Queued', active: true },
    { slug: 'd', status: 'In Progress', active: false },
    { slug: 'e', status: 'Queued', active: false },
  ]);
  assert.deepEqual(await runNowStates({ tasksDir: path.join(s.tasksDir, 'none'), memoryDir: s.memoryDir, now: NOW }), []);
});
