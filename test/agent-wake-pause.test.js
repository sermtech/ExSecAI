// Pausing and resuming an agent's wake-ups (scripts/core/agent-wake-pause.js).
// Play restores the status recorded in `Paused From`, never `Pending` (a bare supervisor sweep
// would run a Pending task at once), and owes no slot missed while paused. The real sweep after a
// Play is in test/agent-wake-born-idle.test.js. Every root is a temp dir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pauseWake, playWake, wakeState, resumedContent } from '../scripts/core/agent-wake-pause.js';
import { isBatchEligiblePending, shouldRunRecurring } from '../scripts/core/task-eligibility.js';
import { parseTaskField } from '../scripts/core/parse-task.js';
import { lastRunOf } from '../scripts/core/agent-wake.js';

function makeTasks(files) {
  const tasksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-pause-'));
  const dir = path.join(tasksDir, 'AGENTS');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return { tasksDir, read: (name) => fs.readFileSync(path.join(dir, name), 'utf8') };
}
const task = (slug, status, extra = '') => `# Wake ${slug}\nStatus: ${status}\nAgent: ${slug}\nAgent Wake: ${slug}\n${extra}Schedule: daily 07:00\n\nbody\n`;

test('wakeState groups by Agent Wake and reports paused, running and mixed', async () => {
  const t = makeTasks({
    'agent-a-schedule.md': task('a', 'Paused', 'Paused From: Completed\n'),
    'agent-b-schedule-1.md': task('b', 'Completed'),
    'agent-b-schedule-2.md': task('b', 'Paused', 'Paused From: Pending\n'),
    'agent-c-schedule.md': task('c', 'Pending'),
    'agent-mine.md': '# mine\nStatus: Pending\n', // no Agent Wake header: not a wake task
  });
  const state = await wakeState(t.tasksDir);
  assert.deepEqual(state.map((s) => [s.slug, s.state]), [['a', 'paused'], ['b', 'mixed'], ['c', 'running']]);
  assert.deepEqual(state[1].tasks, [
    { name: 'AGENTS/agent-b-schedule-1.md', status: 'Completed' },
    { name: 'AGENTS/agent-b-schedule-2.md', status: 'Paused' },
  ]);
});

test('pause records Paused From and play restores it (Completed stays Completed, Pending becomes Completed)', async () => {
  const t = makeTasks({
    'agent-a-schedule-1.md': task('a', 'Completed', 'Last Run: 2026-11-16T07:00:00.000Z\n'),
    'agent-a-schedule-2.md': task('a', 'Pending'),
    'agent-a-email.md': task('a', 'Failed'),
  });
  const p = await pauseWake(t.tasksDir, 'a');
  assert.equal(p.changed.length, 3);
  assert.equal(parseTaskField(t.read('agent-a-schedule-1.md'), 'Status'), 'Paused');
  assert.equal(parseTaskField(t.read('agent-a-schedule-1.md'), 'Paused From'), 'Completed');
  assert.equal(parseTaskField(t.read('agent-a-schedule-1.md'), 'Last Run'), '2026-11-16T07:00:00.000Z');
  assert.equal((await wakeState(t.tasksDir))[0].state, 'paused');

  const q = await playWake(t.tasksDir, 'a');
  assert.equal(q.changed.length, 3);
  const back = ['agent-a-schedule-1.md', 'agent-a-schedule-2.md', 'agent-a-email.md']
    .map((f) => parseTaskField(t.read(f), 'Status'));
  assert.deepEqual(back, ['Completed', 'Completed', 'Failed']);
  assert.ok(!/Paused From/.test(t.read('agent-a-schedule-1.md')), 'the field is removed');
  assert.equal((await wakeState(t.tasksDir))[0].state, 'running');
});

test('pause keeps an existing Paused From and touches nothing else', async () => {
  const t = makeTasks({
    'agent-a-schedule-1.md': task('a', 'Paused', 'Paused From: Completed\n'),
    'agent-a-schedule-2.md': task('a', 'Pending'),
    'agent-b-schedule.md': task('b', 'Pending'),
  });
  const otherBefore = t.read('agent-b-schedule.md');
  const p = await pauseWake(t.tasksDir, 'a');
  assert.deepEqual(p.changed, ['AGENTS/agent-a-schedule-2.md']);
  assert.equal(parseTaskField(t.read('agent-a-schedule-1.md'), 'Paused From'), 'Completed');
  assert.equal(t.read('agent-b-schedule.md'), otherBefore);
});

test('a running task is skipped and reported, and play skips tasks that are not paused', async () => {
  const t = makeTasks({
    'agent-a-schedule-1.md': task('a', 'In Progress'),
    'agent-a-schedule-2.md': task('a', 'Completed'),
  });
  const running = t.read('agent-a-schedule-1.md');
  const p = await pauseWake(t.tasksDir, 'a');
  assert.deepEqual(p.skipped, [{ name: 'AGENTS/agent-a-schedule-1.md', reason: 'running now' }]);
  assert.deepEqual(p.changed, ['AGENTS/agent-a-schedule-2.md']);
  assert.equal(t.read('agent-a-schedule-1.md'), running);
  assert.equal((await wakeState(t.tasksDir))[0].state, 'mixed');
  const q = await playWake(t.tasksDir, 'a');
  assert.deepEqual(q.changed, ['AGENTS/agent-a-schedule-2.md']);
  assert.equal(t.read('agent-a-schedule-1.md'), running);
});

test('play with a Paused task that has no Paused From fails naming it and writes nothing', async () => {
  const t = makeTasks({
    'agent-a-schedule-1.md': task('a', 'Paused', 'Paused From: Completed\n'),
    'agent-a-schedule-2.md': task('a', 'Paused'),
  });
  const before = [t.read('agent-a-schedule-1.md'), t.read('agent-a-schedule-2.md')];
  await assert.rejects(() => playWake(t.tasksDir, 'a'), (e) => {
    assert.equal(e.status, 409);
    assert.match(e.message, /AGENTS\/agent-a-schedule-2\.md/);
    assert.doesNotMatch(e.message, /schedule-1/);
    return true;
  });
  assert.deepEqual([t.read('agent-a-schedule-1.md'), t.read('agent-a-schedule-2.md')], before);
});

test('an unknown slug is a 404 error for pause and play', async () => {
  const t = makeTasks({ 'agent-a-schedule.md': task('a', 'Pending') });
  for (const fn of [pauseWake, playWake]) {
    await assert.rejects(() => fn(t.tasksDir, 'nope'), (e) => e.status === 404 && /nope/.test(e.message));
  }
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-pause-empty-'));
  assert.deepEqual(await wakeState(empty), []);
  await assert.rejects(() => pauseWake(empty, 'a'), (e) => e.status === 404);
});

test('without a slug, pause and play act on every agent; play checks all before writing any', async () => {
  const t = makeTasks({
    'agent-a-schedule.md': task('a', 'Completed'),
    'agent-b-schedule.md': task('b', 'Pending'),
  });
  assert.equal((await pauseWake(t.tasksDir)).changed.length, 2);
  assert.deepEqual((await wakeState(t.tasksDir)).map((s) => s.state), ['paused', 'paused']);
  // b loses its record: play-all must refuse and leave a paused too
  fs.writeFileSync(path.join(t.tasksDir, 'AGENTS', 'agent-b-schedule.md'), task('b', 'Paused'));
  await assert.rejects(() => playWake(t.tasksDir), (e) => e.status === 409 && /agent-b-schedule/.test(e.message));
  assert.equal(parseTaskField(t.read('agent-a-schedule.md'), 'Status'), 'Paused');
});

// --- Play never makes a run (resumedContent) ---

const NOON = new Date(2026, 10, 18, 12, 0, 0); // local: after today's 07:00 slot
const iso = (y, m, d, h) => new Date(y, m, d, h, 0, 0).toISOString();
const paused = (from, extra = '', schedule = 'Schedule: daily 07:00\n') =>
  `# Wake a\nStatus: Paused\nPaused From: ${from}\n${extra}Agent: a\nAgent Wake: a\n${schedule}\nbody\n`;
/** Would a bare supervisor sweep at `now` run this task? (the two rules of supervisor.js#getPendingTasks) */
const sweepRuns = (text, now) => isBatchEligiblePending(text) || shouldRunRecurring(text, now).eligible;

test('Play of Paused From Pending resumes idle and armed from now, never Pending: no sweep runs it', () => {
  const out = resumedContent(paused('Pending'), 'Pending', NOON);
  assert.equal(parseTaskField(out, 'Status'), 'Completed');
  assert.equal(parseTaskField(out, 'Last Run'), NOON.toISOString());
  assert.equal(parseTaskField(out, 'Paused From'), null);
  assert.equal(sweepRuns(out, NOON), false);
  assert.equal(sweepRuns(out, new Date(2026, 10, 18, 23, 0, 0)), false);
  assert.equal(sweepRuns(out, new Date(2026, 10, 19, 7, 0, 30)), true, 'its next slot is its first run');
  // what the old Play wrote: a task the sweep takes at once
  assert.equal(sweepRuns(paused('Pending').replace('Status: Paused', 'Status: Pending'), NOON), true);
});

test('Play does not owe a slot missed while paused, and keeps a Last Run that is not due', () => {
  // ran yesterday 07:00, paused, played today at noon: today's 07:00 slot passed while paused
  const missed = resumedContent(paused('Completed', `Last Run: ${iso(2026, 10, 17, 7)}\n`), 'Completed', NOON);
  assert.equal(parseTaskField(missed, 'Last Run'), NOON.toISOString());
  assert.equal(sweepRuns(missed, NOON), false);
  // ran today 07:00, paused and played before the next slot: nothing was missed, Last Run is kept
  const ran = iso(2026, 10, 18, 7);
  const kept = resumedContent(paused('Completed', `Last Run: ${ran}\n`), 'Completed', NOON);
  assert.equal(parseTaskField(kept, 'Last Run'), ran);
  assert.equal(parseTaskField(kept, 'Status'), 'Completed');
  // a Failed task keeps Failed (it re-arms on its next slot like any failed recurring task)
  const failed = resumedContent(paused('Failed', `Last Run: ${iso(2026, 10, 17, 7)}\n`), 'Failed', NOON);
  assert.deepEqual([parseTaskField(failed, 'Status'), parseTaskField(failed, 'Last Run')], ['Failed', NOON.toISOString()]);
  assert.equal(sweepRuns(failed, NOON), false);
});

test('Play of a mail wake-up (no Schedule): idle, an existing Last Run kept, a missing one stamped', () => {
  const mail = 'Trigger: email\nTrigger Account: a@b.com\nTrigger Match: from:x\nTrigger Poll: 5m\n';
  const ran = iso(2026, 0, 1, 7);
  const had = resumedContent(paused('Pending', `Last Run: ${ran}\n`, mail), 'Pending', NOON);
  assert.deepEqual([parseTaskField(had, 'Status'), parseTaskField(had, 'Last Run')], ['Completed', ran]);
  const none = resumedContent(paused('Pending', '', mail), 'Pending', NOON);
  assert.deepEqual([parseTaskField(none, 'Status'), parseTaskField(none, 'Last Run')], ['Completed', NOON.toISOString()]);
  assert.equal(sweepRuns(had, NOON) || sweepRuns(none, NOON), false);
});

test('playWake writes what resumedContent says, at the time it is given', async () => {
  const t = makeTasks({ 'agent-a-schedule.md': paused('Pending'), 'agent-a-email.md': paused('Completed', `Last Run: ${iso(2026, 10, 18, 7)}\n`) });
  const res = await playWake(t.tasksDir, 'a', NOON);
  assert.equal(res.changed.length, 2);
  assert.equal(t.read('agent-a-schedule.md'), resumedContent(paused('Pending'), 'Pending', NOON));
  assert.equal(parseTaskField(t.read('agent-a-email.md'), 'Last Run'), iso(2026, 10, 18, 7));
});

// --- the agent's real last run (runs/INDEX.md), not a task's Last Run field ---

test('lastRunOf: the last line of INDEX.md that is a run; skipped lines and other text are not runs', () => {
  assert.equal(lastRunOf(''), null);
  assert.equal(lastRunOf('# runs\n\nnotes\n'), null);
  assert.equal(lastRunOf('- 2026-11-18T07:00:01.000Z | schedule | skipped: budget | over budget_runs_per_week\n'), null);
  const index = [
    '- 2026-11-16T07:00:01.000Z | schedule | Completed | SILENT',
    '- 2026-11-17T09:30:00.000Z | manual | Failed | model error',
    '- 2026-11-18T07:00:01.000Z | schedule | skipped: budget | over budget_runs_per_week',
    '- not-a-date | schedule | Completed | x',
  ].join('\r\n');
  assert.deepEqual(lastRunOf(index), { at: '2026-11-17T09:30:00.000Z', kind: 'manual', status: 'Failed' });
});

test('wakeState with agentsDir: lastRun comes from AGENTS/<slug>/runs/INDEX.md; a born or played task says nothing', async () => {
  const t = makeTasks({
    'agent-a-schedule.md': task('a', 'Completed', 'Last Run: 2026-11-18T10:00:00.000Z\n'), // born idle: a creation time, not a run
    'agent-b-schedule.md': task('b', 'Completed', 'Last Run: 2026-11-18T10:00:00.000Z\n'),
  });
  const agentsDir = path.join(t.tasksDir, '..', 'AGENTS-' + path.basename(t.tasksDir));
  fs.mkdirSync(path.join(agentsDir, 'b', 'runs'), { recursive: true });
  fs.writeFileSync(path.join(agentsDir, 'b', 'runs', 'INDEX.md'), '- 2026-11-12T07:00:01.000Z | schedule | Completed | SILENT\n');
  const state = await wakeState(t.tasksDir, agentsDir);
  assert.deepEqual(state.map((s) => [s.slug, s.lastRun]), [
    ['a', null],
    ['b', { at: '2026-11-12T07:00:01.000Z', kind: 'schedule', status: 'Completed' }],
  ]);
});
