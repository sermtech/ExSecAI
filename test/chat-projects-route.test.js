/**
 * GET /api/chat-projects (plan 2026-09-27-project-chat-panel.md, Task 2.1): the
 * chat panel's left pane in one read -- every project (General + each
 * workspace) with its chats and terminals.
 *
 * Everything here runs against a TEMP data root and temp workspace dirs.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import chatProjectsRouter from '../scripts/dashboard/server/routes/workspace/chat-projects.js';
import { createGeneralChatKind, createWorkspaceChatKind, createAgentChatKind } from '../scripts/dashboard/server/lib/chat-kinds.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { createAgentChat, updateAgentChat, appendAgentEvent } from '../scripts/dashboard/server/lib/agent-store.js';
import { bankChatTurnCost, ledgerPath } from '../scripts/core/cost-tracking.js';
import { createLedgerProjection } from '../scripts/core/ledger-projection.js';

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-projects-root-'));
const wsGood = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-projects-ws-'));
// The same projection index.js builds over the data root's ledger.
const ledger = createLedgerProjection(ledgerPath(path.join(dataRoot, 'MEMORY')));
const wsGone = path.join(os.tmpdir(), 'chat-projects-missing-' + Date.now());

const generalChat = chatStore.createChat(dataRoot, { backend: 'claude-code' });
const wsChatA = createAgentChat(wsGood, { backend: 'pi' });
const wsChatB = createAgentChat(wsGood, { backend: 'claude-code' });
updateAgentChat(wsGood, wsChatB.id, { archived: true, title: 'Old one' });

const wsManager = {
  list: () => [
    { id: 'ws-good', name: 'Good', directory: wsGood },
    { id: 'ws-gone', name: 'Gone', directory: wsGone },
  ],
};
// TerminalRow shape (lib/terminal-session-manager.js#list, spec
// docs/plans/2026-10-14-project-terminals-spec.md "Contract").
const running = { status: 'running', exitCode: null, commandStartedAt: 5, lastFinish: null };
const stopped = { status: 'stopped', exitCode: null, commandStartedAt: null, lastFinish: null };
const terminals = {
  list: () => [
    { id: 't1', name: 'server', workspaceId: 'ws-good', color: 'teal', alive: true, activity: running },
    { id: 't2', name: 'scratch', workspaceId: null, color: null, alive: true, activity: running },
    { id: 't3', name: 'yesterday', workspaceId: 'ws-good', color: null, alive: false, activity: stopped },
  ],
};

/**
 * The workspace-agent manager's chat CRUD, recorded. The route is a transport:
 * the rules (which backend is legal, what a delete disposes) are the manager's,
 * and its own tests pin them.
 */
const agentCalls = [];
const agents = {
  async createChat(workspaceId, { backend }) {
    agentCalls.push(['createChat', workspaceId, backend]);
    if (!['pi', 'claude-code'].includes(backend)) throw new Error(`Invalid backend: ${backend}`);
    return { id: 'ac-new', title: null, backend, updatedAt: '2026-09-27T10:00:00.000Z', pinned: false, archived: false };
  },
  async updateChat(workspaceId, chatId, patch) { agentCalls.push(['updateChat', workspaceId, chatId, patch]); return {}; },
  async deleteChat(workspaceId, chatId) { agentCalls.push(['deleteChat', workspaceId, chatId]); return { removed: true, wasActive: false }; },
};

// The chat-kind adapters assemble the projects (lib/chat-kinds.js); the route adds terminals.
const mainChats = new MainChatPool(dataRoot, { reflect: null });
const kinds = {
  general: createGeneralChatKind({ dataRoot, mainChats }),
  agent: createAgentChatKind({ dataRoot, mainChats }),
  workspace: createWorkspaceChatKind({ wsManager, agents }),
};

let server;
let base;
before(() => {
  const app = express();
  app.use(express.json());
  app.use('/api/chat-projects', chatProjectsRouter({ kinds, terminals, agents, ledger }));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/chat-projects`;
});
after(() => server.close());

const getProjects = async () => {
  const res = await fetch(base);
  assert.equal(res.status, 200);
  return (await res.json()).projects;
};

test('General comes first, over the data root, with its CHAT-SESSIONS chats', async () => {
  const [general] = await getProjects();
  assert.equal(general.id, 'general');
  assert.equal(general.name, 'General');
  assert.equal(general.kind, 'general');
  assert.equal(general.directory, dataRoot);
  assert.deepEqual(general.chats.map((c) => [c.id, c.backend]), [[generalChat.id, 'claude-code']]);
});

test('a workspace lists its agent chats, archived included, in the shared row shape', async () => {
  const ws = (await getProjects()).find((p) => p.id === 'ws-good');
  assert.equal(ws.kind, 'workspace');
  assert.equal(ws.name, 'Good');
  assert.equal(ws.directory, wsGood);
  assert.equal(ws.error, undefined);
  const byId = Object.fromEntries(ws.chats.map((c) => [c.id, c]));
  assert.deepEqual(Object.keys(byId).sort(), [wsChatA.id, wsChatB.id].sort());
  assert.deepEqual(Object.keys(byId[wsChatB.id]).sort(), [
    'agent', 'archived', 'backend', 'costUsd', 'id', 'messageCount', 'model', 'parentChatId', 'pinned', 'preview', 'title', 'updatedAt',
  ]);
  assert.equal(byId[wsChatB.id].archived, true, 'archived chats are included; the client filters');
  assert.equal(byId[wsChatB.id].title, 'Old one');
});

test('a workspace chat is named by its first user message (preview), like a General chat', async () => {
  // Every workspace chat is created titled 'Agent chat'; without a preview two
  // rows read identically forever (seen in a live browser, 2026-09-27).
  appendAgentEvent(wsGood, wsChatA.id, { type: 'user_message', text: '  Fix   the login\nbug please ', id: 'm1' });
  appendAgentEvent(wsGood, wsChatA.id, { type: 'assistant_message', text: 'On it.' });
  const ws = (await getProjects()).find((p) => p.id === 'ws-good');
  const byId = Object.fromEntries(ws.chats.map((c) => [c.id, c]));
  assert.equal(byId[wsChatA.id].title, null, "the store's default title is reported as untitled");
  assert.equal(byId[wsChatA.id].preview, 'Fix the login bug please');
  assert.equal(byId[wsChatB.id].preview, null, 'a chat with no user message has no preview');
});

test('updatedAt is an ISO string on BOTH kinds (chat-store keeps ms, agent-store ISO)', async () => {
  const projects = await getProjects();
  for (const p of projects) {
    for (const c of p.chats) assert.match(c.updatedAt, /^\d{4}-\d\d-\d\dT/, `${p.id}/${c.id}`);
  }
});

test('terminals are grouped by workspace; null workspace goes to General; stopped ones are not alive; rows carry color and activity', async () => {
  const projects = await getProjects();
  const general = projects.find((p) => p.id === 'general');
  const ws = projects.find((p) => p.id === 'ws-good');
  assert.deepEqual(general.terminals, [{ id: 't2', name: 'scratch', alive: true, color: null, activity: running }]);
  assert.deepEqual(ws.terminals, [
    { id: 't1', name: 'server', alive: true, color: 'teal', activity: running },
    { id: 't3', name: 'yesterday', alive: false, color: null, activity: stopped },
  ]);
});

test('one bad workspace does not blank the list: it carries an error and no chats', async () => {
  const projects = await getProjects();
  const gone = projects.find((p) => p.id === 'ws-gone');
  assert.ok(gone, 'still listed');
  assert.deepEqual(gone.chats, []);
  assert.match(gone.error, /directory/i);
  assert.ok(projects.find((p) => p.id === 'ws-good').chats.length === 2, 'the others are intact');
});

test('the router refuses to be built without its dependencies', () => {
  assert.throws(() => chatProjectsRouter({ terminals, agents, ledger }), /kinds/);
  assert.throws(() => chatProjectsRouter({ kinds: { general: kinds.general }, terminals, agents, ledger }), /kinds/);
  assert.throws(() => chatProjectsRouter({ kinds, agents, ledger }), /terminals/);
  assert.throws(() => chatProjectsRouter({ kinds, terminals, ledger }), /agents/);
  assert.throws(() => chatProjectsRouter({ kinds, terminals, agents }), /ledger/);
});

// --- Row fields the navigator needs to replace the history panel ------------------

test('a General chat carries its preview and branch parent, so an untitled chat still has a name', async () => {
  const titled = chatStore.createChat(dataRoot, { backend: 'pi' });
  chatStore.saveChat(dataRoot, { ...titled, messages: [{ role: 'user', content: 'what is on my calendar' }] });
  const row = (await getProjects())[0].chats.find((c) => c.id === titled.id);
  assert.equal(row.title, null);
  assert.equal(row.preview, 'what is on my calendar');
  assert.equal(row.parentChatId, null);
});

// --- Workspace chat CRUD over REST (the navigator's row actions) --------------------
// Over REST rather than a socket because a row action on a chat that is NOT open
// has no socket, and opening one to rename a chat would build its backend (and an
// unbound one would mark the workspace's default chat read on the way).

const call = async (method, url, body) => {
  const res = await fetch(base + url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
};

test('POST creates a chat on the harness asked for and answers the row', async () => {
  agentCalls.length = 0;
  const { status, body } = await call('POST', '/ws-good/chats', { backend: 'claude-code' });
  assert.equal(status, 201);
  assert.deepEqual(agentCalls, [['createChat', 'ws-good', 'claude-code']]);
  assert.equal(body.chat.id, 'ac-new');
  assert.equal(body.chat.backend, 'claude-code');
});

test('POST refuses General: its chats are made over the main chat socket', async () => {
  agentCalls.length = 0;
  const { status } = await call('POST', '/general/chats', { backend: 'pi' });
  assert.equal(status, 400);
  assert.deepEqual(agentCalls, []);
});

test('PATCH forwards ONLY title / pinned / archived, and refuses an empty title', async () => {
  agentCalls.length = 0;
  let r = await call('PATCH', '/ws-good/chats/ac-1', { title: '  Renamed  ', backend: 'claude-code', claudeSessionId: 'x' });
  assert.equal(r.status, 200);
  assert.deepEqual(agentCalls.at(-1), ['updateChat', 'ws-good', 'ac-1', { title: 'Renamed' }]);
  r = await call('PATCH', '/ws-good/chats/ac-1', { pinned: true, archived: false });
  assert.deepEqual(agentCalls.at(-1), ['updateChat', 'ws-good', 'ac-1', { pinned: true, archived: false }]);
  const before = agentCalls.length;
  r = await call('PATCH', '/ws-good/chats/ac-1', { title: '   ' });
  assert.equal(r.status, 400);
  r = await call('PATCH', '/ws-good/chats/ac-1', { backend: 'pi' });
  assert.equal(r.status, 400, 'a patch with nothing legal in it is refused, not silently a no-op');
  assert.equal(agentCalls.length, before);
});

test('DELETE removes one chat through the manager', async () => {
  agentCalls.length = 0;
  const { status, body } = await call('DELETE', '/ws-good/chats/ac-1');
  assert.equal(status, 200);
  assert.deepEqual(agentCalls, [['deleteChat', 'ws-good', 'ac-1']]);
  assert.equal(body.removed, true);
});

test('PATCH and DELETE refuse General too', async () => {
  agentCalls.length = 0;
  assert.equal((await call('PATCH', '/general/chats/c1', { pinned: true })).status, 400);
  assert.equal((await call('DELETE', '/general/chats/c1')).status, 400);
  assert.deepEqual(agentCalls, []);
});

// --- Detail-level fields: model / messageCount / costUsd (2026-09-27) --------

test('workspace: model comes from the agent-store chat record, and messageCount from the transcript the route already builds', async () => {
  const chat = createAgentChat(wsGood, { backend: 'pi', model: 'pi/some-model' });
  appendAgentEvent(wsGood, chat.id, { type: 'user_message', text: 'hi' });
  appendAgentEvent(wsGood, chat.id, { type: 'assistant_message', text: 'hello' });
  appendAgentEvent(wsGood, chat.id, { type: 'tool_start', name: 'read' }); // not a message
  const row = (await getProjects()).find((p) => p.id === 'ws-good').chats.find((c) => c.id === chat.id);
  assert.equal(row.model, 'pi/some-model');
  assert.equal(row.messageCount, 2, 'user + assistant only, not the tool line');
});

test('workspace: a chat with no model on disk reports null, never undefined-as-missing', async () => {
  const chat = createAgentChat(wsGood, { backend: 'pi' });
  const row = (await getProjects()).find((p) => p.id === 'ws-good').chats.find((c) => c.id === chat.id);
  assert.equal(row.model, null);
});

test('General: model is always null (chat-store carries none) and messageCount reflects the stored messages', async () => {
  const chat = chatStore.createChat(dataRoot, { backend: 'pi' });
  chatStore.saveChat(dataRoot, { ...chat, messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] });
  const row = (await getProjects())[0].chats.find((c) => c.id === chat.id);
  assert.equal(row.model, null);
  assert.equal(row.messageCount, 2);
});

test('costUsd sums the banked ledger for that chat (chat:<projectId>/<chatId>) and is null when nothing was ever banked', async () => {
  const chat = createAgentChat(wsGood, { backend: 'claude-code' });
  const memoryDir = path.join(dataRoot, 'MEMORY');
  await bankChatTurnCost({ memoryDir, workspaceId: 'ws-good', chatId: chat.id, harness: 'claude-code', cost: 0.02 });
  await bankChatTurnCost({ memoryDir, workspaceId: 'ws-good', chatId: chat.id, harness: 'claude-code', cost: 0.03 });
  const projects = await getProjects();
  const row = projects.find((p) => p.id === 'ws-good').chats.find((c) => c.id === chat.id);
  assert.ok(Math.abs(row.costUsd - 0.05) < 1e-9);

  const untouched = projects.find((p) => p.id === 'ws-good').chats.find((c) => c.id === wsChatA.id);
  assert.equal(untouched.costUsd, null, 'no banked rows -> null, not 0');
});

test('costUsd for a General chat reads the same ledger under workspaceId "general"', async () => {
  const chat = chatStore.createChat(dataRoot, { backend: 'pi' });
  await bankChatTurnCost({ memoryDir: path.join(dataRoot, 'MEMORY'), workspaceId: 'general', chatId: chat.id, harness: 'pi', cost: 0.1 });
  const row = (await getProjects())[0].chats.find((c) => c.id === chat.id);
  assert.equal(row.costUsd, 0.1);
});
