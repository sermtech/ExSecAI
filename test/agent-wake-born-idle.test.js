/**
 * A generated agent wake task is born IDLE (`Status: Completed` + `Last Run: <creation time>`,
 * core/agent-wake.js#WAKE_IDLE_STATUS, #wakeIdleContent): no sweep runs it, and only its own
 * mechanism fires it -- the scheduler at the next slot, the trigger daemon on new mail, the
 * scheduler's gate for a deadline. It used to be born `Pending`, which ANY supervisor sweep runs
 * at once: a new agent, a new wake entry or a restored pack made a paid run off schedule.
 *
 * The sweep tests run the REAL supervisor with no `--task=` (one bare sweep) on a temp data root,
 * PORT on a dead port. No model is ever called: the agent's weekly budget is already used, so a
 * wake task that IS picked ends in a `skipped: budget` line -- which is how a pick is detected.
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { wakeTasksFor, wakeIdleContent, WAKE_IDLE_STATUS } from '../scripts/core/agent-wake.js';
import { syncAgentWakeTasks } from '../scripts/core/agent-wake-sync.js';
import { pauseWake, playWake } from '../scripts/core/agent-wake-pause.js';
import { isBatchEligiblePending, shouldRunRecurring } from '../scripts/core/task-eligibility.js';
import { parseTaskField, updateFieldInContent } from '../scripts/core/parse-task.js';
import { createScheduler } from '../scripts/dashboard/server/lib/scheduler.js';
import { createTriggerDaemon } from '../scripts/dashboard/server/lib/trigger-daemon.js';
import { writePack } from './helpers/agent-pack-fixture.js';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = fs.readFileSync(path.join(CODE_ROOT, 'test/fixtures/agent-packs/studies-career/agent.md'), 'utf8').replace(/\r\n/g, '\n');
const SLUG = 'studies-career';
const FILES = {
  schedule: `agent-${SLUG}-schedule-1.md`, // daily 07:00
  weekly: `agent-${SLUG}-schedule-2.md`, // weekly sunday 18:00
  email: `agent-${SLUG}-email.md`,
  deadline: `agent-${SLUG}-deadline.md`, // daily 06:00 + Gate
};
const DEAD_PORT = '3999';

/** A temp data root holding the fixture pack (budget 1), its one run of this week already used. */
function makeRoot() {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-idle-'));
  const r = {
    dataRoot,
    agentsDir: path.join(dataRoot, 'AGENTS'),
    tasksDir: path.join(dataRoot, 'TASKS'),
    configDir: path.join(dataRoot, 'CONFIG'),
    memoryDir: path.join(dataRoot, 'MEMORY'),
  };
  for (const d of [r.agentsDir, r.tasksDir, r.configDir, r.memoryDir]) fs.mkdirSync(d, { recursive: true });
  writePack(r.agentsDir, SLUG, FIXTURE.replace('budget_runs_per_week: 10', 'budget_runs_per_week: 1'));
  const runs = path.join(r.agentsDir, SLUG, 'runs');
  fs.mkdirSync(runs, { recursive: true });
  fs.writeFileSync(path.join(runs, 'INDEX.md'), `- ${new Date().toISOString()} | schedule | Completed | SILENT\n`);
  const file = (name) => path.join(r.tasksDir, 'AGENTS', name);
  return {
    ...r, file,
    read: (name) => fs.readFileSync(file(name), 'utf8'),
    index: () => fs.readFileSync(path.join(runs, 'INDEX.md'), 'utf8').trim().split('\n'),
    all: () => Object.fromEntries(Object.values(FILES).map((f) => [f, fs.readFileSync(file(f), 'utf8')])),
  };
}

/** One bare sweep of the real supervisor (no --task=). */
function sweep(dataRoot) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx/esm', 'scripts/supervisor.js'], {
      cwd: CODE_ROOT, windowsHide: true, stdio: 'pipe',
      env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: DEAD_PORT },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, out }));
  });
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = 0;
  setImmediate(() => child.emit('spawn'));
  return child;
}
/** Let pending promise chains, setImmediate callbacks and real file I/O run (setTimeout and Date may be mocked). */
const settle = async (ms = 150) => {
  const t0 = process.hrtime.bigint();
  while (process.hrtime.bigint() - t0 < BigInt(ms) * 1000000n) await new Promise((r) => setImmediate(r));
};
/** Wait (real time, mock-proof) until `pred` holds. */
async function until(pred, ms = 5000) {
  const t0 = process.hrtime.bigint();
  while (!pred()) {
    if (process.hrtime.bigint() - t0 > BigInt(ms) * 1000000n) throw new Error('condition not reached');
    await new Promise((r) => setImmediate(r));
  }
}

// --- the born state ---

test('every generated wake task is born idle: not Pending, not batch-eligible, and with a Last Run not due before its next slot', () => {
  const now = new Date(2026, 10, 18, 10, 0, 0); // a Wednesday, 10:00 local
  const tasks = wakeTasksFor(SLUG, { kind: 'owner', wake_schedule: 'daily 07:00; weekly sunday 18:00', wake_email: 'from:(x.edu)', wake_email_account: 'a@b.com', wake_deadline_within: '3d' });
  assert.equal(tasks.length, 4);
  assert.equal(WAKE_IDLE_STATUS, 'Completed');
  for (const t of tasks) {
    assert.equal(parseTaskField(t.text, 'Status'), WAKE_IDLE_STATUS, t.fileName);
    assert.equal(isBatchEligiblePending(t.text), false, t.fileName);
    const born = wakeIdleContent(t.text, now.toISOString());
    assert.equal(parseTaskField(born, 'Status'), WAKE_IDLE_STATUS, t.fileName);
    assert.equal(parseTaskField(born, 'Last Run'), now.toISOString(), t.fileName);
    assert.equal(shouldRunRecurring(born, now).eligible, false, t.fileName);
    assert.equal(shouldRunRecurring(born, new Date(2026, 10, 18, 23, 0, 0)).eligible, false, `${t.fileName}: later the same day, before any slot`);
  }
  // the next morning: the daily schedule is due for a sweep, the others still are not
  const next = new Date(2026, 10, 19, 7, 0, 30);
  const due = tasks.filter((t) => shouldRunRecurring(wakeIdleContent(t.text, now.toISOString()), next).eligible).map((t) => t.fileName);
  assert.deepEqual(due, [`agent-${SLUG}-schedule-1.md`]);
});

test('sync stamps a new task with the creation time, and a new task of a paused agent is Paused From the idle status', async () => {
  const r = makeRoot();
  const now = new Date(2026, 10, 18, 10, 0, 0);
  await syncAgentWakeTasks({ ...r, now });
  for (const f of Object.values(FILES)) {
    assert.equal(parseTaskField(r.read(f), 'Status'), 'Completed', f);
    assert.equal(parseTaskField(r.read(f), 'Last Run'), now.toISOString(), f);
    assert.equal(parseTaskField(r.read(f), 'Paused From'), null, f);
  }
  // pause the agent, then give it a wake entry it did not have
  fs.rmSync(r.file(FILES.email));
  await pauseWake(r.tasksDir, SLUG);
  const later = new Date(2026, 10, 18, 11, 0, 0);
  const res = await syncAgentWakeTasks({ ...r, now: later });
  assert.deepEqual(res.written, [FILES.email]);
  const email = r.read(FILES.email);
  assert.deepEqual([parseTaskField(email, 'Status'), parseTaskField(email, 'Paused From'), parseTaskField(email, 'Last Run')],
    ['Paused', 'Completed', later.toISOString()]);
  // an existing task keeps its own fields: a third sync writes nothing
  const third = await syncAgentWakeTasks({ ...r, now: new Date(2026, 10, 18, 12, 0, 0) });
  assert.deepEqual([third.written, third.removed, third.drift], [[], [], []]);
});

// --- no sweep picks a fresh task; a sweep runs a schedule that is due ---

test('a bare supervisor sweep picks up NO freshly synced wake task (schedule, email, deadline), then runs only the schedule that came due', { timeout: 480000 }, async () => {
  const r = makeRoot();
  await syncAgentWakeTasks(r);
  const fresh = r.all();
  const first = await sweep(r.dataRoot);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /No pending tasks found\./, first.out);
  assert.doesNotMatch(first.out, /Re-armed|Wake budget used|--- Processing task/, first.out);
  assert.deepEqual(r.all(), fresh, 'no task file was touched');
  assert.equal(r.index().length, 1, 'no run and no skipped line: nothing was picked');

  // Two days later for every task: the daily 07:00 slot has passed, so a sweep fires that one.
  // The email task has no Schedule and the deadline task is gated: no sweep ever runs those.
  const old = new Date(Date.now() - 2 * 86400000).toISOString();
  for (const f of Object.values(FILES)) fs.writeFileSync(r.file(f), updateFieldInContent(r.read(f), 'Last Run', old));
  const untouched = r.all();
  const second = await sweep(r.dataRoot);
  assert.equal(second.code, 0, second.out);
  assert.match(second.out, new RegExp(`Re-armed AGENTS/${FILES.schedule}`), second.out);
  assert.match(second.out, /Wake budget used \(1\/1/, second.out);
  assert.doesNotMatch(second.out, new RegExp(`Re-armed AGENTS/(${FILES.email}|${FILES.deadline})`), second.out);
  assert.equal(r.read(FILES.email), untouched[FILES.email]);
  assert.equal(r.read(FILES.deadline), untouched[FILES.deadline]);
  const picked = r.index().filter((l) => /skipped: budget/.test(l)).length;
  const weeklyDue = /Re-armed AGENTS\/agent-studies-career-schedule-2\.md/.test(second.out); // true when a Sunday 18:00 fell in the two days
  assert.equal(picked, weeklyDue ? 2 : 1, second.out);
});

test('Play of a wake task that was paused while Pending (the old born state) leaves nothing a sweep runs', { timeout: 240000 }, async () => {
  const r = makeRoot();
  await syncAgentWakeTasks(r);
  // The state the old code left on disk: born Paused From Pending, never run (no Last Run) ...
  for (const f of Object.values(FILES)) {
    const legacy = updateFieldInContent(updateFieldInContent(r.read(f), 'Paused From', 'Pending'), 'Status', 'Paused')
      .replace(/^Last Run:.*\n/m, '');
    fs.writeFileSync(r.file(f), legacy);
  }
  // ... and one that ran long ago and was then paused: its slot was missed while paused.
  fs.writeFileSync(r.file(FILES.schedule), updateFieldInContent(
    updateFieldInContent(r.read(FILES.schedule), 'Paused From', 'Completed'), 'Last Run', '2026-01-01T07:00:00.000Z'));
  const res = await playWake(r.tasksDir, SLUG);
  assert.equal(res.changed.length, 4);
  for (const f of Object.values(FILES)) {
    assert.equal(parseTaskField(r.read(f), 'Status'), 'Completed', f);
    assert.equal(parseTaskField(r.read(f), 'Paused From'), null, f);
    assert.ok(Date.now() - Date.parse(parseTaskField(r.read(f), 'Last Run')) < 60000, `${f}: armed from the moment of Play`);
  }
  const played = r.all();
  const { code, out } = await sweep(r.dataRoot);
  assert.equal(code, 0, out);
  assert.match(out, /No pending tasks found\./, out);
  assert.doesNotMatch(out, /Re-armed|Wake budget used|--- Processing task/, out);
  assert.deepEqual(r.all(), played);
  assert.equal(r.index().length, 1);
});

// --- each mechanism fires its own task, at its own time ---

/** A scheduler on the temp root, its supervisor spawn and gate replaced. */
function schedulerOn(r, gate) {
  const spawns = [];
  const gateCalls = [];
  const scheduler = createScheduler(r.dataRoot, r.tasksDir, r.configDir, {
    spawnSupervisor: (name) => { spawns.push(name); return fakeChild(); },
    runGate: async (o) => { gateCalls.push(o.args); return gate(o); },
  });
  return { scheduler, spawns, gateCalls };
}

test('scheduler: a fresh schedule task does not fire when registered, and fires once at its next slot', async (t) => {
  const r = makeRoot();
  const born = new Date(2026, 10, 18, 10, 0, 0); // Wednesday 10:00 local
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: born });
  await syncAgentWakeTasks({ ...r, now: born });
  const s = schedulerOn(r, () => ({ code: 0, stdout: '\n', stderr: '' })); // the gate finds no deadline
  s.scheduler.start(); // registers all four; catch-up runs here
  try {
    await settle();
    assert.deepEqual(s.spawns, [], 'nothing fires at registration');
    assert.deepEqual(s.gateCalls, [], 'not even the gate runs: the deadline task is not overdue either');
    t.mock.timers.tick(20 * 3600 * 1000 + 59 * 60 * 1000); // Thursday 06:59
    await settle();
    assert.deepEqual(s.spawns, [], 'still before the 07:00 slot');
    assert.equal(parseTaskField(r.read(FILES.schedule), 'Status'), 'Completed');
    t.mock.timers.tick(2 * 60 * 1000); // Thursday 07:01
    await until(() => s.spawns.length > 0);
    await settle();
    assert.deepEqual(s.spawns, [`AGENTS/${FILES.schedule}`]);
    assert.equal(parseTaskField(r.read(FILES.schedule), 'Status'), 'Pending', 'what supervisor --task= accepts');
    assert.equal(new Date(parseTaskField(r.read(FILES.schedule), 'Last Run')).getHours(), 7);
    assert.equal(parseTaskField(r.read(FILES.weekly), 'Status'), 'Completed', 'the weekly task waits for Sunday');
  } finally {
    s.scheduler.stop();
  }
});

test('scheduler: a fresh deadline task runs its gate at the 06:00 slot and fires only when the gate says so', async (t) => {
  const r = makeRoot();
  const born = new Date(2026, 10, 18, 10, 0, 0);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: born });
  await syncAgentWakeTasks({ ...r, now: born });
  for (const f of [FILES.schedule, FILES.weekly, FILES.email]) fs.rmSync(r.file(f));
  let verdict = '\n'; // nothing due
  const s = schedulerOn(r, (o) => ({ code: 0, stdout: o.args.includes('--commit') ? '' : verdict, stderr: '' }));
  s.scheduler.start();
  try {
    await settle();
    assert.deepEqual([s.gateCalls.length, s.spawns], [0, []], 'no gate run and no fire at registration');
    t.mock.timers.tick(20 * 3600 * 1000 + 60 * 1000); // Thursday 06:01
    await until(() => s.gateCalls.length > 0);
    await settle();
    assert.equal(s.gateCalls.length, 1, 'the gate ran at the slot');
    assert.deepEqual(s.spawns, [], 'and found nothing: no fire');
    assert.equal(parseTaskField(r.read(FILES.deadline), 'Status'), 'Completed');
    verdict = JSON.stringify({ agent: SLUG, deadlines: [{ date: '2026-11-21', what: 'essay', daysLeft: 1 }] });
    t.mock.timers.tick(24 * 3600 * 1000); // Friday 06:01
    await until(() => s.spawns.length > 0);
    await settle();
    assert.deepEqual(s.spawns, [`AGENTS/${FILES.deadline}`]);
    assert.equal(parseTaskField(r.read(FILES.deadline), 'Status'), 'Pending');
  } finally {
    s.scheduler.stop();
  }
});

test('a sweep never runs a gated task, however overdue: only the scheduler runs its gate', () => {
  const [deadline] = wakeTasksFor(SLUG, { wake_deadline_within: '3d' });
  const overdue = wakeIdleContent(deadline.text, '2026-01-01T06:00:00.000Z');
  const r = shouldRunRecurring(overdue, new Date(2026, 10, 18, 10, 0, 0));
  assert.equal(r.eligible, false);
  assert.match(r.reason, /gate/i);
  // the same task without the Gate line is an ordinary due recurring task
  assert.equal(shouldRunRecurring(overdue.replace(/^Gate:.*\n/m, ''), new Date(2026, 10, 18, 10, 0, 0)).eligible, true);
});

test('trigger daemon: a fresh email task does not fire on the mail already there, and fires on new mail', async () => {
  const r = makeRoot();
  await syncAgentWakeTasks(r);
  const name = `AGENTS/${FILES.email}`;
  const box = { mail: [{ id: 'old-1' }], seq: 1 };
  const spawns = [];
  const daemon = createTriggerDaemon(r.dataRoot, r.tasksDir, r.configDir, {
    pollStoreSeq: async (_c, afterSeq) => ({ count: box.seq > afterSeq ? 1 : 0, maxSeq: box.seq }),
    pollEmailSource: async () => box.mail.slice(),
    spawnSupervisor: (n) => { spawns.push(n); return fakeChild(); },
  });
  daemon.start();
  try {
    await settle(); // priming: the existing mail is marked seen
    await daemon.pollNow(name);
    assert.deepEqual(spawns, [], 'armed, not fired');
    assert.equal(parseTaskField(r.read(FILES.email), 'Status'), 'Completed');
    box.mail.push({ id: 'new-2' });
    box.seq = 2;
    await daemon.pollNow(name);
    assert.deepEqual(spawns, [name]);
    assert.equal(parseTaskField(r.read(FILES.email), 'Status'), 'Pending', 'what supervisor --task= accepts');
    const event = JSON.parse(fs.readFileSync(path.join(r.tasksDir, 'AGENTS', FILES.email.replace('.md', '_output'), '_input', 'event.json'), 'utf8'));
    assert.deepEqual(event.messages.map((m) => m.id), ['new-2']);
  } finally {
    daemon.stop();
  }
});

// --- nothing else makes a wake task runnable ---

test('stuck-task recovery does not re-pend a wake-up whose supervisor died: Failed with the reason, and the sweep runs nothing', { timeout: 240000 }, async () => {
  const r = makeRoot();
  await syncAgentWakeTasks(r);
  // as a fire left it, then the supervisor died: In Progress, no lock
  for (const f of [FILES.schedule, FILES.email]) fs.writeFileSync(r.file(f), updateFieldInContent(r.read(f), 'Status', 'In Progress'));
  const { code, out } = await sweep(r.dataRoot);
  assert.equal(code, 0, out);
  assert.doesNotMatch(out, /Wake budget used|--- Processing task|Re-armed/, out);
  for (const f of [FILES.schedule, FILES.email]) {
    assert.equal(parseTaskField(r.read(f), 'Status'), 'Failed', f);
    assert.match(parseTaskField(r.read(f), 'Failure Reason'), /died/, f);
  }
  assert.equal(r.index().length, 1, 'no run and no skipped line: nothing was picked');
});

test('trigger daemon: an email wake task that is removed and created again is primed again, so mail from the gap does not fire', async () => {
  const r = makeRoot();
  await syncAgentWakeTasks(r);
  const name = `AGENTS/${FILES.email}`;
  const box = { mail: [{ id: 'old-1' }], seq: 1 };
  const spawns = [];
  const deps = {
    pollStoreSeq: async (_c, afterSeq) => ({ count: box.seq > afterSeq ? 1 : 0, maxSeq: box.seq }),
    pollEmailSource: async () => box.mail.slice(),
    spawnSupervisor: (n) => { spawns.push(n); return fakeChild(); },
  };
  const first = createTriggerDaemon(r.dataRoot, r.tasksDir, r.configDir, deps);
  first.start();
  await settle();
  await first.pollNow(name); // the daemon now remembers this task: seen ids and a lastPoll
  first.stop();
  // the owner removes wake_email, mail arrives, and later the owner adds wake_email back
  const agentMd = path.join(r.agentsDir, SLUG, 'agent.md');
  const withMail = fs.readFileSync(agentMd, 'utf8');
  fs.writeFileSync(agentMd, withMail.replace(/^wake_email: .*$/m, 'wake_email:').replace(/^wake_email_account: .*$/m, 'wake_email_account:'));
  assert.deepEqual((await syncAgentWakeTasks(r)).removed, [FILES.email]);
  box.mail.push({ id: 'gap-2' });
  box.seq = 2;
  fs.writeFileSync(agentMd, withMail);
  assert.deepEqual((await syncAgentWakeTasks(r)).written, [FILES.email]);
  const second = createTriggerDaemon(r.dataRoot, r.tasksDir, r.configDir, deps);
  second.start();
  try {
    await settle();
    await second.pollNow(name);
    assert.deepEqual(spawns, [], 'the mail of the gap was primed as seen, not fired');
    box.mail.push({ id: 'new-3' });
    box.seq = 3;
    await second.pollNow(name);
    assert.deepEqual(spawns, [name]);
  } finally {
    second.stop();
  }
});
