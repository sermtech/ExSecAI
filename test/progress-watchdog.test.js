/**
 * Progress watchdog (GM router P5): report-only flags over a worker's recent events.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeFlags, createProgressWatchdog, readJsonlTail, readEvents, listRunningWorkers,
  LOOP_REPEATS, SILENT_MS,
} from '../scripts/dashboard/server/lib/progress-watchdog.js';

const T0 = Date.parse('2026-11-03T10:00:00Z');
const MIN = 60 * 1000;
const call = (ts, tool, input) => ({ ts, tool, input });

test('looping fires at 5 identical calls, not at 4', () => {
  const four = Array.from({ length: 4 }, (_, i) => call(T0 + i, 'bash', '{"cmd":"ls"}'));
  assert.deepEqual(computeFlags(four, { now: T0 + 10 }), []);
  const five = [...four, call(T0 + 4, 'bash', '{"cmd":"ls"}')];
  assert.deepEqual(computeFlags(five, { now: T0 + 10 }).map((f) => f.flag), ['looping']);
  assert.equal(LOOP_REPEATS, 5);
});

test('looping needs the same input, the same tool, and an input to compare', () => {
  const mixedInput = [1, 2, 3, 4, 5].map((i) => call(T0 + i, 'bash', i === 3 ? 'other' : 'same'));
  assert.deepEqual(computeFlags(mixedInput, { now: T0 + 10 }), []);
  const mixedTool = [1, 2, 3, 4, 5].map((i) => call(T0 + i, i === 3 ? 'read' : 'bash', 'same'));
  assert.deepEqual(computeFlags(mixedTool, { now: T0 + 10 }), []);
  const noInput = [1, 2, 3, 4, 5].map((i) => call(T0 + i, 'bash', undefined));
  assert.deepEqual(computeFlags(noInput, { now: T0 + 10 }), []);
});

test('silent fires at 20 min, not 19, and never while awaiting approval', () => {
  const events = [{ ts: T0 }];
  assert.deepEqual(computeFlags(events, { now: T0 + 19 * MIN }), []);
  assert.deepEqual(computeFlags(events, { now: T0 + 20 * MIN }).map((f) => f.flag), ['silent']);
  assert.deepEqual(computeFlags(events, { now: T0 + 60 * MIN, awaitingApproval: true }), []);
  assert.equal(SILENT_MS, 20 * MIN);
});

test('silent counts from the start time when there are no events, and says nothing without either', () => {
  assert.deepEqual(computeFlags([], { now: T0 + 21 * MIN, since: T0 }).map((f) => f.flag), ['silent']);
  assert.deepEqual(computeFlags([], { now: T0 + 21 * MIN }), []);
});

function harness(initial) {
  const state = { events: initial, workers: [{ handle: 'task/a.md', awaitingApproval: false, since: null }], now: T0 + 1000 };
  const flags = [];
  const wd = createProgressWatchdog({
    listWorkers: async () => state.workers,
    readEvents: async () => state.events,
    onFlag: (f) => { flags.push(f); },
    now: () => state.now,
  });
  return { state, flags, wd };
}

test('a flag is reported once until it clears, then may fire again', async () => {
  const same = (n) => Array.from({ length: n }, (_, i) => call(T0 + i, 'bash', 'x'));
  const { state, flags, wd } = harness(same(5));
  await wd.tick();
  await wd.tick();
  assert.equal(flags.length, 1);
  assert.deepEqual(flags[0], { handle: 'task/a.md', flag: 'looping', detail: '5 identical bash calls in a row' });
  state.events = [...same(5), call(T0 + 10, 'read', 'y')];
  await wd.tick();
  assert.equal(flags.length, 1);
  state.events = [...state.events, ...same(5).map((c) => ({ ...c, ts: c.ts + 100 }))];
  await wd.tick();
  assert.equal(flags.length, 2);
});

test('silent re-arms after the worker produces an event', async () => {
  const { state, flags, wd } = harness([{ ts: T0 }]);
  state.now = T0 + 25 * MIN;
  await wd.tick();
  await wd.tick();
  assert.deepEqual(flags.map((f) => f.flag), ['silent']);
  state.events = [{ ts: T0 + 24 * MIN }];
  await wd.tick();
  state.now = T0 + 50 * MIN;
  await wd.tick();
  assert.deepEqual(flags.map((f) => f.flag), ['silent', 'silent']);
});

test('one worker failing to read is logged by name and does not hide the others', async () => {
  const flags = [];
  const wd = createProgressWatchdog({
    listWorkers: async () => [{ handle: 'task/bad.md' }, { handle: 'task/ok.md', since: T0 }],
    readEvents: async (w) => { if (w.handle === 'task/bad.md') throw new Error('corrupt jsonl line 2'); return []; },
    onFlag: (f) => { flags.push(f); },
    now: () => T0 + 30 * MIN,
  });
  const logged = [];
  const orig = console.error;
  console.error = (m) => logged.push(m);
  try { await wd.tick(); } finally { console.error = orig; }
  assert.equal(logged.length, 1);
  assert.match(logged[0], /task\/bad\.md.*corrupt jsonl line 2/);
  assert.deepEqual(flags.map((f) => f.handle), ['task/ok.md']);
});

test('a throwing onFlag is logged and retried next tick', async () => {
  let fail = true;
  const got = [];
  const wd = createProgressWatchdog({
    listWorkers: async () => [{ handle: 'task/a.md', since: T0 }],
    readEvents: async () => [],
    onFlag: (f) => { if (fail) throw new Error('sink down'); got.push(f); },
    now: () => T0 + 30 * MIN,
  });
  const orig = console.error;
  console.error = () => {};
  try { await wd.tick(); } finally { console.error = orig; }
  fail = false;
  await wd.tick();
  assert.equal(got.length, 1);
});

test('start twice is refused; stop is safe', () => {
  const wd = createProgressWatchdog({ listWorkers: async () => [], readEvents: async () => [], onFlag() {}, intervalMs: 1e6 });
  wd.start();
  assert.throws(() => wd.start(), /already started/);
  wd.stop();
  wd.stop();
});

test('adapters: thread and task fixtures on disk', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pwd-'));
  try {
    const wsDir = path.join(root, 'ws');
    const thDir = path.join(wsDir, '.exsecai', 'threads', 'th-abcd1234');
    fs.mkdirSync(thDir, { recursive: true });
    fs.writeFileSync(path.join(thDir, 'thread.json'), JSON.stringify({
      id: 'th-abcd1234', status: 'running', createdAt: '2026-11-03T09:00:00Z', startedAt: '2026-11-03T09:01:00Z',
    }));
    fs.writeFileSync(path.join(thDir, 'events.jsonl'),
      `${JSON.stringify({ type: 'step_start', stepId: 's-0', tool: 'bash', ts: '2026-11-03T09:05:00Z' })}\n`
      + `${JSON.stringify({ type: 'assistant_message', text: 'hi', ts: '2026-11-03T09:06:00Z' })}\n`);
    fs.mkdirSync(path.join(wsDir, '.exsecai', 'threads', 'th-done1234'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, '.exsecai', 'threads', 'th-done1234', 'thread.json'),
      JSON.stringify({ id: 'th-done1234', status: 'done', createdAt: '2026-11-03T08:00:00Z' }));

    const tasksDir = path.join(root, 'TASKS');
    const configDir = path.join(root, 'CONFIG');
    fs.mkdirSync(path.join(tasksDir, 'job_output'), { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(tasksDir, 'job.md'), '# Job\nStatus: In Progress\n');
    fs.writeFileSync(path.join(tasksDir, 'idle.md'), '# Idle\nStatus: Pending\n');
    const env = (seq, type, extra) => JSON.stringify({ seq, type, task: 'job.md', ts: '2026-11-03T09:10:00Z', elapsedMs: 1, ...extra });
    fs.writeFileSync(path.join(tasksDir, 'job_output', 'trace.jsonl'),
      `${env(0, 'tool_call', { tool: 'bash', args: '{"c":1}' })}\n${env(1, 'tool_result', { tool: 'bash' })}\n`);

    const workers = await listRunningWorkers({ workspaces: [{ id: 'fw-1', directory: wsDir }], tasksDir, configDir });
    assert.deepEqual(workers.map((w) => w.handle).sort(), ['task/job.md', 'thread/fw-1/th-abcd1234']);

    const th = workers.find((w) => w.kind === 'thread');
    assert.equal(th.awaitingApproval, false);
    assert.deepEqual(await readEvents(th), [
      { ts: Date.parse('2026-11-03T09:05:00Z'), tool: 'bash' },
      { ts: Date.parse('2026-11-03T09:06:00Z') },
    ]);
    const task = workers.find((w) => w.kind === 'task');
    const ev = await readEvents(task);
    assert.deepEqual(ev.map((e) => [e.tool, e.input]), [['bash', '{"c":1}'], [undefined, undefined]]);

    // A SCHEDULED task's run writes into its newest dated dir (supervisor.js#processTask).
    fs.writeFileSync(path.join(tasksDir, 'cron.md'), '# Cron\nStatus: In Progress\nSchedule: every 1h\n');
    for (const day of ['2026-11-02', '2026-11-03']) fs.mkdirSync(path.join(tasksDir, 'cron_output', day), { recursive: true });
    fs.writeFileSync(path.join(tasksDir, 'cron_output', '2026-11-03', 'trace.jsonl'), `${env(0, 'tool_call', { tool: 'grep', args: 'x' })}\n`);
    const cron = (await listRunningWorkers({ workspaces: [], tasksDir, configDir })).find((w) => w.handle === 'task/cron.md');
    assert.equal(cron.eventsPath, path.join(tasksDir, 'cron_output', '2026-11-03', 'trace.jsonl'));
    assert.deepEqual((await readEvents(cron)).map((e) => e.tool), ['grep']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a corrupt jsonl line throws naming the file; a missing file is no events; a cut tail drops its partial first line', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pwd-'));
  try {
    const bad = path.join(root, 'bad.jsonl');
    fs.writeFileSync(bad, `{"ts":"2026-11-03T09:00:00Z"}\nnot json\n`);
    await assert.rejects(() => readJsonlTail(bad), (err) => err.message.includes(bad) && /line 2/.test(err.message));
    assert.deepEqual(await readJsonlTail(path.join(root, 'none.jsonl')), []);

    const big = path.join(root, 'big.jsonl');
    const lines = Array.from({ length: 50 }, (_, i) => JSON.stringify({ i, pad: 'x'.repeat(40) }));
    fs.writeFileSync(big, lines.join('\n') + '\n');
    const tail = await readJsonlTail(big, 300);
    assert.ok(tail.length > 0 && tail.length < 50);
    assert.equal(tail[tail.length - 1].i, 49);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
