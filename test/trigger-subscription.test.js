/**
 * Trigger subscriptions (plan docs/plans/2026-11-02-gm-super-agent-router.md, P4): the
 * table, the worker delivery, and the trigger daemon's pass-through. The daemon runs for
 * real on a temp project root; only the Gmail poll and the supervisor spawn are faked.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  createSubscriptionStore, createWorkerDelivery, parseWorkerHandle, SUBSCRIPTION_FILE,
} from '../scripts/dashboard/server/lib/trigger-subscriptions.js';
import { ChatNotFoundError } from '../scripts/dashboard/server/lib/chat-kinds.js';
import { createTriggerDaemon, summarizeTriggerPayload } from '../scripts/dashboard/server/lib/trigger-daemon.js';

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2026-11-03T10:00:00Z');
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

// --- the table ---

test('store: subscribe, list, active, replace (one row per task), unsubscribe; survives a reload', async () => {
  const dir = tmp('subs-');
  const store = await createSubscriptionStore({ dir });
  await store.subscribe({ task: 'a.md', worker: 'general/general/c1', hours: 2 }, T0);
  await store.subscribe({ task: 'b.md', worker: 'thread/ws1/t1', hours: 1 }, T0);
  const row = await store.subscribe({ task: 'a.md', worker: 'workspace/ws1/c2', hours: 4 }, T0 + 1000);
  assert.deepEqual(row, { task: 'a.md', worker: 'workspace/ws1/c2', subscribedAt: T0 + 1000, expiresAt: T0 + 1000 + 4 * HOUR });
  assert.deepEqual(store.list(T0 + 1000).map((r) => [r.task, r.worker]), [['a.md', 'workspace/ws1/c2'], ['b.md', 'thread/ws1/t1']]);
  assert.equal(store.active('a.md', T0 + 1000).worker, 'workspace/ws1/c2');
  assert.equal(store.active('nope.md', T0), null);

  const reloaded = await createSubscriptionStore({ dir });
  assert.equal(reloaded.active('a.md', T0 + 1000).worker, 'workspace/ws1/c2');
  assert.equal(await store.unsubscribe('b.md', T0), true);
  assert.equal(await store.unsubscribe('b.md', T0), false);
  assert.deepEqual((await createSubscriptionStore({ dir })).list(T0).map((r) => r.task), ['a.md']);
});

test('store: an expired row is hidden at once and pruned from the file by the next write', async () => {
  const dir = tmp('subs-');
  const store = await createSubscriptionStore({ dir });
  await store.subscribe({ task: 'a.md', worker: 'general/general/c1', hours: 1 }, T0);
  assert.equal(store.active('a.md', T0 + HOUR - 1).task, 'a.md');
  assert.equal(store.active('a.md', T0 + HOUR), null);
  assert.deepEqual(store.list(T0 + HOUR), []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, SUBSCRIPTION_FILE), 'utf8')).subscriptions.length, 1, 'not pruned by a read');
  await store.subscribe({ task: 'b.md', worker: 'general/general/c2', hours: 1 }, T0 + 2 * HOUR);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, SUBSCRIPTION_FILE), 'utf8')).subscriptions.map((r) => r.task), ['b.md']);
});

test('store: a corrupt or foreign file THROWS at creation; a relative dir is refused', async () => {
  for (const content of ['{not json', '{"v":2,"subscriptions":[]}', '{"v":1,"subscriptions":[{"task":"a.md"}]}', 'null']) {
    const dir = tmp('subs-');
    fs.writeFileSync(path.join(dir, SUBSCRIPTION_FILE), content);
    await assert.rejects(() => createSubscriptionStore({ dir }), undefined, content);
  }
  await assert.rejects(() => createSubscriptionStore({ dir: 'relative' }), /absolute dir/);
});

test('store: a bad handle, task or hours is a 400 and nothing is written', async () => {
  const dir = tmp('subs-');
  const store = await createSubscriptionStore({ dir });
  for (const bad of [
    { task: 'a.md', worker: 'general/c1', hours: 1 },
    { task: 'a.md', worker: 'a/b/c/d', hours: 1 },
    { task: 'a.md', worker: 'a/ /c', hours: 1 },
    { task: 'a.md', worker: undefined, hours: 1 },
    { task: '', worker: 'general/general/c1', hours: 1 },
    { task: 'a.md', worker: 'general/general/c1', hours: 0 },
    { task: 'a.md', worker: 'general/general/c1', hours: 169 },
    { task: 'a.md', worker: 'general/general/c1', hours: 1.5 },
    { task: 'a.md', worker: 'general/general/c1', hours: '2' },
  ]) {
    await assert.rejects(() => store.subscribe(bad, T0), (err) => err.status === 400, JSON.stringify(bad));
  }
  assert.equal(fs.existsSync(path.join(dir, SUBSCRIPTION_FILE)), false);
  assert.deepEqual(parseWorkerHandle('thread/ws1/t1'), { type: 'thread', workspaceId: 'ws1', threadId: 't1' });
  assert.deepEqual(parseWorkerHandle('workspace/ws1/c1'), { type: 'chat', kind: 'workspace', projectId: 'ws1', chatId: 'c1' });
});

// --- worker delivery ---

function fakeWorld() {
  const delivered = [];
  const chats = new Map();   // "kind/project/chat" -> { archived }
  const kind = (name) => ({
    info: ({ projectId, chatId }) => {
      const c = chats.get(`${name}/${projectId}/${chatId}`);
      if (!c) throw new ChatNotFoundError('no such chat');
      return c;
    },
    deliver: async (ref, msg) => { delivered.push([name, ref.projectId, ref.chatId, msg]); },
  });
  const threads = { live: new Map(), status: {}, steers: [] };
  const delivery = createWorkerDelivery({
    kinds: { general: kind('general'), workspace: kind('workspace') },
    threadManager: {
      live: threads.live,
      wsManager: { get: (id) => (id === 'ws1' ? { directory: 'd' } : null) },
      steer: (ws, id, text) => threads.steers.push([ws, id, text]),
    },
    readThread: (dir, id) => (threads.status[id] ? { status: threads.status[id] } : null),
  });
  return { delivered, chats, threads, delivery };
}

test('delivery: a chat is live when found and not archived; a thread when it has a session and is running', async () => {
  const w = fakeWorld();
  w.chats.set('general/general/c1', { archived: false });
  w.chats.set('workspace/ws1/c2', { archived: true });
  assert.equal(w.delivery.isLive('general/general/c1'), true);
  assert.equal(w.delivery.isLive('workspace/ws1/c2'), false, 'archived');
  assert.equal(w.delivery.isLive('workspace/ws1/gone'), false);
  assert.equal(w.delivery.isLive('other/ws1/c1'), false, 'unknown kind');
  w.threads.live.set('t1', { workspaceId: 'ws1' });
  assert.equal(w.delivery.isLive('thread/ws1/t1'), false, 'no status on disk');
  w.threads.status.t1 = 'running';
  assert.equal(w.delivery.isLive('thread/ws1/t1'), true);
  assert.equal(w.delivery.isLive('thread/ws9/t1'), false, 'session belongs to another workspace');
  w.threads.status.t1 = 'needs_review';
  assert.equal(w.delivery.isLive('thread/ws1/t1'), false, 'parked');
  assert.throws(() => w.delivery.isLive('bad'), (err) => err.status === 400);

  await w.delivery.deliver('general/general/c1', 'hello');
  assert.deepEqual(w.delivered, [['general', 'general', 'c1', { text: 'hello', tag: '[From trigger daemon]' }]]);
  await w.delivery.deliver('thread/ws1/t1', 'steer me');
  assert.deepEqual(w.threads.steers, [['ws1', 't1', 'steer me']]);
});

// --- the daemon ---

const EMAIL_TASK = 'Status: Pending\nAgent: x\nTrigger: email\nTrigger Account: a@b.com\nTrigger Match: is:unread\nTrigger Poll: 5m\n\n# Watch\n';
const HOOK_TASK = 'Status: Pending\nAgent: x\nTrigger: webhook\nTrigger Token: tok-abcdef-1234\n\n# Hook\n';

/** A project root with the task, an already-primed email state, a real store and a fake worker. */
async function daemonRig(file, content, { mail = [] } = {}) {
  const root = tmp('subs-daemon-');
  const tasksDir = path.join(root, 'TASKS');
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(tasksDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(tasksDir, file), content);
  const stateDir = path.join(root, 'MEMORY', 'triggers');
  fs.mkdirSync(stateDir, { recursive: true });
  const stateFile = path.join(stateDir, `${file}.state.json`);
  fs.writeFileSync(stateFile, JSON.stringify({ seenIds: [], lastPoll: '2026-11-03T00:00:00Z', lastFired: null, armedAt: '2026-11-03T00:00:00Z', lastSeq: 0 }));

  const store = await createSubscriptionStore({ dir: path.join(root, 'CAPABILITIES') });
  const log = { spawned: [], delivered: [], liveWorkers: new Set(), mail };
  const daemon = createTriggerDaemon(root, tasksDir, configDir, {
    pollEmailSource: async () => log.mail,
    pollStoreSeq: async () => ({ count: log.mail.length, maxSeq: log.mail.length }),
    spawnSupervisor: (name) => { log.spawned.push(name); return new EventEmitter(); },
    subscriptions: store,
    delivery: {
      isLive: (w) => log.liveWorkers.has(w),
      deliver: async (w, text) => {
        log.delivered.push([w, text]);
        if (log.onDeliver) await log.onDeliver(w);
        if (log.failDelivery) throw new Error('chat was deleted before the note was delivered');
      },
    },
  });
  daemon.start();
  const state = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  return { daemon, store, log, state, file };
}

const MAIL = [{ id: 'm1', from: 'ann@x.org', subject: 'Venue', snippet: 'Can we  move\nit to 7?' }];

test('daemon: subscribed + live worker -> one delivery, no spawn, state advanced, no second delivery for the same mail', async () => {
  const r = await daemonRig('watch.md', EMAIL_TASK, { mail: MAIL });
  try {
    r.log.liveWorkers.add('general/general/c1');
    await r.store.subscribe({ task: r.file, worker: 'general/general/c1', hours: 1 }, Date.now());
    await r.daemon.pollNow(r.file);
    assert.deepEqual(r.log.spawned, []);
    assert.equal(r.log.delivered.length, 1);
    assert.equal(r.log.delivered[0][0], 'general/general/c1');
    assert.equal(r.log.delivered[0][1], '[Trigger event] watch.md: 1 new email(s)\n- from ann@x.org | Venue | Can we move it to 7?');
    assert.deepEqual(r.state().seenIds, ['m1']);
    assert.ok(r.state().lastFired, 'lastFired recorded as a fire would');
    await r.daemon.pollNow(r.file);
    assert.equal(r.log.delivered.length, 1, 'same mail is not delivered twice');
    assert.deepEqual(r.log.spawned, []);
    assert.ok(r.store.active(r.file, Date.now()), 'the subscription stays');
  } finally { r.daemon.stop(); }
});

test('daemon: subscribed but the worker is not live -> row removed (and persisted), the task fires normally', async () => {
  const r = await daemonRig('watch.md', EMAIL_TASK, { mail: MAIL });
  try {
    await r.store.subscribe({ task: r.file, worker: 'general/general/gone', hours: 1 }, Date.now());
    await r.daemon.pollNow(r.file);
    assert.deepEqual(r.log.spawned, [r.file]);
    assert.deepEqual(r.log.delivered, []);
    assert.equal(r.store.active(r.file, Date.now()), null);
    // The removal is saved without blocking the fire; wait for the file.
    for (let i = 0; i < 100 && JSON.parse(fs.readFileSync(r.store.file, 'utf8')).subscriptions.length; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(JSON.parse(fs.readFileSync(r.store.file, 'utf8')).subscriptions.length, 0);
    assert.deepEqual(r.state().seenIds, ['m1']);
  } finally { r.daemon.stop(); }
});

test('daemon: a delivery that FAILS loses no event -- the row is removed and the task fires with it', async () => {
  const r = await daemonRig('watch.md', EMAIL_TASK, { mail: MAIL });
  try {
    r.log.liveWorkers.add('general/general/c1');
    r.log.failDelivery = true;
    await r.store.subscribe({ task: r.file, worker: 'general/general/c1', hours: 1 }, Date.now());
    await r.daemon.pollNow(r.file);
    for (let i = 0; i < 100 && r.log.spawned.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(r.log.delivered.length, 1, 'the delivery was tried');
    assert.deepEqual(r.log.spawned, [r.file], 'then the task ran on the same event');
    assert.equal(r.store.active(r.file, Date.now()), null, 'the subscription is gone');
  } finally { r.daemon.stop(); }
});

test('daemon: a failed delivery does not remove a NEWER subscription made while it waited; the event goes to that worker', async () => {
  const r = await daemonRig('watch.md', EMAIL_TASK, { mail: MAIL });
  try {
    r.log.liveWorkers.add('general/general/old');
    r.log.liveWorkers.add('general/general/new');
    r.log.failDelivery = true;
    r.log.onDeliver = async (w) => {
      if (w !== 'general/general/old') { r.log.failDelivery = false; return; }
      await r.store.subscribe({ task: r.file, worker: 'general/general/new', hours: 1 }, Date.now());
    };
    await r.store.subscribe({ task: r.file, worker: 'general/general/old', hours: 1 }, Date.now());
    await r.daemon.pollNow(r.file);
    for (let i = 0; i < 100 && r.log.delivered.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(r.log.delivered.map(([w]) => w), ['general/general/old', 'general/general/new']);
    assert.equal(r.store.active(r.file, Date.now())?.worker, 'general/general/new', 'the newer subscription stays');
    assert.deepEqual(r.log.spawned, [], 'the new worker took it, nothing spawned');
  } finally { r.daemon.stop(); }
});

test('daemon: an unsubscribed task, and an expired subscription, spawn as today', async () => {
  const r = await daemonRig('watch.md', EMAIL_TASK, { mail: MAIL });
  try {
    await r.daemon.pollNow(r.file);
    assert.deepEqual(r.log.spawned, [r.file]);
    assert.deepEqual(r.log.delivered, []);
  } finally { r.daemon.stop(); }
  const x = await daemonRig('watch.md', EMAIL_TASK, { mail: MAIL });
  try {
    x.log.liveWorkers.add('general/general/c1');
    await x.store.subscribe({ task: x.file, worker: 'general/general/c1', hours: 1 }, Date.now() - 2 * HOUR);
    await x.daemon.pollNow(x.file);
    assert.deepEqual(x.log.spawned, [x.file]);
    assert.deepEqual(x.log.delivered, []);
  } finally { x.daemon.stop(); }
});

test('daemon: a webhook event for a subscribed task is delivered with the body (cut at 1500 chars), no spawn', async () => {
  const r = await daemonRig('hook.md', HOOK_TASK);
  try {
    r.log.liveWorkers.add('thread/ws1/t1');
    await r.store.subscribe({ task: r.file, worker: 'thread/ws1/t1', hours: 1 }, Date.now());
    const res = r.daemon.fireByToken('tok-abcdef-1234', { note: 'x'.repeat(5000) });
    assert.equal(res.ok, true);
    assert.deepEqual(r.log.spawned, []);
    assert.equal(r.log.delivered.length, 1);
    assert.ok(r.log.delivered[0][1].startsWith('[Trigger event] hook.md: webhook body {"note":"xxx'));
    assert.equal(r.log.delivered[0][1].length, 1500);
    assert.ok(r.state().lastFired);
    r.log.liveWorkers.clear();
    assert.equal(r.daemon.fireByToken('tok-abcdef-1234', { n: 1 }).ok, true);
    assert.deepEqual(r.log.spawned, [r.file], 'worker gone: fires normally');
  } finally { r.daemon.stop(); }
});

test('daemon: subscriptions and delivery must be given together; hasTrigger names registered trigger tasks', async () => {
  const root = tmp('subs-daemon-');
  const store = await createSubscriptionStore({ dir: path.join(root, 'CAPABILITIES') });
  assert.throws(() => createTriggerDaemon(root, root, root, { subscriptions: store }), /given together/);
  const r = await daemonRig('hook.md', HOOK_TASK);
  try {
    assert.equal(r.daemon.hasTrigger('hook.md'), true);
    assert.equal(r.daemon.hasTrigger('other.md'), false);
  } finally { r.daemon.stop(); }
});

test('summarizeTriggerPayload: count plus each message for email, bounded to 1500 characters', () => {
  const messages = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, from: `p${i}@x.org`, subject: `S${i}`, snippet: 'y'.repeat(400) }));
  const text = summarizeTriggerPayload('t.md', { type: 'email', count: 30, messages });
  assert.ok(text.startsWith('[Trigger event] t.md: 30 new email(s)\n- from p0@x.org | S0 | yyy'));
  assert.equal(text.length, 1500);
});
