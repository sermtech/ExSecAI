/**
 * scheduler.js -- the shared scheduled-fire path (cron tick, RRULE timer and
 * catch-up all go through fireScheduled) and the optional `Gate:` field.
 *
 * Driven through the real reloadTask -> catch-up path with the two deps seams
 * (spawnSupervisor, runGate), so no supervisor or gate process is spawned
 * except in the one test that runs a real gate file.
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  createScheduler, classifyGateRun, resolveGatePath,
} from '../scripts/dashboard/server/lib/scheduler.js';
import { parseTaskField } from '../scripts/core/parse-task.js';

const TASK = 'gated.md';
const started = [];
afterEach(() => { while (started.length) started.pop().stop(); });

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = 0;
  setImmediate(() => child.emit('spawn'));
  return child;
}

function setup({ fields = {}, gateFile = 'g.mjs', runGate } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-gate-'));
  const tasksDir = path.join(root, 'TASKS');
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(tasksDir, { recursive: true });
  fs.mkdirSync(path.join(configDir, 'gates'), { recursive: true });
  if (gateFile) fs.writeFileSync(path.join(configDir, 'gates', gateFile), '// fixture\n');

  const spawns = [];
  const gateCalls = [];
  const scheduler = createScheduler(root, tasksDir, configDir, {
    spawnSupervisor: (name) => { spawns.push(name); return fakeChild(); },
    runGate: runGate ? async (opts) => { gateCalls.push(opts); return runGate(opts, gateCalls.length); } : undefined,
  });
  // Start on an empty TASKS dir so each test decides when the task is
  // registered (start() would otherwise run its own catch-up).
  scheduler.start();
  started.push(scheduler);
  const all = { Status: 'Completed', Schedule: 'daily 09:00', ...fields };
  const taskPath = path.join(tasksDir, TASK);
  fs.writeFileSync(taskPath, Object.entries(all).map(([k, v]) => `${k}: ${v}`).join('\n') + '\n\n# Gated\n');
  const eventPath = path.join(tasksDir, 'gated_output', '_input', 'event.json');
  const job = () => scheduler.getStatus().jobs.find(j => j.taskName === TASK);
  const read = () => fs.readFileSync(taskPath, 'utf8');
  return { root, tasksDir, configDir, taskPath, eventPath, scheduler, spawns, gateCalls, job, read };
}

async function until(pred, ms = 3000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('condition not reached');
    await new Promise(r => setTimeout(r, 5));
  }
}

// --- pure helpers ---

test('classifyGateRun: blank stdout skips, JSON fires, non-zero / timeout / bad JSON error', () => {
  assert.deepEqual(classifyGateRun({ code: 0, stdout: '  \n' }), { action: 'skip' });
  assert.deepEqual(classifyGateRun({ code: 0, stdout: '{"id":1}' }), { action: 'fire', payload: { id: 1 } });
  assert.equal(classifyGateRun({ code: 2, stdout: '{"id":1}', stderr: 'boom' }).action, 'error');
  assert.match(classifyGateRun({ code: 2, stderr: 'boom' }).message, /exited 2: boom/);
  assert.match(classifyGateRun({ code: null, timedOut: true }).message, /timed out/);
  assert.match(classifyGateRun({ code: 0, stdout: 'not json' }).message, /not JSON/);
});

test('resolveGatePath: bare names only', () => {
  assert.equal(resolveGatePath('C:/d/CONFIG', 'x.py'), path.join('C:/d/CONFIG', 'gates', 'x.py'));
  for (const bad of ['../x.js', 'a/b.js', 'a\\b.js', '..', '']) {
    assert.throws(() => resolveGatePath('C:/d/CONFIG', bad), /invalid Gate/);
  }
});

test('resolveGatePath: builtin:<name> is a repo file in scripts/gates, bare names only', () => {
  const file = resolveGatePath('C:/d/CONFIG', 'builtin:agent-deadlines');
  assert.equal(path.basename(file), 'agent-deadlines.mjs');
  assert.equal(path.basename(path.dirname(file)), 'gates');
  assert.equal(path.basename(path.dirname(path.dirname(file))), 'scripts');
  assert.ok(fs.existsSync(file), 'the built-in gate file exists in the repo');
  for (const bad of ['builtin:', 'builtin:../x', 'builtin:a/b', 'builtin:a\\b']) {
    assert.throws(() => resolveGatePath('C:/d/CONFIG', bad), /invalid Gate/);
  }
});

// --- catch-up goes through the shared path ---

test('catch-up (never run) flips Status to Pending and stamps Last Run before spawning', async () => {
  const t = setup();
  t.scheduler.reloadTask(TASK);
  await until(() => t.spawns.length === 1);
  assert.equal(parseTaskField(t.read(), 'Status'), 'Pending');
  assert.ok(parseTaskField(t.read(), 'Last Run'));
});

test('catch-up uses the one due rule: a WEEKLY RRULE with daily slots, last run 30 h ago, fires (the old 168 h guess did not)', async () => {
  const lastRun = new Date(Date.now() - 30 * 3600 * 1000).toISOString();
  const t = setup({ fields: { Schedule: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=0;BYMINUTE=0', 'Last Run': lastRun } });
  t.scheduler.reloadTask(TASK);
  await until(() => t.spawns.length === 1);
  assert.notEqual(parseTaskField(t.read(), 'Last Run'), lastRun, 'the catch-up fired and stamped a new Last Run');
});

test('catch-up does NOT fire when the slot after Last Run is still ahead', async () => {
  const t = setup({ fields: { Schedule: 'every 15 minutes', 'Last Run': new Date().toISOString(), 'Catch Up': 'yes' } });
  t.scheduler.reloadTask(TASK);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(t.spawns.length, 0);
});

test('Active Hours outside the window blocks the catch-up fire', async () => {
  // 03:00-03:00 contains no hour, so this is outside the window at any clock.
  const t = setup({ fields: { 'Active Hours': '03:00-03:00' } });
  t.scheduler.reloadTask(TASK);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(t.spawns.length, 0);
  assert.equal(parseTaskField(t.read(), 'Last Run'), null);
  assert.equal(parseTaskField(t.read(), 'Status'), 'Completed');
});

// --- Gate ---

test('gate skip: no fire, no Last Run, stale event.json removed', async () => {
  const t = setup({ fields: { Gate: 'g.mjs' }, runGate: () => ({ code: 0, stdout: '\n', stderr: '' }) });
  fs.mkdirSync(path.dirname(t.eventPath), { recursive: true });
  fs.writeFileSync(t.eventPath, '{"stale":true}');
  t.scheduler.reloadTask(TASK);
  await until(() => t.job().lastGateResult === 'skip');
  assert.equal(t.spawns.length, 0);
  assert.equal(parseTaskField(t.read(), 'Last Run'), null);
  assert.equal(fs.existsSync(t.eventPath), false);
  assert.equal(t.job().gate, 'g.mjs');
  assert.ok(t.job().lastGateAt);
  assert.equal(t.job().gateError, undefined);
});

test('gate fire: event.json written in the trigger shape, fired, then --commit', async () => {
  const t = setup({
    fields: { Gate: 'g.mjs' },
    runGate: (opts) => (opts.args.includes('--commit')
      ? { code: 0, stdout: '', stderr: '' }
      : { code: 0, stdout: '[{"id":"a"},{"id":"b"}]', stderr: '' }),
  });
  t.scheduler.reloadTask(TASK);
  await until(() => t.job().lastGateResult === 'fired');
  assert.deepEqual(t.spawns, [TASK]);
  const ev = JSON.parse(fs.readFileSync(t.eventPath, 'utf8'));
  assert.equal(ev.type, 'gate');
  assert.equal(ev.count, 2);
  assert.deepEqual(ev.messages, [{ id: 'a' }, { id: 'b' }]);
  assert.equal(ev.firedAt, parseTaskField(t.read(), 'Last Run'));
  assert.equal(parseTaskField(t.read(), 'Status'), 'Pending');
  assert.equal(t.gateCalls.length, 2);
  assert.ok(!t.gateCalls[0].args.includes('--commit'));
  assert.equal(t.gateCalls[1].args.at(-1), '--commit');
  assert.equal(t.gateCalls[0].cwd, t.root);
  assert.equal(t.gateCalls[0].env.EXSECAI_DATA_DIR, t.root);
});

test('gate fire: every gate run gets the task name in EXSECAI_GATE_TASK, check and --commit alike', async () => {
  const t = setup({
    fields: { Gate: 'g.mjs' },
    runGate: (opts) => (opts.args.includes('--commit')
      ? { code: 0, stdout: '', stderr: '' }
      : { code: 0, stdout: '{"id":"a"}', stderr: '' }),
  });
  t.scheduler.reloadTask(TASK);
  await until(() => t.job().lastGateResult === 'fired');
  assert.equal(t.gateCalls.length, 2);
  assert.deepEqual(t.gateCalls.map((c) => c.env.EXSECAI_GATE_TASK), [TASK, TASK]);
});

test('gate builtin:agent-deadlines runs the repo gate file, not one from CONFIG/gates', async () => {
  const t = setup({
    fields: { Gate: 'builtin:agent-deadlines' }, gateFile: null,
    runGate: () => ({ code: 0, stdout: '\n', stderr: '' }),
  });
  t.scheduler.reloadTask(TASK);
  await until(() => t.job().lastGateResult === 'skip');
  assert.equal(path.basename(t.gateCalls[0].args[0]), 'agent-deadlines.mjs');
  assert.ok(!t.gateCalls[0].args[0].startsWith(t.configDir));
});

test('gate error (non-zero exit with stdout): no fire, no Last Run, gateError set and broadcast', async () => {
  const t = setup({ fields: { Gate: 'g.mjs' }, runGate: () => ({ code: 1, stdout: '{"id":1}', stderr: 'auth failed' }) });
  const sent = [];
  t.scheduler.addWsClient({ readyState: 1, send: (p) => sent.push(JSON.parse(p)) });
  t.scheduler.reloadTask(TASK);
  await until(() => t.job().lastGateResult === 'error');
  assert.equal(t.spawns.length, 0);
  assert.equal(parseTaskField(t.read(), 'Last Run'), null);
  assert.match(t.job().gateError, /exited 1: auth failed/);
  assert.ok(sent.some(m => m.type === 'schedule_gate_error' && m.taskName === TASK));
});

test('gate --commit failure is a gate error after the fire', async () => {
  const t = setup({
    fields: { Gate: 'g.mjs' },
    runGate: (opts) => (opts.args.includes('--commit')
      ? { code: 3, stdout: '', stderr: 'cannot save' }
      : { code: 0, stdout: '{"id":1}', stderr: '' }),
  });
  t.scheduler.reloadTask(TASK);
  await until(() => t.job().lastGateResult === 'error');
  assert.equal(t.spawns.length, 1);
  assert.match(t.job().gateError, /^--commit exited 3: cannot save/);
});

test('missing gate file is a gate error, never a silent skip', async () => {
  const t = setup({ fields: { Gate: 'nope.py' }, gateFile: null, runGate: () => { throw new Error('must not run'); } });
  t.scheduler.reloadTask(TASK);
  await until(() => t.job().lastGateResult === 'error');
  assert.match(t.job().gateError, /gate file not found/);
  assert.equal(t.spawns.length, 0);
  assert.equal(t.gateCalls.length, 0);
});

test('the next successful gate run clears gateError', async () => {
  const t = setup({
    fields: { Gate: 'g.mjs' },
    runGate: (opts, n) => (n === 1 ? { code: 1, stdout: '', stderr: 'down' } : { code: 0, stdout: '', stderr: '' }),
  });
  t.scheduler.reloadTask(TASK);
  await until(() => t.job().lastGateResult === 'error');
  t.scheduler.reloadTask(TASK);
  await until(() => t.job().lastGateResult === 'skip');
  assert.equal(t.job().gateError, undefined);
});

test('a fire while the gate runs is refused (gating survives reloadTask)', async () => {
  let release;
  const t = setup({
    fields: { Gate: 'g.mjs' },
    runGate: (opts, n) => (n === 1
      ? new Promise(r => { release = () => r({ code: 0, stdout: '', stderr: '' }); })
      : { code: 0, stdout: '', stderr: '' }),
  });
  t.scheduler.reloadTask(TASK);
  await until(() => t.gateCalls.length === 1);
  // A second fire attempt mid-gate: reload re-registers and runs catch-up.
  t.scheduler.reloadTask(TASK);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(t.gateCalls.length, 1, 'second fire must not start its own gate');
  release();
  await until(() => t.job().lastGateResult === 'skip');
  assert.equal(t.spawns.length, 0);
});

test('real gate process: node .mjs gate prints JSON, --commit receives the flag', async () => {
  const t = setup({ fields: { Gate: 'real.mjs' }, gateFile: null });
  fs.writeFileSync(path.join(t.configDir, 'gates', 'real.mjs'), [
    "import fs from 'node:fs';",
    "if (process.argv.includes('--commit')) { fs.writeFileSync('committed.txt', process.env.EXSECAI_DATA_DIR); }",
    "else { process.stdout.write(JSON.stringify({ id: 'x1' })); }",
  ].join('\n'));
  t.scheduler.reloadTask(TASK);
  await until(() => t.job().lastGateResult === 'fired', 15000);
  assert.deepEqual(JSON.parse(fs.readFileSync(t.eventPath, 'utf8')).messages, [{ id: 'x1' }]);
  assert.equal(fs.readFileSync(path.join(t.root, 'committed.txt'), 'utf8'), t.root);
});
