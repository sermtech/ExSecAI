// The wake-task sync (scripts/core/agent-wake-sync.js and its CLI scripts/agent-wake-sync.js):
// TASKS/AGENTS/agent-*.md must equal what wakeTasksFor generates from every valid pack.
// Every root here is a temp dir; the live data root is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { syncAgentWakeTasks } from '../scripts/core/agent-wake-sync.js';
import { wakeTasksFor, wakeIdleContent, runNowTaskText, RUN_NOW_QUEUE_STALE_MS } from '../scripts/core/agent-wake.js';
import { parseAgentFile } from '../scripts/core/agent-file.js';
import { parseTaskField, updateFieldInContent } from '../scripts/core/parse-task.js';
import { pauseWake, playWake } from '../scripts/core/agent-wake-pause.js';
import { scanTasks } from '../scripts/core/task-scanner.js';
import { triggerStatePath } from '../scripts/core/trigger-parser.js';
import { shouldRunRecurring } from '../scripts/core/task-eligibility.js';
import { agentText, writePack } from './helpers/agent-pack-fixture.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_TEXT = fs.readFileSync(path.join(ROOT, 'test/fixtures/agent-packs/studies-career/agent.md'), 'utf8');

function makeRoot() {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-sync-'));
  const dirs = {
    dataRoot,
    agentsDir: path.join(dataRoot, 'AGENTS'),
    tasksDir: path.join(dataRoot, 'TASKS'),
    configDir: path.join(dataRoot, 'CONFIG'),
    memoryDir: path.join(dataRoot, 'MEMORY'),
  };
  for (const d of [dirs.agentsDir, dirs.tasksDir, dirs.configDir, dirs.memoryDir]) fs.mkdirSync(d, { recursive: true });
  return dirs;
}
const wakeDir = (r) => path.join(r.tasksDir, 'AGENTS');
const wakeFiles = (r) => (fs.existsSync(wakeDir(r)) ? fs.readdirSync(wakeDir(r)).filter((f) => f.endsWith('.md')).sort() : []);
const readConfig = (r) => JSON.parse(fs.readFileSync(path.join(r.configDir, 'projects-config.json'), 'utf8'));
/** A valid agent.md with one schedule. */
const scheduled = (entry = 'daily 07:00') => agentText({ kind: 'specialist' })
  .replace('budget_runs_per_week: 0', 'budget_runs_per_week: 5')
  .replace('wake_schedule:', `wake_schedule: ${entry}`);

test('sync writes one arming task per wake entry and registers the AGENTS project', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'studies-career', FIXTURE_TEXT.replace(/\r\n/g, '\n'));
  const res = await syncAgentWakeTasks(r);
  assert.deepEqual(wakeFiles(r), [
    'agent-studies-career-deadline.md', 'agent-studies-career-email.md',
    'agent-studies-career-schedule-1.md', 'agent-studies-career-schedule-2.md',
  ]);
  assert.equal(res.written.length, 4);
  assert.equal(readConfig(r).AGENTS.enabled, true);
  // the scanner now sees them as tasks of the AGENTS project
  const tasks = scanTasks(r.tasksDir, r.configDir).filter((t) => t.project === 'AGENTS');
  assert.equal(tasks.length, 4);
});

test('sync text equals wakeTasksFor, armed from the sync time (the drift contract)', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'studies-career', FIXTURE_TEXT.replace(/\r\n/g, '\n'));
  const now = new Date('2026-11-18T15:00:00.000Z');
  await syncAgentWakeTasks({ ...r, now });
  for (const t of wakeTasksFor('studies-career', parseAgentFile(FIXTURE_TEXT).frontmatter)) {
    assert.equal(fs.readFileSync(path.join(wakeDir(r), t.fileName), 'utf8'), wakeIdleContent(t.text, now.toISOString()));
  }
});

test('sync is idempotent: a second run writes nothing and --check is clean', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled());
  await syncAgentWakeTasks(r);
  const file = path.join(wakeDir(r), 'agent-a-schedule.md');
  const before = fs.statSync(file).mtimeMs;
  const second = await syncAgentWakeTasks(r);
  assert.deepEqual([second.written, second.removed], [[], []]);
  assert.equal(fs.statSync(file).mtimeMs, before);
  const check = await syncAgentWakeTasks({ ...r, check: true });
  assert.deepEqual(check.drift, []);
});

test('sync removes a task whose wake entry is gone, and the tasks of a removed pack', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled('daily 07:00; weekly sunday 18:00'));
  writePack(r.agentsDir, 'b', scheduled());
  await syncAgentWakeTasks(r);
  assert.equal(wakeFiles(r).length, 3);
  writePack(r.agentsDir, 'a', scheduled('daily 07:00'));
  fs.rmSync(path.join(r.agentsDir, 'b'), { recursive: true });
  const res = await syncAgentWakeTasks(r);
  assert.deepEqual(wakeFiles(r), ['agent-a-schedule.md']);
  assert.equal(res.removed.length, 3); // a-schedule-1, a-schedule-2 (renamed to a-schedule), b-schedule
});

test('sync skips a broken pack, reports it, and leaves its tasks exactly as they are', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled());
  writePack(r.agentsDir, 'good', scheduled());
  await syncAgentWakeTasks(r);
  assert.deepEqual(wakeFiles(r), ['agent-a-schedule.md', 'agent-good-schedule.md']);
  const before = fs.readFileSync(path.join(wakeDir(r), 'agent-a-schedule.md'), 'utf8');
  writePack(r.agentsDir, 'a', scheduled('every blue moon'));
  const res = await syncAgentWakeTasks(r);
  assert.deepEqual(wakeFiles(r), ['agent-a-schedule.md', 'agent-good-schedule.md']);
  assert.equal(fs.readFileSync(path.join(wakeDir(r), 'agent-a-schedule.md'), 'utf8'), before);
  assert.deepEqual([res.removed, res.written, res.drift], [[], [], []]);
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0].slug, 'a');
  assert.match(res.skipped[0].errors[0], /wake_schedule/);
});

test('a paused agent whose pack breaks and is repaired is still paused, with its Last Run (nothing was deleted)', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled());
  await syncAgentWakeTasks(r);
  const file = path.join(wakeDir(r), 'agent-a-schedule.md');
  let ran = updateFieldInContent(fs.readFileSync(file, 'utf8'), 'Status', 'Completed');
  ran = updateFieldInContent(ran, 'Last Run', '2026-11-18T06:34:47.889Z');
  fs.writeFileSync(file, ran);
  await pauseWake(r.tasksDir, 'a');
  const paused = fs.readFileSync(file, 'utf8');
  // one invisible byte in MEMORY.md (a BOM there is an error) breaks the pack ...
  const memory = path.join(r.agentsDir, 'a', 'MEMORY.md');
  const memoryText = fs.readFileSync(memory, 'utf8');
  fs.writeFileSync(memory, '\uFEFF' + memoryText);
  const broken = await syncAgentWakeTasks(r);
  assert.equal(broken.skipped.length, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), paused);
  // ... and repairing it changes nothing: still Paused, never re-created Pending (which would run it)
  fs.writeFileSync(memory, memoryText);
  const fixed = await syncAgentWakeTasks(r);
  assert.deepEqual([fixed.skipped, fixed.written, fixed.removed], [[], [], []]);
  assert.equal(fs.readFileSync(file, 'utf8'), paused);
  assert.equal(parseTaskField(paused, 'Status'), 'Paused');
});

test('a BOM at the start of agent.md does not break the pack: its wake tasks are generated as without it', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', '\uFEFF' + scheduled());
  const res = await syncAgentWakeTasks(r);
  assert.deepEqual([res.skipped, wakeFiles(r)], [[], ['agent-a-schedule.md']]);
});

test('the tasks of a pack that is gone are still removed while another pack is broken', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled());
  writePack(r.agentsDir, 'gone', scheduled());
  await syncAgentWakeTasks(r);
  writePack(r.agentsDir, 'a', scheduled('every blue moon'));
  fs.rmSync(path.join(r.agentsDir, 'gone'), { recursive: true });
  const res = await syncAgentWakeTasks(r);
  assert.deepEqual(wakeFiles(r), ['agent-a-schedule.md']);
  assert.deepEqual(res.removed, ['agent-gone-schedule.md']);
});

test('sync keeps Last Run and a Paused Status when it regenerates a task', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled('daily 07:00'));
  await syncAgentWakeTasks(r);
  const file = path.join(wakeDir(r), 'agent-a-schedule.md');
  let text = updateFieldInContent(updateFieldInContent(fs.readFileSync(file, 'utf8'), 'Status', 'Paused'), 'Last Run', '2026-11-16T07:00:00.000Z');
  fs.writeFileSync(file, text);
  // the clean-up must not count the scheduler's own fields as drift
  assert.deepEqual((await syncAgentWakeTasks({ ...r, check: true })).drift, []);
  // a regeneration that keeps the schedule writes the task around them
  fs.writeFileSync(file, text.replace('Max Runtime: 30m', 'Max Runtime: 99m')); // drift in a generated line
  const res = await syncAgentWakeTasks(r);
  assert.deepEqual(res.written, ['agent-a-schedule.md']);
  text = fs.readFileSync(file, 'utf8');
  assert.equal(parseTaskField(text, 'Max Runtime'), '30m');
  assert.equal(parseTaskField(text, 'Status'), 'Paused');
  assert.equal(parseTaskField(text, 'Last Run'), '2026-11-16T07:00:00.000Z');
});

test('sync adds the AGENTS project entry once and leaves every other entry as it was', async () => {
  const r = makeRoot();
  const other = { General: { enabled: true, order: 0 }, Work: { enabled: false, order: 7, extra: 'keep' } };
  fs.writeFileSync(path.join(r.configDir, 'projects-config.json'), JSON.stringify(other));
  writePack(r.agentsDir, 'a', scheduled());
  await syncAgentWakeTasks(r);
  const once = readConfig(r);
  assert.deepEqual({ General: once.General, Work: once.Work }, other);
  assert.equal(once.AGENTS.enabled, true);
  await syncAgentWakeTasks(r);
  assert.deepEqual(readConfig(r), once);
});

test('sync re-enables a disabled AGENTS entry and does not touch the config when no pack wakes', async () => {
  const r = makeRoot();
  fs.writeFileSync(path.join(r.configDir, 'projects-config.json'), JSON.stringify({ AGENTS: { enabled: false, order: 3 } }));
  writePack(r.agentsDir, 'a', scheduled());
  await syncAgentWakeTasks(r);
  assert.deepEqual(readConfig(r).AGENTS, { enabled: true, order: 3 });

  const quiet = makeRoot();
  writePack(quiet.agentsDir, 'q', {});
  const res = await syncAgentWakeTasks(quiet);
  assert.deepEqual([res.written, res.removed, res.projectAdded], [[], [], false]);
  assert.ok(!fs.existsSync(path.join(quiet.configDir, 'projects-config.json')));
});

test('sync refuses a projects-config.json it cannot parse instead of overwriting it', async () => {
  const r = makeRoot();
  fs.writeFileSync(path.join(r.configDir, 'projects-config.json'), '{ not json');
  writePack(r.agentsDir, 'a', scheduled());
  await assert.rejects(syncAgentWakeTasks(r), /projects-config/);
  assert.equal(fs.readFileSync(path.join(r.configDir, 'projects-config.json'), 'utf8'), '{ not json');
});

test('sync never removes a hand-written file in TASKS/AGENTS', async () => {
  const r = makeRoot();
  fs.mkdirSync(wakeDir(r), { recursive: true });
  fs.writeFileSync(path.join(wakeDir(r), 'agent-notes.md'), '# mine\n\nStatus: Pending\n');
  writePack(r.agentsDir, 'a', scheduled());
  await syncAgentWakeTasks(r);
  assert.ok(fs.existsSync(path.join(wakeDir(r), 'agent-notes.md')));
});

test('--check writes nothing and reports drift: missing, edited and stale', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled());
  let res = await syncAgentWakeTasks({ ...r, check: true });
  assert.equal(res.drift.length > 0, true);
  assert.deepEqual(wakeFiles(r), []);
  assert.ok(!fs.existsSync(path.join(r.configDir, 'projects-config.json')));

  await syncAgentWakeTasks(r);
  const file = path.join(wakeDir(r), 'agent-a-schedule.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('daily 07:00', 'daily 09:00'));
  res = await syncAgentWakeTasks({ ...r, check: true });
  assert.match(res.drift.join('\n'), /agent-a-schedule\.md/);
  assert.match(fs.readFileSync(file, 'utf8'), /daily 09:00/); // untouched

  await syncAgentWakeTasks(r);
  fs.writeFileSync(path.join(wakeDir(r), 'agent-gone-email.md'), '# x\nStatus: Pending\nAgent Wake: gone\n');
  res = await syncAgentWakeTasks({ ...r, check: true });
  assert.match(res.drift.join('\n'), /agent-gone-email\.md/);
});

const CLI = path.join(ROOT, 'scripts', 'agent-wake-sync.js');
const runCli = (args, dataRoot) => spawnSync(process.execPath, [CLI, ...args], {
  encoding: 'utf8', env: { ...process.env, EXSECAI_DATA_DIR: dataRoot },
});

test('CLI: writes, then --check exits 0; a drifted tree exits 1; a bad flag exits 2 on stderr', () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled());
  const run = runCli([`--data-root=${r.dataRoot}`], r.dataRoot);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /agent-a-schedule\.md/);
  assert.equal(runCli([`--data-root=${r.dataRoot}`, '--check'], r.dataRoot).status, 0);
  fs.rmSync(path.join(wakeDir(r), 'agent-a-schedule.md'));
  const drift = runCli([`--data-root=${r.dataRoot}`, '--check'], r.dataRoot);
  assert.equal(drift.status, 1);
  assert.ok(!fs.existsSync(path.join(wakeDir(r), 'agent-a-schedule.md')), '--check wrote a file');
  const bad = runCli([`--data-root=${r.dataRoot}`, '--frobnicate'], r.dataRoot);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /usage/);
  assert.equal(bad.stdout, '');
});

test('sync keeps Status and Paused From of a paused task when it regenerates it', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled('daily 07:00'));
  await syncAgentWakeTasks(r);
  const file = path.join(wakeDir(r), 'agent-a-schedule.md');
  fs.writeFileSync(file, updateFieldInContent(updateFieldInContent(fs.readFileSync(file, 'utf8'), 'Paused From', 'Completed'), 'Status', 'Paused'));
  assert.deepEqual((await syncAgentWakeTasks({ ...r, check: true })).drift, []);
  writePack(r.agentsDir, 'a', scheduled('daily 08:30'));
  await syncAgentWakeTasks(r);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(parseTaskField(text, 'Schedule'), 'daily 08:30');
  assert.equal(parseTaskField(text, 'Status'), 'Paused');
  assert.equal(parseTaskField(text, 'Paused From'), 'Completed');
});

test('a task that has run, paused and played by agent-wake-pause.js, stays in sync (field order included)', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled('daily 07:00'));
  await syncAgentWakeTasks(r);
  const file = path.join(wakeDir(r), 'agent-a-schedule.md');
  // what the scheduler leaves after a run: Status Completed and a Last Run line
  let ran = updateFieldInContent(fs.readFileSync(file, 'utf8'), 'Status', 'Completed');
  ran = updateFieldInContent(ran, 'Last Run', '2026-11-18T06:34:47.889Z');
  fs.writeFileSync(file, ran);
  assert.deepEqual((await syncAgentWakeTasks({ ...r, check: true })).drift, []);
  await pauseWake(r.tasksDir, 'a');
  assert.deepEqual((await syncAgentWakeTasks({ ...r, check: true })).drift, []);
  await playWake(r.tasksDir, 'a', new Date('2026-11-18T06:35:00.000Z')); // a minute after its run: no slot was missed
  assert.deepEqual((await syncAgentWakeTasks({ ...r, check: true })).drift, []);
  assert.equal(fs.readFileSync(file, 'utf8'), ran);
});

test('a new wake task of an agent whose other wake tasks are all Paused is created Paused From Completed (never Pending)', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled('daily 07:00'));
  writePack(r.agentsDir, 'b', scheduled('daily 07:00'));
  await syncAgentWakeTasks(r);
  const a1 = path.join(wakeDir(r), 'agent-a-schedule.md');
  fs.writeFileSync(a1, updateFieldInContent(updateFieldInContent(fs.readFileSync(a1, 'utf8'), 'Paused From', 'Completed'), 'Status', 'Paused'));
  // a gains a second schedule; b (not paused) gains one too
  writePack(r.agentsDir, 'a', scheduled('daily 07:00; daily 09:00'));
  writePack(r.agentsDir, 'b', scheduled('daily 07:00; daily 09:00'));
  await syncAgentWakeTasks(r);
  const a2 = fs.readFileSync(path.join(wakeDir(r), 'agent-a-schedule-2.md'), 'utf8');
  assert.equal(parseTaskField(a2, 'Status'), 'Paused');
  assert.equal(parseTaskField(a2, 'Paused From'), 'Completed');
  assert.ok(parseTaskField(a2, 'Last Run'));
  const b2 = fs.readFileSync(path.join(wakeDir(r), 'agent-b-schedule-2.md'), 'utf8');
  assert.equal(parseTaskField(b2, 'Status'), 'Completed');
  assert.ok(parseTaskField(b2, 'Last Run'));
  assert.equal(parseTaskField(b2, 'Paused From'), null);
  // and the next run sees no drift
  assert.deepEqual((await syncAgentWakeTasks({ ...r, check: true })).drift, []);
});

// --- the Run now task of an agent whose pack is gone ---

const DEAD_PID = 2 ** 22 + 12345; // certainly not running
/** Write TASKS/AGENTS/run-now-<slug>.md in `status`, with an output folder holding one file; optionally its lock. */
function seedRunNow(r, slug, status, { queuedAt = new Date(), lockPid = null } = {}) {
  fs.mkdirSync(wakeDir(r), { recursive: true });
  const file = path.join(wakeDir(r), `run-now-${slug}.md`);
  fs.writeFileSync(file, updateFieldInContent(runNowTaskText(slug, queuedAt), 'Status', status));
  const out = path.join(wakeDir(r), `run-now-${slug}_output`);
  fs.mkdirSync(path.join(out, 'runs'), { recursive: true });
  fs.writeFileSync(path.join(out, 'runs', 'result.json'), '{}');
  if (lockPid !== null) {
    fs.mkdirSync(path.join(r.memoryDir, 'locks'), { recursive: true });
    fs.writeFileSync(path.join(r.memoryDir, 'locks', `run-now-${slug}.md.lock`), `${lockPid}:${Date.now()}`);
  }
  return { file, out };
}

test('sync removes the Run now task and output folder of an agent whose pack is gone, and of no other agent', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled());
  writePack(r.agentsDir, 'broken', scheduled('every blue moon'));
  const stale = new Date(Date.now() - RUN_NOW_QUEUE_STALE_MS - 60000);
  const gone = ['Completed', 'Failed', 'Cancelled'].map((status, i) => seedRunNow(r, `gone${i}`, status));
  const lostQueue = seedRunNow(r, 'gone-queued-long-ago', 'Queued', { queuedAt: stale });
  const died = seedRunNow(r, 'gone-died', 'In Progress', { lockPid: DEAD_PID });
  const kept = seedRunNow(r, 'a', 'Completed'); // its pack is there
  const ofBroken = seedRunNow(r, 'broken', 'Completed'); // a broken pack is not a gone pack
  fs.writeFileSync(path.join(wakeDir(r), 'run-now-notes.md'), '# mine\nStatus: Completed\n'); // hand-written
  // --check reports them as drift and removes nothing
  const check = await syncAgentWakeTasks({ ...r, check: true });
  assert.match(check.drift.join('\n'), /run-now-gone0\.md: stale \(its agent is gone\)/);
  assert.ok(fs.existsSync(gone[0].file) && fs.existsSync(gone[0].out), '--check removed something');

  const res = await syncAgentWakeTasks(r);
  for (const g of [...gone, lostQueue, died]) {
    assert.equal(fs.existsSync(g.file), false, g.file);
    assert.equal(fs.existsSync(g.out), false, g.out);
  }
  assert.deepEqual(res.removed.filter((f) => f.startsWith('run-now-')).sort(),
    ['run-now-gone-died.md', 'run-now-gone-queued-long-ago.md', 'run-now-gone0.md', 'run-now-gone1.md', 'run-now-gone2.md']);
  assert.deepEqual(res.kept, []);
  for (const k of [kept, ofBroken]) assert.ok(fs.existsSync(k.file) && fs.existsSync(path.join(k.out, 'runs', 'result.json')), k.file);
  assert.ok(fs.existsSync(path.join(wakeDir(r), 'run-now-notes.md')));
  // and the tree is clean afterwards
  assert.deepEqual((await syncAgentWakeTasks({ ...r, check: true })).drift, []);
});

test('sync leaves and reports the Run now of a gone agent while it can still happen: queued, or running under a live lock', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled());
  const queued = seedRunNow(r, 'gone-queued', 'Queued');
  const running = seedRunNow(r, 'gone-running', 'In Progress', { lockPid: process.pid });
  const before = [fs.readFileSync(queued.file, 'utf8'), fs.readFileSync(running.file, 'utf8')];
  const res = await syncAgentWakeTasks(r);
  assert.deepEqual(res.removed, []);
  assert.deepEqual(res.kept.map((k) => k.name), ['run-now-gone-queued.md', 'run-now-gone-running.md']);
  assert.match(res.kept[0].reason, /queued to run/);
  assert.match(res.kept[1].reason, /running/);
  assert.deepEqual([fs.readFileSync(queued.file, 'utf8'), fs.readFileSync(running.file, 'utf8')], before);
  assert.ok(fs.existsSync(path.join(queued.out, 'runs', 'result.json')) && fs.existsSync(path.join(running.out, 'runs', 'result.json')));
  assert.deepEqual((await syncAgentWakeTasks({ ...r, check: true })).drift, [], 'a kept task is not drift: the watchdog must not flag a run in flight');
  // once it has ended (the lock is gone and it is Cancelled), the next sync removes it
  fs.rmSync(path.join(r.memoryDir, 'locks', 'run-now-gone-running.md.lock'));
  fs.writeFileSync(running.file, updateFieldInContent(before[1], 'Status', 'Cancelled'));
  const later = await syncAgentWakeTasks(r);
  assert.deepEqual(later.removed, ['run-now-gone-running.md']);
  assert.equal(fs.existsSync(running.out), false);
  assert.deepEqual(later.kept.map((k) => k.name), ['run-now-gone-queued.md']);
});

test('sync refuses to run without memoryDir (the locks that protect a running Run now live there)', async () => {
  const r = makeRoot();
  await assert.rejects(syncAgentWakeTasks({ ...r, memoryDir: undefined }), /memoryDir is required/);
});

test('CLI: a KEPT line for a Run now that is still queued, and the removed one is printed', () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled());
  seedRunNow(r, 'gone-queued', 'Queued');
  seedRunNow(r, 'gone-done', 'Completed');
  const run = runCli([`--data-root=${r.dataRoot}`], r.dataRoot);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /removed {2}AGENTS\/run-now-gone-done\.md/);
  assert.match(run.stdout, /KEPT {2}AGENTS\/run-now-gone-queued\.md {2}agent "gone-queued" is gone/);
});

// --- an edited schedule is armed from now ---

test('a changed Schedule owes no slot from before the edit: Last Run becomes the sync time, so no sweep runs it at once', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled('daily 07:00; daily 09:00'));
  const born = new Date(2026, 10, 10, 12, 0, 0);
  await syncAgentWakeTasks({ ...r, now: born });
  const f1 = path.join(wakeDir(r), 'agent-a-schedule-1.md');
  const f2 = path.join(wakeDir(r), 'agent-a-schedule-2.md');
  // days later, mid-afternoon: the owner moves the first wake-up to 14:00 (already past today)
  const now = new Date(2026, 10, 18, 15, 0, 0);
  writePack(r.agentsDir, 'a', scheduled('daily 14:00; daily 09:00'));
  await syncAgentWakeTasks({ ...r, now });
  const t1 = fs.readFileSync(f1, 'utf8');
  assert.equal(parseTaskField(t1, 'Schedule'), 'daily 14:00');
  assert.equal(parseTaskField(t1, 'Last Run'), now.toISOString());
  assert.equal(shouldRunRecurring(t1, now).eligible, false, 'the 14:00 slot of today is not owed');
  assert.equal(shouldRunRecurring(t1, new Date(2026, 10, 19, 14, 0, 30)).eligible, true);
  // the entry that did not change keeps its Last Run
  assert.equal(parseTaskField(fs.readFileSync(f2, 'utf8'), 'Last Run'), born.toISOString());
  // reordering the entries swaps the Schedule of both files: both are armed from now
  const later = new Date(2026, 10, 18, 16, 0, 0);
  writePack(r.agentsDir, 'a', scheduled('daily 09:00; daily 14:00'));
  await syncAgentWakeTasks({ ...r, now: later });
  for (const f of [f1, f2]) {
    const t = fs.readFileSync(f, 'utf8');
    assert.equal(parseTaskField(t, 'Last Run'), later.toISOString(), f);
    assert.equal(shouldRunRecurring(t, later).eligible, false, f);
  }
  // a Last Run later than now (a clock that moved) is never moved back
  const future = new Date(2026, 10, 20, 0, 0, 0).toISOString();
  fs.writeFileSync(f1, updateFieldInContent(fs.readFileSync(f1, 'utf8'), 'Last Run', future));
  writePack(r.agentsDir, 'a', scheduled('daily 10:00; daily 14:00'));
  await syncAgentWakeTasks({ ...r, now: later });
  assert.equal(parseTaskField(fs.readFileSync(f1, 'utf8'), 'Last Run'), future);
});

// --- the trigger daemon's memory of an email wake task ---

const withMail = (query = 'from:(x.edu)') => scheduled().replace('wake_email:', `wake_email: ${query}`).replace('wake_email_account:', 'wake_email_account: a@b.com');
function seedTriggerState(r, fileName) {
  const file = triggerStatePath(r.memoryDir, `AGENTS/${fileName}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ seenIds: ['old-1'], lastSeq: 1, lastPoll: '2026-11-01T00:00:00.000Z', lastFired: null }));
  return file;
}

test('removing an email wake task removes its trigger state, so a re-created one is primed again and old mail does not fire', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', withMail());
  await syncAgentWakeTasks(r);
  const state = seedTriggerState(r, 'agent-a-email.md');
  const other = seedTriggerState(r, 'agent-a-schedule.md'); // not an email task's file: never touched
  assert.deepEqual((await syncAgentWakeTasks(r)).written, []);
  assert.ok(fs.existsSync(state), 'an unchanged task keeps its state');
  const check = await syncAgentWakeTasks({ ...r, check: true });
  assert.ok(fs.existsSync(state), '--check deletes nothing');
  assert.deepEqual(check.drift, []);
  writePack(r.agentsDir, 'a', scheduled()); // wake_email removed
  const res = await syncAgentWakeTasks(r);
  assert.deepEqual(res.removed, ['agent-a-email.md']);
  assert.equal(fs.existsSync(state), false);
  assert.ok(fs.existsSync(other));
});

test('a changed mail query or account drops the trigger state too: the new query starts from the mail of now', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', withMail());
  await syncAgentWakeTasks(r);
  const state = seedTriggerState(r, 'agent-a-email.md');
  writePack(r.agentsDir, 'a', withMail('subject:(CRS201)'));
  const res = await syncAgentWakeTasks(r);
  assert.deepEqual(res.written, ['agent-a-email.md']);
  assert.equal(fs.existsSync(state), false);
});

test('one Run now entry that cannot be read is kept with the reason; the rest of the sync still happens', async () => {
  const r = makeRoot();
  writePack(r.agentsDir, 'a', scheduled());
  fs.mkdirSync(path.join(wakeDir(r), 'run-now-odd.md'), { recursive: true }); // a folder where a task file should be
  const gone = seedRunNow(r, 'gone', 'Completed');
  const res = await syncAgentWakeTasks(r);
  assert.deepEqual(res.written, ['agent-a-schedule.md']);
  assert.deepEqual(res.removed, ['run-now-gone.md']);
  assert.equal(fs.existsSync(gone.out), false);
  assert.deepEqual(res.kept.map((k) => k.name), ['run-now-odd.md']);
  assert.match(res.kept[0].reason, /could not be (read|removed)/);
});
