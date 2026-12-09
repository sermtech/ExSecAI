/**
 * Unit tests for the multiplexed stream hub.
 *
 * A browser allows six HTTP/1.1 connections per origin and the dashboard held
 * six EventSources open, so every later request queued. The hub collapses every
 * snapshot stream onto ONE SSE response: GET /api/stream?topics=a,b,c, with one
 * NAMED event per topic.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'events';
import express from 'express';
import { StreamHub, UnknownTopicError, splitTopic, descriptorOptions } from '../scripts/dashboard/server/lib/stream-hub.js';

// --- helpers ---------------------------------------------------------------

function openStream(port, query) {
  const controller = new AbortController();
  return fetch(`http://127.0.0.1:${port}/api/stream${query}`, { signal: controller.signal })
    .then((res) => ({ res, controller }));
}

function reader(res) {
  const rd = res.body.getReader();
  const decoder = new TextDecoder();
  const state = { buf: '' };
  state.readUntil = async (predicate, ms = 4000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (predicate(state.buf)) return state.buf;
      const { value, done } = await rd.read();
      if (done) break;
      state.buf += decoder.decode(value, { stream: true });
    }
    if (!predicate(state.buf)) assert.fail(`timed out waiting; buffer so far:\n${state.buf}`);
    return state.buf;
  };
  return state;
}

// --- registry --------------------------------------------------------------

test('splitTopic separates the topic name from its parameter', () => {
  assert.deepEqual(splitTopic('tasks'), { name: 'tasks', param: undefined });
  assert.deepEqual(splitTopic('tasks:Work'), { name: 'tasks', param: 'Work' });
  assert.deepEqual(splitTopic('ralph-loop-state:abc:def'), { name: 'ralph-loop-state', param: 'abc:def' });
});

test('register rejects a descriptor with no name or no compute, and duplicates', () => {
  const hub = new StreamHub();
  assert.throws(() => hub.register({ compute: () => 1 }), /name/);
  assert.throws(() => hub.register({ name: 'x' }), /compute/);
  assert.throws(() => hub.register({ name: 'a:b', compute: () => 1 }), /name/);
  hub.register({ name: 'ok', compute: () => 1 });
  assert.throws(() => hub.register({ name: 'ok', compute: () => 1 }), /already registered/);
  assert.deepEqual(hub.names(), ['ok']);
});

test('optionsFor threads the parameter through compute, watch and emitters', () => {
  const hub = new StreamHub();
  const emitter = new EventEmitter();
  hub.register({
    name: 'tasks',
    compute: (project) => ({ project: project ?? null }),
    watch: (project) => [`/tasks/${project ?? 'ALL'}`],
    emitters: (project) => [{ emitter, event: `change:${project ?? 'ALL'}` }],
    debounceMs: 42,
  });
  const opts = hub.optionsFor('tasks:Work');
  assert.deepEqual(opts.compute(), { project: 'Work' });
  assert.deepEqual(opts.watch, ['/tasks/Work']);
  assert.deepEqual(opts.emitters[0].event, 'change:Work');
  assert.equal(opts.debounceMs, 42);

  const bare = hub.optionsFor('tasks');
  assert.deepEqual(bare.compute(), { project: null });
  assert.deepEqual(bare.watch, ['/tasks/ALL']);
});

test('optionsFor throws UnknownTopicError for an unregistered name', () => {
  const hub = new StreamHub();
  assert.throws(() => hub.optionsFor('nope'), UnknownTopicError);
});

test('descriptorOptions is reusable by a single-topic route', () => {
  const descriptor = { name: 'commands', compute: () => ['a'], watch: ['/pids'] };
  const opts = descriptorOptions(descriptor, undefined);
  assert.deepEqual(opts.compute(), ['a']);
  assert.deepEqual(opts.watch, ['/pids']);
});

// --- multiplexed route -----------------------------------------------------

function buildApp() {
  const hub = new StreamHub();
  const tasksEvents = new EventEmitter();
  const schedulerEvents = new EventEmitter();
  const state = { tasks: [{ name: 't1' }], scheduler: { enabled: false }, boomTopicFails: true };

  hub.register({ name: 'tasks', compute: () => state.tasks, watch: tasksEvents, debounceMs: 10 });
  hub.register({ name: 'scheduler-status', compute: () => state.scheduler, watch: schedulerEvents, debounceMs: 10 });
  hub.register({
    name: 'boom',
    compute: () => { if (state.boomTopicFails) throw new Error('boom failed'); return { ok: true }; },
    watch: new EventEmitter(),
    debounceMs: 10,
  });

  const app = express();
  app.get('/api/stream', (req, res) => hub.handle(req, res));
  const server = app.listen(0);
  return { hub, server, port: server.address().port, tasksEvents, schedulerEvents, state };
}

test('the multiplexed route sends one NAMED initial snapshot per requested topic', async () => {
  const { server, port } = buildApp();
  const { res, controller } = await openStream(port, '?topics=tasks,scheduler-status');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const rd = reader(res);
  await rd.readUntil((b) => b.includes('event: tasks') && b.includes('event: scheduler-status'));
  assert.match(rd.buf, /event: tasks\ndata: \[\{"name":"t1"\}\]/);
  assert.match(rd.buf, /event: scheduler-status\ndata: \{"enabled":false\}/);
  controller.abort();
  await new Promise((r) => server.close(r));
});

test('a change on one topic re-emits only that topic', async () => {
  const { server, port, schedulerEvents, state } = buildApp();
  const { res, controller } = await openStream(port, '?topics=tasks,scheduler-status');
  const rd = reader(res);
  await rd.readUntil((b) => b.includes('event: tasks') && b.includes('event: scheduler-status'));
  const before = rd.buf;

  state.scheduler = { enabled: true };
  schedulerEvents.emit('change');
  await rd.readUntil((b) => b.includes('"enabled":true'));

  const added = rd.buf.slice(before.length);
  assert.match(added, /event: scheduler-status/);
  assert.ok(!added.includes('event: tasks'), `tasks must not re-emit; got:\n${added}`);
  controller.abort();
  await new Promise((r) => server.close(r));
});

test('an unknown topic is a 400 and never opens a stream', async () => {
  const { server, port } = buildApp();
  const res = await fetch(`http://127.0.0.1:${port}/api/stream?topics=tasks,not-a-topic`);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /not-a-topic/);
  await new Promise((r) => server.close(r));
});

test('a missing topics parameter is a 400', async () => {
  const { server, port } = buildApp();
  const res = await fetch(`http://127.0.0.1:${port}/api/stream`);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /topics/);
  await new Promise((r) => server.close(r));
});

test('one topic whose compute throws does not kill the other topics', async () => {
  const { server, port, tasksEvents, state } = buildApp();
  const { res, controller } = await openStream(port, '?topics=boom,tasks');
  const rd = reader(res);
  await rd.readUntil((b) => b.includes('event: snapshot_error:boom') && b.includes('event: tasks'));
  assert.match(rd.buf, /event: snapshot_error:boom\ndata: \{"topic":"boom","message":"boom failed"\}/);

  // The healthy topic keeps streaming afterwards.
  state.tasks = [{ name: 't2' }];
  tasksEvents.emit('change');
  await rd.readUntil((b) => b.includes('"name":"t2"'));
  controller.abort();
  await new Promise((r) => server.close(r));
});

test('closing the connection removes every watcher for every topic', async () => {
  const { server, port, tasksEvents, schedulerEvents } = buildApp();
  const { res, controller } = await openStream(port, '?topics=tasks,scheduler-status');
  const rd = reader(res);
  await rd.readUntil((b) => b.includes('event: tasks') && b.includes('event: scheduler-status'));
  assert.equal(tasksEvents.listenerCount('change'), 1);
  assert.equal(schedulerEvents.listenerCount('change'), 1);

  controller.abort();
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && (tasksEvents.listenerCount('change') || schedulerEvents.listenerCount('change'))) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(tasksEvents.listenerCount('change'), 0);
  assert.equal(schedulerEvents.listenerCount('change'), 0);
  await new Promise((r) => server.close(r));
});

test('duplicate topics in the query are collapsed to one subscription', async () => {
  const { server, port, tasksEvents } = buildApp();
  const { res, controller } = await openStream(port, '?topics=tasks,tasks,tasks');
  const rd = reader(res);
  await rd.readUntil((b) => b.includes('event: tasks'));
  assert.equal(tasksEvents.listenerCount('change'), 1);
  assert.equal((rd.buf.match(/event: tasks\n/g) || []).length, 1);
  controller.abort();
  await new Promise((r) => server.close(r));
});

test('topics may also be repeated query parameters', async () => {
  const { server, port } = buildApp();
  const { res, controller } = await openStream(port, '?topics=tasks&topics=scheduler-status');
  const rd = reader(res);
  await rd.readUntil((b) => b.includes('event: tasks') && b.includes('event: scheduler-status'));
  controller.abort();
  await new Promise((r) => server.close(r));
});

// --- one shared source per topic (2026-10-07) ------------------------------
//
// Each connection used to build its OWN source per topic, so N open tabs and a
// phone meant N computes per change -- and, for the file-watched `tasks` and
// `schedule` topics, N chokidar watchers over all of TASKS/ re-running
// scanTasks on every log line a running task wrote. A topic now has ONE
// source, shared by every connection that asks for it.

function buildCountingApp() {
  const hub = new StreamHub();
  const events = new EventEmitter();
  const state = { value: 1, computes: 0 };
  hub.register({
    name: 'counted',
    compute: () => { state.computes += 1; return { value: state.value }; },
    watch: events,
    debounceMs: 10,
  });
  const app = express();
  app.get('/api/stream', (req, res) => hub.handle(req, res));
  const server = app.listen(0);
  return { server, port: server.address().port, events, state };
}

test('two connections on one topic share ONE compute per change', async () => {
  const { server, port, events, state } = buildCountingApp();
  const a = await openStream(port, '?topics=counted');
  const ra = reader(a.res);
  await ra.readUntil((b) => b.includes('"value":1'));
  const b = await openStream(port, '?topics=counted');
  const rb = reader(b.res);
  await rb.readUntil((buf) => buf.includes('"value":1'));
  assert.equal(state.computes, 1, 'the second connection is served the last snapshot, not a recompute');

  state.value = 2;
  events.emit('change');
  await ra.readUntil((buf) => buf.includes('"value":2'));
  await rb.readUntil((buf) => buf.includes('"value":2'));
  assert.equal(state.computes, 2, 'one change, one compute, however many connections');

  a.controller.abort();
  b.controller.abort();
  await new Promise((r) => server.close(r));
});

test('the shared source outlives one connection and closes with the last', async () => {
  const { server, port, events, state } = buildCountingApp();
  const a = await openStream(port, '?topics=counted');
  await reader(a.res).readUntil((buf) => buf.includes('"value":1'));
  const b = await openStream(port, '?topics=counted');
  const rb = reader(b.res);
  await rb.readUntil((buf) => buf.includes('"value":1'));
  assert.equal(events.listenerCount('change'), 1, 'one subscription for two connections');

  a.controller.abort();
  await new Promise((r) => setTimeout(r, 100));
  state.value = 3;
  events.emit('change');
  await rb.readUntil((buf) => buf.includes('"value":3'));

  b.controller.abort();
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && events.listenerCount('change') > 0) await new Promise((r) => setTimeout(r, 25));
  assert.equal(events.listenerCount('change'), 0, 'the last connection closing closes the source');
  await new Promise((r) => server.close(r));
});

test('a connection joining after a failed compute is told about the failure', async () => {
  const hub = new StreamHub();
  hub.register({ name: 'broken', compute: () => { throw new Error('still broken'); }, watch: new EventEmitter(), debounceMs: 10 });
  const app = express();
  app.get('/api/stream', (req, res) => hub.handle(req, res));
  const server = app.listen(0);
  const port = server.address().port;
  const a = await openStream(port, '?topics=broken');
  await reader(a.res).readUntil((buf) => buf.includes('snapshot_error:broken'));
  const b = await openStream(port, '?topics=broken');
  await reader(b.res).readUntil((buf) => buf.includes('"message":"still broken"'));
  a.controller.abort();
  b.controller.abort();
  await new Promise((r) => server.close(r));
});
