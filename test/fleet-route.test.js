/**
 * routes/workspace/fleet.js -- /api/fleet over real HTTP (plan
 * docs/plans/2026-10-21-general-manager.md, step A3). Real chat-kind adapters, pool,
 * managers and stores on temp roots, faked only at the backend boundary
 * (test/fixtures/chat-kinds-env.js); activity is a fake snapshot the test sets.
 * Pi AND Claude Code chats in BOTH kinds.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import fleetRouter from '../scripts/dashboard/server/routes/workspace/fleet.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { createAgentChat, updateAgentChat, appendAgentEvent, buildAgentTranscript, readAgentChat } from '../scripts/dashboard/server/lib/agent-store.js';
import { createSubscriptionStore, createWorkerDelivery } from '../scripts/dashboard/server/lib/trigger-subscriptions.js';
import { initModelCatalog } from '../scripts/core/model-catalog.js';
import { ServiceError } from '../scripts/core/service-error.js';
import { ChatNotFoundError } from '../scripts/dashboard/server/lib/chat-kinds.js';
import { HARNESSES, until, general, workspace } from './fixtures/chat-kinds-env.js';
import { saveRunReport } from '../scripts/core/run-outbox.js';

const CATALOG = ['zen/big-pickle'].map((s) => ({ provider: s.split('/')[0], id: s.split('/')[1] }));
await initModelCatalog('unused', {
  buildInfra: async () => ({ modelRegistry: { getAll: () => CATALOG, find: (p, id) => CATALOG.find((m) => m.provider === p && m.id === id) } }),
});

const HOUR = 60 * 60 * 1000;
const subs = await createSubscriptionStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-route-subs-')) });
const servers = [];
after(() => { for (const s of servers) s.close(); });

/** Both kinds, a server on port 0, and a settable activity snapshot. */
function env({ bootedAgo = HOUR, outbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-route-outbox-')), taskFinished } = {}) {
  const g = general();
  const w = workspace();
  const activity = { chats: {} };
  const finishedRuns = [];
  /** What the agent kind's `ask` was called with; a set `refusal` makes it throw. */
  const asks = [];
  const askState = { refusal: null };
  const shows = [];
  /** What the chat socket's requestShow does; a set `refusal` makes it throw its 409. */
  const showState = { refusal: null };
  /** Threads the fake manager knows: id -> status; `live` ids have a session. */
  const threads = { status: {}, live: new Map(), steers: [] };
  const triggerTasks = new Set(['watch-inbox.md']);
  const delivery = createWorkerDelivery({
    kinds: { general: g.kind, workspace: w.kind },
    threadManager: {
      live: threads.live,
      wsManager: { get: (id) => (id === 'ws1' ? { directory: 'unused' } : null) },
      steer: (ws, id, text) => threads.steers.push([ws, id, text]),
    },
    readThread: (dir, id) => (threads.status[id] ? { status: threads.status[id] } : null),
  });
  // `outbox`: where the supervisor writes every run report (core/run-outbox.js); pass one to play a restart.
  const outboxLogs = [];
  const app = express();
  app.use(express.json());
  const router = fleetRouter({
    runOutboxDir: outbox,
    runOutboxLog: (line) => outboxLogs.push(line),
    kinds: {
      general: g.kind,
      workspace: w.kind,
      agent: { list: async () => [], ask: async (slug, a) => { if (askState.refusal) throw askState.refusal; asks.push([slug, a]); return { chatId: 'c1', messageId: 'm1', created: false }; } },
    },
    activity: () => activity,
    ledger: { chatCostTotals: async () => new Map() },
    bootedAt: Date.now() - bootedAgo,
    taskFinished: taskFinished ?? ((run) => { finishedRuns.push(run); }),
    show: (chatId, key) => {
      if (showState.refusal) throw new ServiceError(showState.refusal, 409);
      shows.push([chatId, key]);
    },
    subscriptions: subs,
    delivery,
    hasTrigger: (task) => triggerTasks.has(task),
  });
  app.use('/api/fleet', router);
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/fleet`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  return { g, w, activity, call, finishedRuns, asks, askState, shows, showState, threads, outbox, outboxLogs, drainRunOutbox: router.drainRunOutbox };
}

/** A chat of `harness` in `kind`, with one exchange said. Returns its route path. */
function seed(e, kind, harness, said = [['user', 'hi'], ['assistant', 'hello']]) {
  if (kind === 'general') {
    const id = e.g.chat(harness, { messages: said.map(([role, content], i) => ({ id: `m${i}`, role, content })) });
    return { kind, projectId: 'general', chatId: id, path: `/general/general/${id}` };
  }
  const chat = createAgentChat(e.w.dir, { backend: harness });
  for (const [role, text] of said) appendAgentEvent(e.w.dir, chat.id, { type: role === 'user' ? 'user_message' : 'assistant_message', text });
  return { kind, projectId: 'ws1', chatId: chat.id, path: `/workspace/ws1/${chat.id}` };
}

/** The persisted user messages of a seeded chat. */
function userMessages(e, c) {
  const all = c.kind === 'general' ? chatStore.loadChat(e.g.root, c.chatId).messages : buildAgentTranscript(e.w.dir, c.chatId);
  return all.filter((m) => m.role === 'user').map((m) => m.content);
}

test('GET /api/fleet: Pi and Claude Code chats in General and a workspace, live state joined, exclude honoured', async () => {
  const e = env();
  const chats = {};
  for (const kind of ['general', 'workspace']) for (const h of HARNESSES) chats[`${kind}:${h}`] = seed(e, kind, h);
  const running = chats['workspace:claude-code'];
  e.activity.chats[`ws1/${running.chatId}`] = { state: 'running', startedAt: Date.now() - 5000, lastAction: 'Bash npm test', errorText: null };
  const gm = chats['general:pi'];
  const { status, body } = await e.call('GET', `?exclude=general/${gm.chatId}`);
  assert.equal(status, 200);
  assert.equal(body.stateUnknown, false);
  assert.deepEqual(body.rows.map((r) => [r.kind, r.backend]).sort(), [['general', 'claude-code'], ['workspace', 'claude-code'], ['workspace', 'pi']]);
  assert.deepEqual([body.rows[0].chatId, body.rows[0].state, body.rows[0].lastAction], [running.chatId, 'running', 'Bash npm test']);
  assert.ok(body.rows.every((r) => r.tail.length === 2 && r.tail.at(-1).content === 'hello'), 'default tail of 2, through the adapters');
  assert.equal((await e.call('GET', '?tail=0')).body.rows.every((r) => r.tail.length === 0), true);
  assert.deepEqual((await e.call('GET', '?project=One')).body.rows.map((r) => r.projectId), ['ws1', 'ws1']);
});

test('GET /api/fleet refusals: bad scope / tail / since are 400, an unknown project 404', async () => {
  const e = env();
  for (const q of ['?scope=x', '?tail=21', '?tail=abc', '?since=yesterdayish']) assert.equal((await e.call('GET', q)).status, 400, q);
  const r = await e.call('GET', '?project=Nope');
  assert.equal(r.status, 404);
  assert.match(r.body.error, /known: General, One/);
});

test('GET /api/fleet within 5 min of boot: quiet chats read "unknown"', async () => {
  const e = env({ bootedAgo: 1000 });
  seed(e, 'general', 'pi');
  const { body } = await e.call('GET', '');
  assert.equal(body.stateUnknown, true);
  assert.deepEqual(body.rows.map((r) => r.state), ['unknown']);
});

test('GET tail: default 6 x 400, bounds refused 400, unknown kind / project / chat 404', async () => {
  const e = env();
  const said = [];
  for (let i = 0; i < 10; i++) said.push(['user', `q${i}`], ['assistant', 'a'.repeat(900)]);
  for (const kind of ['general', 'workspace']) {
    const c = seed(e, kind, 'claude-code', said);
    const { status, body } = await e.call('GET', `${c.path}/tail`);
    assert.equal(status, 200, kind);
    assert.deepEqual([body.messages.length, body.omitted, body.messages.at(-1).content.length], [6, 14, 400]);
    assert.equal((await e.call('GET', `${c.path}/tail?last=3&maxChars=10`)).body.messages.length, 3);
    assert.equal((await e.call('GET', `${c.path}/tail?last=21`)).status, 400);
    assert.equal((await e.call('GET', `${c.path}/tail?maxChars=0`)).status, 400);
  }
  assert.equal((await e.call('GET', '/thread/x/y/tail')).status, 404);
  assert.equal((await e.call('GET', '/general/general/chat-1-nosuch/tail')).status, 404);
  assert.equal((await e.call('GET', '/workspace/ws1/ac-nosuch-0000/tail')).status, 404);
  assert.equal((await e.call('GET', '/workspace/nows/ac-nosuch-0000/tail')).status, 404);
});

for (const kind of ['general', 'workspace']) {
  for (const harness of HARNESSES) {
    test(`POST message (${kind}, ${harness}): 202, then the TAGGED message lands in that chat`, async () => {
      const e = env();
      const c = seed(e, kind, harness);
      const { status, body } = await e.call('POST', `${c.path}/message`, { text: 'status please' });
      assert.deepEqual([status, body.accepted, body.key, body.whenTurnEnds], [202, true, `${c.projectId}/${c.chatId}`, false]);
      const tagged = '[From Chief]\nstatus please';
      await until(() => userMessages(e, c).includes(tagged), 'the tagged message persisted');
      if (kind === 'general' && harness === 'pi') {
        await until(() => e.g.sessions.some((s) => s.prompts.length), 'the pi prompt');
        e.g.sessions.find((s) => s.prompts.length).finish('ok');
      }
      if (kind === 'general' && harness === 'claude-code') {
        await until(() => e.g.claudes.some((b) => b.calls.prompts.length), 'the claude prompt');
        assert.equal(e.g.claudes[0].calls.prompts[0].text, tagged);
      }
    });
  }
}

test('POST message refusals: empty text 400, unknown kind / chat 404, archived 409, the sender\'s own chat 409', async () => {
  const e = env();
  const g = seed(e, 'general', 'claude-code');
  const w = seed(e, 'workspace', 'pi');
  assert.equal((await e.call('POST', `${g.path}/message`, { text: '   ' })).status, 400);
  assert.equal((await e.call('POST', `${g.path}/message`, {})).status, 400);
  assert.equal((await e.call('POST', '/thread/x/y/message', { text: 'hi' })).status, 404);
  assert.equal((await e.call('POST', '/general/general/chat-1-nosuch/message', { text: 'hi' })).status, 404);
  assert.equal((await e.call('POST', `/general/ws1/${g.chatId}/message`, { text: 'hi' })).status, 404, 'a General chat under a workspace id');
  chatStore.setArchived(e.g.root, g.chatId, true);
  updateAgentChat(e.w.dir, w.chatId, { archived: true });
  for (const c of [g, w]) {
    const r = await e.call('POST', `${c.path}/message`, { text: 'hi' });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /archived/);
  }
  const own = seed(e, 'general', 'pi');
  const r = await e.call('POST', `${own.path}/message`, { text: 'hi', from: `general/${own.chatId}` });
  assert.deepEqual([r.status, /own chat/.test(r.body.error)], [409, true]);
  assert.deepEqual(userMessages(e, own), ['hi'], 'nothing was delivered');
});

test('POST show: asks the tab of the CALLER to open the target when its turn ends (202)', async () => {
  const e = env();
  const gm = seed(e, 'general', 'pi');
  const target = seed(e, 'workspace', 'claude-code');
  const r = await e.call('POST', `${target.path}/show`, { from: `general/${gm.chatId}` });
  assert.equal(r.status, 202);
  assert.deepEqual(r.body, { accepted: true, key: `ws1/${target.chatId}`, whenTurnEnds: true });
  assert.deepEqual(e.shows, [[gm.chatId, `ws1/${target.chatId}`]]);
});

test('POST show refusals: no / non-General `from` 400, unknown target 404, archived or own chat 409, no owner turn 409', async () => {
  const e = env();
  const gm = seed(e, 'general', 'pi');
  const target = seed(e, 'workspace', 'pi');
  assert.equal((await e.call('POST', `${target.path}/show`, {})).status, 400);
  assert.equal((await e.call('POST', `${target.path}/show`, { from: `ws1/${target.chatId}` })).status, 400);
  assert.equal((await e.call('POST', '/general/general/chat-1-nosuch/show', { from: `general/${gm.chatId}` })).status, 404);
  assert.equal((await e.call('POST', `/general/general/${gm.chatId}/show`, { from: `general/${gm.chatId}` })).status, 409);
  e.showState.refusal = 'show needs an owner turn from an open tab running in this chat; nothing was shown';
  const r = await e.call('POST', `${target.path}/show`, { from: `general/${gm.chatId}` });
  assert.deepEqual([r.status, /owner turn/.test(r.body.error)], [409, true]);
  e.showState.refusal = null;
  updateAgentChat(e.w.dir, target.chatId, { archived: true });
  assert.equal((await e.call('POST', `${target.path}/show`, { from: `general/${gm.chatId}` })).status, 409);
  assert.deepEqual(e.shows, [], 'nothing was shown');
});

test('POST message to a running chat says it lands when the turn ends', async () => {
  const e = env();
  const c = seed(e, 'workspace', 'claude-code');
  e.activity.chats[`ws1/${c.chatId}`] = { state: 'running', startedAt: Date.now(), lastAction: null, errorText: null };
  assert.equal((await e.call('POST', `${c.path}/message`, { text: 'after this' })).body.whenTurnEnds, true);
});

for (const harness of HARNESSES) {
  test(`POST new-chat (${harness}) in both kinds: 201, the named harness, first message delivered tagged`, async () => {
    const e = env();
    // A General pi model is the ONE global chat_model_override (open question 2), checked
    // against the real pi registry by its reload -- so the pi model case runs in the workspace.
    const gModel = harness === 'pi' ? undefined : 'opus';
    const gr = await e.call('POST', '/general/general/new-chat', { harness, model: gModel, text: 'start on X' });
    assert.equal(gr.status, 201);
    assert.deepEqual([gr.body.harness, gr.body.model, gr.body.firstMessage], [harness, gModel ?? null, true]);
    const grec = chatStore.loadChat(e.g.root, gr.body.chatId);
    assert.equal(grec.backend, harness);
    await until(() => chatStore.loadChat(e.g.root, gr.body.chatId).messages.some((m) => m.content === '[From Chief]\nstart on X'), 'general first message');
    if (harness === 'pi') e.g.sessions.find((s) => s.prompts.length)?.finish('ok');
    const wModel = harness === 'pi' ? 'zen/big-pickle' : 'sonnet';
    const wr = await e.call('POST', '/workspace/ws1/new-chat', { harness, model: wModel });
    assert.deepEqual([wr.status, wr.body.firstMessage, wr.body.key], [201, false, `ws1/${wr.body.chatId}`]);
    assert.deepEqual([readAgentChat(e.w.dir, wr.body.chatId).backend, readAgentChat(e.w.dir, wr.body.chatId).model], [harness, wModel]);
  });
}

test('POST new-chat refusals: no / unknown harness 400 naming the list, unknown pi model 400, unknown project 404', async () => {
  const e = env();
  for (const body of [{}, { harness: 'claude' }]) {
    const r = await e.call('POST', '/general/general/new-chat', body);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /"pi" or "claude-code"/);
  }
  const m = await e.call('POST', '/workspace/ws1/new-chat', { harness: 'pi', model: 'zen/big-pickel' });
  assert.equal(m.status, 400);
  assert.match(m.body.error, /closest: zen\/big-pickle/);
  assert.equal((await e.call('POST', '/workspace/nows/new-chat', { harness: 'pi' })).status, 404);
  assert.equal((await e.call('POST', '/general/ws1/new-chat', { harness: 'pi' })).status, 404);
  assert.equal((await e.call('POST', '/general/general/new-chat', { harness: 'pi', text: '' })).status, 400);
});

test('subscriptions: POST subscribes a live chat or thread, GET lists them, re-subscribing replaces, DELETE removes', async () => {
  const e = env();
  const chat = seed(e, 'general', 'pi');
  const handle = `${chat.kind}/${chat.projectId}/${chat.chatId}`;
  const put = await e.call('POST', '/subscriptions', { task: 'watch-inbox.md', worker: handle, hours: 2 });
  assert.equal(put.status, 201);
  assert.equal(put.body.task, 'watch-inbox.md');
  assert.equal(put.body.worker, handle);
  assert.equal(put.body.expiresAt - put.body.subscribedAt, 2 * HOUR);
  assert.deepEqual((await e.call('GET', '/subscriptions')).body.subscriptions.filter((r) => r.task === 'watch-inbox.md').map((r) => r.worker), [handle]);

  e.threads.status.t1 = 'running';
  e.threads.live.set('t1', { workspaceId: 'ws1' });
  const again = await e.call('POST', '/subscriptions', { task: 'watch-inbox.md', worker: 'thread/ws1/t1', hours: 1 });
  assert.equal(again.status, 201);
  assert.deepEqual((await e.call('GET', '/subscriptions')).body.subscriptions.filter((r) => r.task === 'watch-inbox.md').map((r) => r.worker), ['thread/ws1/t1']);

  assert.deepEqual((await e.call('DELETE', '/subscriptions/watch-inbox.md')).body, { removed: true });
  assert.deepEqual((await e.call('DELETE', '/subscriptions/watch-inbox.md')).body, { removed: false });
});

test('subscriptions refusals: bad handle / hours / unknown task are 400, a worker that is not live is 409, nothing is stored', async () => {
  const e = env();
  const chat = seed(e, 'workspace', 'claude-code');
  const handle = `${chat.kind}/${chat.projectId}/${chat.chatId}`;
  const before = (await e.call('GET', '/subscriptions')).body.subscriptions.length;
  for (const [body, status, re] of [
    [{ task: 'watch-inbox.md', worker: 'nope', hours: 1 }, 400, /handle/],
    [{ task: 'watch-inbox.md', worker: handle, hours: 0 }, 400, /hours/],
    [{ task: 'watch-inbox.md', worker: handle, hours: 169 }, 400, /hours/],
    [{ task: 'watch-inbox.md', worker: handle }, 400, /hours/],
    [{ task: 'no-trigger.md', worker: handle, hours: 1 }, 400, /not a registered trigger task/],
    [{ worker: handle, hours: 1 }, 400, /task/],
    [{ task: 'watch-inbox.md', worker: 'workspace/ws1/chat-missing', hours: 1 }, 409, /not live/],
    [{ task: 'watch-inbox.md', worker: 'mystery/ws1/c1', hours: 1 }, 409, /not live/],
    [{ task: 'watch-inbox.md', worker: 'thread/ws1/gone', hours: 1 }, 409, /not live/],
  ]) {
    const r = await e.call('POST', '/subscriptions', body);
    assert.equal(r.status, status, JSON.stringify(body));
    assert.match(r.body.error, re);
  }
  // A thread with a session that is no longer running (parked for review) is not live either.
  e.threads.status.t2 = 'needs_review';
  e.threads.live.set('t2', { workspaceId: 'ws1' });
  assert.equal((await e.call('POST', '/subscriptions', { task: 'watch-inbox.md', worker: 'thread/ws1/t2', hours: 1 })).status, 409);
  // A General Manager chat is never a subscription target: event payloads go to workers,
  // and reach the GM only as fleet-note counts (plan 2026-11-02, Risks and guards).
  const gm = seed(e, 'general', 'pi');
  chatStore.setAgent(e.g.root, gm.chatId, 'general-manager');
  const refused = await e.call('POST', '/subscriptions', { task: 'watch-inbox.md', worker: `general/general/${gm.chatId}`, hours: 1 });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /General Manager/);
  // An archived chat is not live.
  updateAgentChat(e.w.dir, chat.chatId, { archived: true });
  assert.equal((await e.call('POST', '/subscriptions', { task: 'watch-inbox.md', worker: handle, hours: 1 })).status, 409);
  assert.equal((await e.call('GET', '/subscriptions')).body.subscriptions.length, before);
});

// ---- finished runs: delivered FROM the run outbox (core/run-outbox.js), never from a POST body ----
const RUN = { id: '1-AGENTS_agent-x-email.md', name: 'AGENTS/agent-x-email.md', status: 'Completed', summary: ['ASK: Book the room?'], failureReason: null, costUsd: 0.02, outputDir: 'E:/d/x_output', agentName: 'Studies & Career' };
const ASK = { slug: 'x', question: 'Book the room?' };
const outboxFiles = (e) => fs.readdirSync(e.outbox).sort();

test('task-finished is a bell: 202 at once, and what the supervisor wrote to the outbox is handed on and removed', async () => {
  const e = env();
  const run = { id: '1-PROMPTS_prompt-x.md', name: 'PROMPTS/prompt-x.md', status: 'Completed', summary: ['done'], failureReason: null, costUsd: 0.02, outputDir: 'E:/d/x_output' };
  await saveRunReport(e.outbox, run);
  const r = await e.call('POST', '/task-finished');
  assert.deepEqual([r.status, r.body], [202, { accepted: true }]);
  await until(() => e.finishedRuns.length === 1, 'the run handed on');
  assert.deepEqual(e.finishedRuns, [run]);
  await until(() => outboxFiles(e).length === 0, 'the outbox emptied');
});

test('task-finished: a record in the POST body is NOT delivered -- the outbox is the only path', async () => {
  const e = env();
  const r = await e.call('POST', '/task-finished', { ...RUN, agentAsk: ASK });
  assert.equal(r.status, 202);
  assert.deepEqual(await e.drainRunOutbox(), { delivered: 0, stranded: [] });
  assert.deepEqual([e.asks, e.finishedRuns], [[], []]);
});

test('boot drain: an ASK kept while the dashboard was down goes to the agent kind ask (name from agentName), then the run to the fleet updates', async () => {
  const e = env();
  await saveRunReport(e.outbox, { ...RUN, agentAsk: ASK });
  assert.deepEqual(await e.drainRunOutbox(), { delivered: 1, stranded: [] });
  assert.deepEqual(e.asks, [['x', { name: 'Studies & Career', question: 'Book the room?' }]]);
  assert.deepEqual(e.finishedRuns, [RUN]);
  // The claimed file goes once what the delivery started has settled, which can be a
  // moment after drainRunOutbox() returns (core/run-outbox.js#handle).
  await until(() => outboxFiles(e).length === 0, 'the outbox emptied');
  // a run with no agentAsk asks nothing
  const next = { ...RUN, id: '2-AGENTS_agent-x-email.md' };
  await saveRunReport(e.outbox, next);
  await e.drainRunOutbox();
  assert.equal(e.asks.length, 1);
  assert.deepEqual(e.finishedRuns, [RUN, next]);
});

test('never twice: a bell rung again, a second drain and a restarted dashboard deliver nothing more', async () => {
  const e = env();
  await saveRunReport(e.outbox, { ...RUN, agentAsk: ASK });
  await e.drainRunOutbox();
  await e.call('POST', '/task-finished');
  await e.call('POST', '/task-finished');
  await e.drainRunOutbox();
  const restarted = env({ outbox: e.outbox });
  assert.deepEqual(await restarted.drainRunOutbox(), { delivered: 0, stranded: [] });
  assert.deepEqual([e.asks.length, e.finishedRuns.length, restarted.asks.length, restarted.finishedRuns.length], [1, 1, 0, 0]);
});

test('a delivery that fails after it started is never retried: ask threw (it may have saved the note) -> .claimed, logged, nothing to Chief, not asked again', async () => {
  const e = env();
  await saveRunReport(e.outbox, { ...RUN, agentAsk: ASK });
  e.askState.refusal = new Error('markUnread failed');
  assert.deepEqual(await e.drainRunOutbox(), { delivered: 0, stranded: [] });
  assert.deepEqual(outboxFiles(e), ['1-AGENTS_agent-x-email.md.claimed']);
  assert.deepEqual(e.finishedRuns, [], 'handed on whole or not at all');
  assert.match(e.outboxLogs.join('\n'), /1-AGENTS_agent-x-email\.md\.claimed.*NOT retried.*markUnread failed/);
  e.askState.refusal = null;
  const again = await e.drainRunOutbox();
  assert.deepEqual([again.delivered, again.stranded.length], [0, 1]);
  await e.call('POST', '/task-finished');
  const restarted = env({ outbox: e.outbox });
  assert.equal((await restarted.drainRunOutbox()).delivered, 0);
  assert.deepEqual([e.asks, restarted.asks], [[], []]);
});

test('the report stays on disk until the Chief note is out: a restart inside the batch minute leaves a named .claimed file', async () => {
  let told;
  const e = env({ taskFinished: () => new Promise((ok) => { told = ok; }) });
  await saveRunReport(e.outbox, RUN);
  assert.deepEqual(await e.drainRunOutbox(), { delivered: 1, stranded: [] });
  assert.deepEqual(outboxFiles(e), ['1-AGENTS_agent-x-email.md.claimed']);
  // the dashboard dies here: the next one names the file and does not deliver it
  const restarted = env({ outbox: e.outbox });
  const res = await restarted.drainRunOutbox();
  assert.deepEqual([res.delivered, res.stranded.length, restarted.finishedRuns.length], [0, 1, 0]);
  assert.match(restarted.outboxLogs.join('\n'), /1-AGENTS_agent-x-email\.md\.claimed/);
  // had it lived, the note going out removes the file
  told('told');
  await until(() => outboxFiles(e).length === 0, 'removed once told');
});

test('a Chief note that could not be delivered keeps the report (.claimed) and says so', async () => {
  const e = env({ taskFinished: async () => 'failed' });
  await saveRunReport(e.outbox, RUN);
  await e.drainRunOutbox();
  await until(() => e.outboxLogs.length > 0, 'the log line');
  assert.deepEqual(outboxFiles(e), ['1-AGENTS_agent-x-email.md.claimed']);
  assert.match(e.outboxLogs.join('\n'), /Chief note was not delivered/);
});

test('a malformed record is not handed on: .claimed, with the field named in the log', async () => {
  const ok = { id: '1-x.md', name: 'x.md', status: 'Failed', summary: [], failureReason: 'boom', costUsd: 0, outputDir: 'E:/d' };
  const cases = [['id', undefined], ['id', '../x'], ['id', 7], ['name', ''], ['status', 'Done'], ['summary', 'text'], ['summary', [1]], ['failureReason', 3], ['costUsd', '1'], ['outputDir', undefined], ['agentName', 7]];
  for (const [field, value] of cases) {
    const e = env();
    fs.writeFileSync(path.join(e.outbox, '1-x.md.json'), JSON.stringify({ ...ok, [field]: value }));
    assert.equal((await e.drainRunOutbox()).delivered, 0, `${field}=${JSON.stringify(value)}`);
    assert.deepEqual(outboxFiles(e), ['1-x.md.claimed']);
    assert.match(e.outboxLogs.join('\n'), new RegExp(`task-finished: ${field} must be`));
    assert.deepEqual(e.finishedRuns, []);
  }
  const named = { ...ok, status: 'Completed', agentName: 'N' };
  for (const agentAsk of ['q', { slug: '', question: 'q?' }, { slug: 'x', question: ' ' }, { slug: 'x' }, { question: 'q?' }]) {
    const e = env();
    fs.writeFileSync(path.join(e.outbox, '1-x.md.json'), JSON.stringify({ ...named, agentAsk }));
    await e.drainRunOutbox();
    assert.match(e.outboxLogs.join('\n'), /agentAsk/, JSON.stringify(agentAsk));
    assert.deepEqual([e.asks, e.finishedRuns], [[], []]);
  }
  const e = env();
  fs.writeFileSync(path.join(e.outbox, '1-x.md.json'), JSON.stringify({ ...ok, agentAsk: { slug: 'x', question: 'q?' } }));
  await e.drainRunOutbox();
  assert.match(e.outboxLogs.join('\n'), /agentName/);
});

test('an ASK for an agent that no longer exists: .claimed and logged, nothing handed on', async () => {
  const e = env();
  await saveRunReport(e.outbox, { ...RUN, agentAsk: { slug: 'gone', question: 'q?' } });
  e.askState.refusal = new ChatNotFoundError('Unknown agent: gone');
  await e.drainRunOutbox();
  assert.deepEqual(outboxFiles(e), ['1-AGENTS_agent-x-email.md.claimed']);
  assert.match(e.outboxLogs.join('\n'), /Unknown agent: gone/);
  assert.deepEqual([e.asks, e.finishedRuns], [[], []]);
});

test('fleetRouter requires the run outbox folder', () => {
  assert.throws(() => fleetRouter({ kinds: { general: {}, workspace: {} }, activity: () => ({ chats: {} }), ledger: {}, bootedAt: 1, taskFinished: () => {}, show: () => {}, subscriptions: {}, delivery: {}, hasTrigger: () => false }), /runOutboxDir/);
});
