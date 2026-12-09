import { test, after } from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import tasksRouter from '../scripts/dashboard/server/routes/task/tasks.js';
import logsRouter from '../scripts/dashboard/server/routes/content/logs.js';
import taskCapability, { mapTaskStatus, formatSessionEvent } from '../scripts/dashboard/server/lib/capabilities/task.js';
import { makeApi } from './fixtures/capabilities/make-api.js';

// Real routers mounted on a throwaway data root (never the live D:\ExSecAI-Data
// root). NOTHING in this file calls POST .../run against the real router --
// that spawns the real supervisor for the task (spawnSupervisorForTask), which
// runs a real agent session. Real-router coverage is limited to actions that
// cannot spawn anything: list, status (read), and abort on a task that is NOT
// In Progress (the route's own 409 "not running" response, a safe no-op). The
// 'spend' action (run) is proved against a RECORDING fake api that never
// touches the router, per the task's explicit ban on starting a real run.

const fixturesDir = path.join(process.cwd(), 'test', 'fixtures', 'capabilities', 'task');

function mkDataRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-task-'));
  fs.mkdirSync(path.join(dir, 'TASKS'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  return dir;
}

/** Copy a fixture task .md (+ its _output dir, if any) into <dataRoot>/TASKS/. */
function plantTask(dataRoot, fileName) {
  fs.copyFileSync(path.join(fixturesDir, fileName), path.join(dataRoot, 'TASKS', fileName));
  const outName = fileName.replace(/\.md$/, '_output');
  const srcOut = path.join(fixturesDir, outName);
  if (fs.existsSync(srcOut)) {
    fs.cpSync(srcOut, path.join(dataRoot, 'TASKS', outName), { recursive: true });
  }
}

/** Write a minimal task .md directly -- for one-off statuses with no other fixture data. */
function writeTask(dataRoot, name, { title = 'Fixture Task', status = 'Pending', extra = '' } = {}) {
  const content = `# ${title}\n\nStatus: ${status}\nPriority: Medium\n${extra}\n\nBody.\n`;
  fs.writeFileSync(path.join(dataRoot, 'TASKS', name), content, 'utf8');
}

const servers = [];
function startServer(dataRoot) {
  const app = express();
  app.use(express.json());
  app.use('/api/tasks', tasksRouter(path.join(dataRoot, 'TASKS'), path.join(dataRoot, 'CONFIG'), null, { taskChanges: new EventEmitter() }));
  app.use('/api/logs', logsRouter(dataRoot, path.join(dataRoot, 'TASKS')));
  const server = app.listen(0);
  servers.push(server);
  const api = makeApi(`http://127.0.0.1:${server.address().port}`);
  return { api };
}

after(() => { for (const s of servers) s.close(); });

function ctxFor(dataRoot, api) {
  return { api, projectRoot: dataRoot, dataRoot };
}

/** Recording fake api for the 'spend' action test: never touches a real router. */
function fakeApi(handlers) {
  const calls = [];
  const api = async (method, p, body) => {
    calls.push({ method, path: p, body });
    const handler = handlers[`${method} ${p}`] || handlers[p];
    if (handler) return typeof handler === 'function' ? handler(body) : handler;
    throw new Error(`unexpected api call: ${method} ${p}`);
  };
  return { api, calls };
}

// ---------------------------------------------------------------------------
// mapTaskStatus -- pure mapping, mutation-checkable in isolation
// ---------------------------------------------------------------------------

test('mapTaskStatus -- covers every real Status: value', () => {
  assert.equal(mapTaskStatus('Pending'), 'submitted');
  assert.equal(mapTaskStatus('In Progress'), 'working');
  assert.equal(mapTaskStatus('Paused'), 'input_required');
  assert.equal(mapTaskStatus('Completed'), 'completed');
  assert.equal(mapTaskStatus('Failed'), 'failed');
  assert.equal(mapTaskStatus('Cancelled'), 'canceled');
  assert.equal(mapTaskStatus('Unknown'), 'submitted');
  assert.equal(mapTaskStatus('Something else entirely'), 'submitted');
});

// ---------------------------------------------------------------------------
// formatSessionEvent -- pure mapping used to build the job feed
// ---------------------------------------------------------------------------

test('formatSessionEvent -- plain .text, SDK content blocks, plain string content, fallback', () => {
  assert.deepEqual(formatSessionEvent({ role: 'assistant', text: 'hi' }), { who: 'assistant', text: 'hi' });
  assert.deepEqual(
    formatSessionEvent({ role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'tool_use', name: 'gmail_list' }] }),
    { who: 'assistant', text: 'a [tool: gmail_list]' },
  );
  assert.deepEqual(formatSessionEvent({ role: 'tool', content: 'raw text' }), { who: 'tool', text: 'raw text' });
  const fallback = formatSessionEvent({ type: 'weird', foo: 1 });
  assert.equal(fallback.who, 'weird');
  assert.match(fallback.text, /"foo":1/);
});

test('formatSessionEvent -- Pi session file shape: message wrapper, toolCall, toolResult, bookkeeping dropped', () => {
  // Shapes copied from a real Pi task session file (TASKS/<t>_output/<ts>_<uuid>.jsonl).
  assert.deepEqual(
    formatSessionEvent({ type: 'message', message: { role: 'assistant', content: [
      { type: 'thinking', thinking: 'hmm' },
      { type: 'text', text: 'Hello.' },
      { type: 'toolCall', id: 't1', name: 'bash', arguments: {} },
    ] } }),
    { who: 'assistant', text: 'Hello. [tool: bash]' },
  );
  assert.deepEqual(
    formatSessionEvent({ type: 'message', message: { role: 'toolResult', content: [{ type: 'text', text: 'big output' }] } }),
    { who: 'toolResult', text: '[tool result]' },
  );
  for (const type of ['session', 'model_change', 'thinking_level_change']) {
    assert.equal(formatSessionEvent({ type, id: 'x' }).text, '', `${type} must not reach the feed`);
  }
});

// ---------------------------------------------------------------------------
// Read actions against the REAL router
// ---------------------------------------------------------------------------

test('task.list -- no tasks yet', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const result = await taskCapability.actions.list.run({}, ctxFor(dataRoot, api));
  assert.equal(result.text, 'No tasks match.');
});

test('task.list -- real router, project and status filters reach the query string', async () => {
  const dataRoot = mkDataRoot();
  writeTask(dataRoot, 'a.md', { title: 'A', status: 'Pending' });
  fs.mkdirSync(path.join(dataRoot, 'TASKS', 'Work'), { recursive: true });
  // A subdirectory is only scanned as a project if it is registered here
  // (core/task-scanner.js#scanTasks); an unregistered "Work/" is silently
  // invisible to every task list, which is what this fixture is proving against.
  fs.writeFileSync(path.join(dataRoot, 'CONFIG', 'projects-config.json'), JSON.stringify({ Work: { enabled: true, order: 1 } }));
  writeTask(dataRoot, 'Work/b.md', { title: 'B', status: 'Completed' });
  const { api } = startServer(dataRoot);

  const all = await taskCapability.actions.list.run({}, ctxFor(dataRoot, api));
  assert.match(all.text, /2 task\(s\)/);

  const pendingOnly = await taskCapability.actions.list.run({ status: 'Pending' }, ctxFor(dataRoot, api));
  assert.match(pendingOnly.text, /1 task\(s\)/);
  assert.match(pendingOnly.text, /a\.md/);

  const workOnly = await taskCapability.actions.list.run({ project: 'Work' }, ctxFor(dataRoot, api));
  assert.match(workOnly.text, /1 task\(s\)/);
  assert.match(workOnly.text, /Work\/b\.md/);
});

test('task.status -- real router, project-qualified name round-trips through by-name/*', async () => {
  const dataRoot = mkDataRoot();
  fs.mkdirSync(path.join(dataRoot, 'TASKS', 'Work'), { recursive: true });
  writeTask(dataRoot, 'Work/my task.md', { title: 'My Task', status: 'Paused', extra: 'Agent: pi\nSchedule: daily\n' });
  const { api } = startServer(dataRoot);
  const result = await taskCapability.actions.status.run({ name: 'Work/my task.md' }, ctxFor(dataRoot, api));
  assert.match(result.text, /My Task/);
  assert.match(result.text, /status=Paused/);
  assert.match(result.text, /agent=pi/);
  assert.match(result.text, /schedule=daily/);
});

test('task.status -- unknown name propagates the route\'s 404 message', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  await assert.rejects(
    () => taskCapability.actions.status.run({ name: 'nope.md' }, ctxFor(dataRoot, api)),
    /Task not found/i,
  );
});

test('task.abort -- write action, real router, a task that is NOT In Progress is a safe 409', async () => {
  const dataRoot = mkDataRoot();
  writeTask(dataRoot, 'idle.md', { status: 'Pending' });
  const { api } = startServer(dataRoot);
  await assert.rejects(
    () => taskCapability.actions.abort.run({ name: 'idle.md' }, ctxFor(dataRoot, api)),
    /not running/i,
  );
});

// ---------------------------------------------------------------------------
// Spend action -- RECORDING fake api only, never a real run
// ---------------------------------------------------------------------------

test('task.run -- spend action calls exactly the by-name run route and returns a job', async () => {
  const { api, calls } = fakeApi({
    'POST /api/tasks/by-name/Work/my-task.md/run': () => ({ ok: true, message: 'Task Work/my-task.md set to Pending. Supervisor triggered.' }),
  });
  const result = await taskCapability.actions.run.run({ name: 'Work/my-task.md' }, ctxFor('/x', api));
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /api/tasks/by-name/Work/my-task.md/run']);
  assert.match(result.text, /Supervisor triggered/);
  assert.deepEqual(result.job, { id: 'Work/my-task.md' });
});

test('task.run -- describe() names the task and warns it spawns an agent session', () => {
  const text = taskCapability.actions.run.describe({ name: 'Work/my-task.md' });
  assert.match(text, /Work\/my-task\.md/);
  assert.match(text, /spawns an agent session/);
});

test('task.abort -- spend-free write action records exactly the abort route', async () => {
  const { api, calls } = fakeApi({
    'POST /api/tasks/by-name/Work/my-task.md/abort': () => ({ ok: true, killed: true, newStatus: 'Cancelled' }),
  });
  const result = await taskCapability.actions.abort.run({ name: 'Work/my-task.md' }, ctxFor('/x', api));
  assert.deepEqual(calls.map((c) => c.path), ['/api/tasks/by-name/Work/my-task.md/abort']);
  assert.match(result.text, /Cancelled/);
});

// ---------------------------------------------------------------------------
// job.snapshot / job.watch -- read straight off disk via TaskService
// ---------------------------------------------------------------------------

test('job.snapshot -- Pending maps to submitted, empty feed, run control', async () => {
  const dataRoot = mkDataRoot();
  writeTask(dataRoot, 'idle.md', { title: 'Idle One', status: 'Pending' });
  const snap = await taskCapability.job.snapshot('idle.md', { dataRoot });
  assert.equal(snap.capability, 'task');
  assert.equal(snap.status, 'submitted');
  assert.equal(snap.title, 'Idle One');
  assert.deepEqual(snap.feed, []);
  assert.equal(snap.result, undefined);
  assert.deepEqual(snap.controls, [{ action: 'run', label: 'Run now', risk: 'spend' }]);
  assert.equal(snap.page, '/tasks/by-name/idle.md');
});

test('job.snapshot -- In Progress maps to working, carries the session-event feed, abort control', async () => {
  const dataRoot = mkDataRoot();
  plantTask(dataRoot, 'running-task.md');
  const snap = await taskCapability.job.snapshot('running-task.md', { dataRoot });
  assert.equal(snap.status, 'working');
  assert.equal(snap.feed.length, 2);
  assert.equal(snap.feed[0].text, 'Starting the weekly digest.');
  assert.match(snap.feed[1].text, /tool: memory_search/);
  assert.deepEqual(snap.controls, [{ action: 'abort', label: 'Abort', risk: 'write' }]);
});

test('job.snapshot -- a working task whose new run has not logged its start shows no feed, not the previous run', async () => {
  // Measured end to end (2026-09-28): a task reads In Progress seconds before its
  // run logs session_start; until then the latest run in the trace is the finished one.
  const dataRoot = mkDataRoot();
  plantTask(dataRoot, 'running-task.md');
  const outDir = path.join(dataRoot, 'TASKS', 'running-task_output');
  const [sessionFile] = fs.readdirSync(outDir).filter((f) => f.endsWith('.jsonl'));
  fs.writeFileSync(path.join(outDir, 'trace.jsonl'), [
    { seq: 0, type: 'session_start', ts: '2026-09-28T13:13:45.808Z', sessionFile },
    { seq: 1, type: 'session_end', ts: '2026-09-28T13:13:50.253Z' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');

  const snap = await taskCapability.job.snapshot('running-task.md', { dataRoot });
  assert.equal(snap.status, 'working');
  assert.deepEqual(snap.feed, []);
});

test('job.snapshot -- Completed maps to completed, carries the result summary/duration/cost', async () => {
  const dataRoot = mkDataRoot();
  plantTask(dataRoot, 'completed-task.md');
  const snap = await taskCapability.job.snapshot('completed-task.md', { dataRoot });
  assert.equal(snap.status, 'completed');
  assert.deepEqual(snap.controls, []);
  assert.match(snap.result.text, /Summarized 4 emails/);
  assert.match(snap.result.text, /45s/);
  assert.match(snap.result.text, /\$0\.0231/);
  assert.equal(snap.endedAt, '2026-09-20T08:00:00.000Z');
});

test('job.snapshot -- Failed maps to failed', async () => {
  const dataRoot = mkDataRoot();
  writeTask(dataRoot, 'oops.md', { status: 'Failed' });
  const snap = await taskCapability.job.snapshot('oops.md', { dataRoot });
  assert.equal(snap.status, 'failed');
});

test('job.snapshot -- Cancelled maps to canceled', async () => {
  const dataRoot = mkDataRoot();
  writeTask(dataRoot, 'stopped.md', { status: 'Cancelled' });
  const snap = await taskCapability.job.snapshot('stopped.md', { dataRoot });
  assert.equal(snap.status, 'canceled');
});

test('job.snapshot -- Paused maps to input_required', async () => {
  const dataRoot = mkDataRoot();
  writeTask(dataRoot, 'paused.md', { status: 'Paused' });
  const snap = await taskCapability.job.snapshot('paused.md', { dataRoot });
  assert.equal(snap.status, 'input_required');
  assert.deepEqual(snap.controls, []); // neither run nor abort applies mid-pause
});

test('job.snapshot -- unknown name throws', async () => {
  const dataRoot = mkDataRoot();
  await assert.rejects(
    () => taskCapability.job.snapshot('does-not-exist.md', { dataRoot }),
    /Task not found/,
  );
});

test('job.snapshot -- feed lines are truncated at 2000 chars', async () => {
  const dataRoot = mkDataRoot();
  plantTask(dataRoot, 'running-task.md');
  const long = 'y'.repeat(2500);
  fs.appendFileSync(
    path.join(dataRoot, 'TASKS', 'running-task_output', '2026-09-28T13-13-44-744Z_c30d4911-55bb-43f8-b751-8dffee5d9b3c.jsonl'),
    JSON.stringify({ role: 'assistant', text: long }) + '\n',
  );
  const snap = await taskCapability.job.snapshot('running-task.md', { dataRoot });
  const last = snap.feed[snap.feed.length - 1];
  assert.equal(last.text.length, 2003); // 2000 chars + '...'
});

test('job.watch -- watches the whole TASKS directory, same as the "tasks" stream topic', () => {
  const dataRoot = mkDataRoot();
  const paths = taskCapability.job.watch('anything.md', { dataRoot });
  assert.deepEqual(paths, [path.join(dataRoot, 'TASKS')]);
});
