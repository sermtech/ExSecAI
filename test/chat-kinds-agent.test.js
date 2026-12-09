/**
 * The `agent` chat kind (agents-as-individuals plan, step 19): one project per non-Chief
 * pack, its chats stored in the pack and run by the main chat pool. Real pool, stores
 * and adapters on temp roots, faked at the backend boundary only
 * (test/fixtures/chat-kinds-env.js). Pi AND Claude Code chats; the fleet handle
 * `agent/<slug>/<chatId>` and the chat panel's list and create route over real HTTP.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createAgentChatKind, createWorkspaceChatKind, ChatNotFoundError } from '../scripts/dashboard/server/lib/chat-kinds.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import fleetRouter from '../scripts/dashboard/server/routes/workspace/fleet.js';
import chatProjectsRouter from '../scripts/dashboard/server/routes/workspace/chat-projects.js';
import { fleetRows } from '../scripts/dashboard/server/lib/fleet-view.js';
import { HARNESSES, until, sleep, general, workspace } from './fixtures/chat-kinds-env.js';
import { agentText, writePack } from './helpers/agent-pack-fixture.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

/** General's env plus an agent kind over the same pool, with a researcher, a designer, Chief and a broken pack. */
function env() {
  const g = general();
  const agentsDir = path.join(g.root, 'AGENTS');
  writePack(agentsDir, 'researcher', agentText().replace('# Agent: Test', '# Agent: Research Analyst').replace('#64748b', '#0ea5e9'));
  writePack(agentsDir, 'designer');
  writePack(agentsDir, 'general-manager');
  writePack(agentsDir, 'broken', 'no frontmatter at all\n');
  fs.mkdirSync(path.join(agentsDir, '_archive'), { recursive: true });
  const kind = createAgentChatKind({ dataRoot: g.root, mainChats: g.mainChats });
  return { ...g, agentKind: kind, agentsDir };
}

test('list: one project per pack but Chief (and _archive); name and colour from agent.md', async () => {
  const e = env();
  const projects = await e.agentKind.list({ costTotals: new Map() });
  assert.deepEqual(projects.map((p) => p.id), ['broken', 'designer', 'researcher']);
  const r = projects.find((p) => p.id === 'researcher');
  assert.deepEqual([r.kind, r.name, r.color, r.directory], ['agent', 'Research Analyst', '#0ea5e9', path.join(e.agentsDir, 'researcher')]);
  assert.equal(r.agentError, undefined);
  assert.deepEqual(r.chats, []);
});

test('list: a pack that does not load still appears, carrying agentError', async () => {
  const e = env();
  const broken = (await e.agentKind.list({ costTotals: new Map() })).find((p) => p.id === 'broken');
  assert.equal(broken.kind, 'agent');
  assert.equal(broken.name, 'broken');
  assert.equal(broken.color, null);
  assert.match(broken.agentError, /agent\.md/);
});

for (const harness of HARNESSES) {
  test(`newChat (${harness}): the chat is a file in the pack with the agent as its role, and the list shows it`, async () => {
    const e = env();
    const made = await e.agentKind.newChat({ projectId: 'researcher' }, { harness });
    assert.equal(made.harness, harness);
    assert.ok(fs.existsSync(path.join(e.agentsDir, 'researcher', 'chats', `${made.chatId}.json`)));
    assert.ok(!fs.existsSync(path.join(e.root, 'CHAT-SESSIONS', `${made.chatId}.json`)));
    const chat = chatStore.loadChat(e.root, made.chatId);
    assert.deepEqual([chat.backend, chat.agent], [harness, 'researcher']);
    const second = await e.agentKind.newChat({ projectId: 'researcher' }, { harness });
    assert.notEqual(second.chatId, made.chatId, 'an empty agent chat is not reused: each + is a new chat');
    const rows = (await e.agentKind.list({ costTotals: new Map([[`chat:general/${made.chatId}`, 0.5]]) }))
      .find((p) => p.id === 'researcher').chats;
    assert.deepEqual(rows.map((c) => c.id).sort(), [made.chatId, second.chatId].sort());
    const row = rows.find((c) => c.id === made.chatId);
    assert.deepEqual([row.backend, row.agent, row.costUsd], [harness, 'researcher', 0.5]);
    // The General list does not carry it.
    const [generalProject] = await e.kind.list({ costTotals: new Map() });
    assert.deepEqual(generalProject.chats, []);
  });
}

test('newChat refuses Chief and an unknown agent; a ref naming another agent chat is not found', async () => {
  const e = env();
  await assert.rejects(() => e.agentKind.newChat({ projectId: 'general-manager' }, { harness: 'pi' }), ChatNotFoundError);
  await assert.rejects(() => e.agentKind.newChat({ projectId: 'nobody' }, { harness: 'pi' }), ChatNotFoundError);
  const { chatId } = await e.agentKind.newChat({ projectId: 'designer' }, { harness: 'pi' });
  assert.throws(() => e.agentKind.info({ projectId: 'researcher', chatId }), ChatNotFoundError);
  assert.equal(e.agentKind.info({ projectId: 'designer', chatId }).projectName, 'designer');
});

test('deliver runs a turn on the agent chat through the pool; tail reads it', async () => {
  const e = env();
  const { chatId } = await e.agentKind.newChat({ projectId: 'designer' }, { harness: 'pi' });
  const done = e.agentKind.deliver({ projectId: 'designer', chatId }, { text: 'hello', tag: '[From Chief]' });
  await until(() => e.sessions.length === 1 && e.sessions[0].prompts.length === 1, 'the pi prompt');
  assert.match(e.sessions[0].prompts[0], /\[From Chief\]\nhello/);
  e.sessions[0].finish('hi back');
  await done;
  const t = e.agentKind.tail({ projectId: 'designer', chatId });
  assert.equal(t.messages.at(-1).content, 'hi back');
});

test('fleet: agent chats are rows with handle agent/<slug>/<chatId>, live state under the General key, and can be messaged', async () => {
  const e = env();
  const { chatId } = await e.agentKind.newChat({ projectId: 'designer' }, { harness: 'claude-code' });
  const kinds = { general: e.kind, workspace: workspace().kind, agent: e.agentKind };
  const activity = { chats: { [`general/${chatId}`]: { state: 'running', startedAt: 1, lastAction: 'thinking' } } };
  const view = await fleetRows({ kinds, activity, costTotals: new Map(), now: Date.now(), bootedAt: 0, scope: 'all' });
  const row = view.rows.find((r) => r.chatId === chatId);
  assert.deepEqual([row.kind, row.projectId, row.state, row.key], ['agent', 'designer', 'running', `general/${chatId}`]);

  const app = express();
  app.use(express.json());
  app.use('/api/fleet', fleetRouter({
    kinds, activity: () => activity, ledger: { chatCostTotals: async () => new Map() }, bootedAt: 0,
    taskFinished() {}, show() {}, subscriptions: {}, delivery: {}, hasTrigger: () => false,
    runOutboxDir: path.join(e.root, 'TASKS', '.run-outbox'),
  }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/fleet`;
  const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const res = await post(`/agent/designer/${chatId}/message`, { text: 'status?' });
  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { accepted: true, key: `general/${chatId}`, whenTurnEnds: true });
  const own = await post(`/agent/designer/${chatId}/message`, { text: 'x', from: `general/${chatId}` });
  assert.equal(own.status, 409, 'the sender is told it is its own chat');
  const wrong = await post(`/agent/researcher/${chatId}/message`, { text: 'x' });
  assert.equal(wrong.status, 404);
});

test('chat-projects route: GET lists the agent projects, POST /:slug/chats makes a chat in the pack (201)', async () => {
  const e = env();
  const kinds = {
    general: e.kind,
    agent: e.agentKind,
    workspace: createWorkspaceChatKind({ wsManager: { list: () => [], get: () => null }, agents: {} }),
  };
  const app = express();
  app.use(express.json());
  app.use('/api/chat-projects', chatProjectsRouter({
    kinds, terminals: { list: () => [] }, agents: {}, ledger: { chatCostTotals: async () => new Map() },
  }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/chat-projects`;
  const res = await fetch(`${base}/researcher/chats`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ backend: 'claude-code' }),
  });
  assert.equal(res.status, 201);
  const { chat } = await res.json();
  assert.deepEqual([chat.backend, chat.agent], ['claude-code', 'researcher']);
  assert.ok(fs.existsSync(path.join(e.agentsDir, 'researcher', 'chats', `${chat.id}.json`)));
  const { projects } = await (await fetch(base)).json();
  assert.deepEqual(projects.map((p) => `${p.kind}:${p.id}`), ['general:general', 'agent:broken', 'agent:designer', 'agent:researcher']);
  assert.deepEqual(projects.find((p) => p.id === 'researcher').chats.map((c) => c.id), [chat.id]);
  assert.match(projects.find((p) => p.id === 'broken').agentError, /agent\.md/);
  const bad = await fetch(`${base}/researcher/chats`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ backend: 'nope' }) });
  assert.notEqual(bad.status, 201, 'an unknown harness is refused by the pool, not defaulted');
});

const unreadRows = (e) => [...e.mainChats.getLaneActivityRows()].filter((r) => r.state === 'unread').map((r) => r.chatId);
const texts = (e, chatId) => chatStore.loadChat(e.root, chatId).messages.map((m) => [m.role, m.content]);

test('ask: an agent with no chat gets one, titled "Asks from <Name>", holding the question as an assistant message, marked unread', async () => {
  const e = env();
  const made = await e.agentKind.ask('researcher', { name: 'Research Analyst', question: 'May I email Prof. Lee?' });
  assert.equal(made.created, true);
  const chat = chatStore.loadChat(e.root, made.chatId);
  assert.equal(chatStore.chatPackOf(e.root, made.chatId), 'researcher');
  assert.equal(chat.title, 'Asks from Research Analyst');
  assert.deepEqual(texts(e, made.chatId), [['assistant', 'May I email Prof. Lee?']]);
  assert.deepEqual(unreadRows(e), [made.chatId]);
  assert.equal(e.sessions.length === 0 || e.sessions.every((s) => s.prompts.length === 0), true, 'no turn started');
});

test('ask: the question goes to the agent\'s MOST RECENT chat, no new chat is made, and it is marked unread', async () => {
  const e = env();
  const a = await e.agentKind.newChat({ projectId: 'designer' }, { harness: 'pi' });
  await sleep(5);
  const b = await e.agentKind.newChat({ projectId: 'designer' }, { harness: 'claude-code' });
  await sleep(5);
  chatStore.appendMessage(e.root, a.chatId, { id: 'm1', role: 'user', content: 'older chat, newest activity', timestamp: Date.now() });
  const made = await e.agentKind.ask('designer', { name: 'Designer', question: 'Order the print run?' });
  assert.deepEqual([made.chatId, made.created], [a.chatId, false]);
  assert.equal((await chatStore.listPackChatsAsync(e.root, 'designer')).length, 2);
  assert.deepEqual(texts(e, a.chatId).at(-1), ['assistant', 'Order the print run?']);
  assert.deepEqual(texts(e, b.chatId), []);
  assert.deepEqual(unreadRows(e), [a.chatId]);
});

test('ask: a chat somebody is viewing gets the message but no mark; opening an unread one clears the mark', async () => {
  const e = env();
  const a = await e.agentKind.newChat({ projectId: 'designer' }, { harness: 'pi' });
  e.mainChats.setViewers(a.chatId, 1);
  await e.agentKind.ask('designer', { name: 'Designer', question: 'Seen live?' });
  assert.deepEqual(texts(e, a.chatId).at(-1), ['assistant', 'Seen live?']);
  assert.deepEqual(unreadRows(e), []);
  e.mainChats.setViewers(a.chatId, 0);
  await e.agentKind.ask('designer', { name: 'Designer', question: 'Seen later?' });
  assert.deepEqual(unreadRows(e), [a.chatId]);
  e.mainChats.setViewers(a.chatId, 1);
  assert.deepEqual(unreadRows(e), [], 'a viewer arriving reads it');
});

test('ask: Chief\'s question goes to the ACTIVE Chief chat in General (its chats live there), marked unread', async () => {
  const e = env();
  const plain = chatStore.createChat(e.root, { backend: 'pi' });
  const older = chatStore.createChat(e.root, { backend: 'pi', agent: 'general-manager' });
  await sleep(5);
  const active = chatStore.createChat(e.root, { backend: 'claude-code', agent: 'general-manager' });
  const made = await e.agentKind.ask('general-manager', { name: 'Chief', question: 'Route the tax job to Money?' });
  assert.deepEqual([made.chatId, made.created], [active.id, false]);
  assert.deepEqual(texts(e, active.id).at(-1), ['assistant', 'Route the tax job to Money?']);
  assert.deepEqual([texts(e, older.id), texts(e, plain.id)], [[], []]);
  assert.deepEqual(unreadRows(e), [active.id]);
});

test('ask: with no Chief chat, one is made in General with the Chief role, titled "Asks from Chief"', async () => {
  const e = env();
  const made = await e.agentKind.ask('general-manager', { name: 'Chief', question: 'Send the brief?' });
  assert.equal(made.created, true);
  const chat = chatStore.loadChat(e.root, made.chatId);
  assert.deepEqual([chat.agent, chat.title, chatStore.chatPackOf(e.root, made.chatId)], ['general-manager', 'Asks from Chief', null]);
  assert.deepEqual(texts(e, made.chatId), [['assistant', 'Send the brief?']]);
  assert.deepEqual(unreadRows(e), [made.chatId]);
});

test('markAllRead: Chief clears its own chats in General and no other General chat', async () => {
  const e = env();
  const plain = chatStore.createChat(e.root, { backend: 'pi' });
  await e.agentKind.ask('general-manager', { name: 'Chief', question: 'One?' });
  e.mainChats.note(plain.id, 'a note'); // any landed note; then mark it
  await sleep(20);
  e.mainChats.markUnread(plain.id);
  const before = unreadRows(e).length;
  assert.deepEqual(await e.agentKind.markAllRead('general-manager'), { cleared: 1 });
  assert.deepEqual(unreadRows(e), before === 2 ? [plain.id] : []);
  assert.equal(before, 2, 'both the Chief chat and the plain chat were unread');
});

test('ask refuses an unknown agent and an empty question', async () => {
  const e = env();
  await assert.rejects(() => e.agentKind.ask('nobody', { name: 'N', question: 'x?' }), ChatNotFoundError);
  await assert.rejects(() => e.agentKind.ask('designer', { name: 'D', question: '  ' }), /question/);
});
