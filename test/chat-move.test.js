/**
 * "Move to workspace": a WORKSPACE chat moves to another workspace. Its folder
 * (<dir>/.exsecai/agent/<chatId>/: chat.json + events.jsonl) is moved, so the id and the whole
 * transcript stay. Three layers:
 *   agent-store#moveAgentChat            the files; a collision or a missing chat throws, nothing is overwritten
 *   WorkspaceAgentManager#moveChat       refuses a chat that is answering or queued; disposes its runtime first;
 *                                        its unread mark follows it to the new key
 *   POST /api/chat-projects/:projectId/chats/:chatId/move { to }   General and agent chats are refused
 * Temp dirs only; fake backends.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import {
  createAgentChat, appendAgentEvent, readAgentChat, readAgentEvents, updateAgentChat, moveAgentChat, listAgentChats,
} from '../scripts/dashboard/server/lib/agent-store.js';
import { WorkspaceAgentManager, ChatMoveError } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { computeChatActivity } from '../scripts/dashboard/server/lib/chat-activity.js';
import chatProjectsRouter from '../scripts/dashboard/server/routes/workspace/chat-projects.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `chat-move-${name}-`));

// ---------------------------------------------------------------- store

test('moveAgentChat moves the folder: same id, same events; the Claude session id is cleared', async () => {
  const from = tmp('a');
  const to = tmp('b');
  const chat = createAgentChat(from, { title: 'Plan', backend: 'claude-code' });
  appendAgentEvent(from, chat.id, { type: 'user_message', text: 'hello' });
  appendAgentEvent(from, chat.id, { type: 'assistant_message', text: 'hi' });
  updateAgentChat(from, chat.id, { claudeSessionId: 'sess-1', pinned: true });
  const before = readAgentChat(from, chat.id);
  const moved = await moveAgentChat(from, to, chat.id);
  assert.equal(readAgentChat(from, chat.id), null);
  assert.deepEqual(listAgentChats(from), []);
  // Claude Code keeps a session under the folder it ran in: the id cannot resume from another one.
  assert.deepEqual(moved, { ...before, claudeSessionId: null });
  assert.deepEqual(readAgentChat(to, chat.id), moved);
  assert.deepEqual(readAgentEvents(to, chat.id).map((e) => e.text), ['hello', 'hi']);
});

test('moveAgentChat fails fast: a missing chat, a bad id, and a chat of that id already in the target', async () => {
  const from = tmp('a');
  const to = tmp('b');
  const chat = createAgentChat(from, { backend: 'pi' });
  await assert.rejects(moveAgentChat(from, to, 'ac-missing1'), /not found/);
  await assert.rejects(moveAgentChat(from, to, '../x'), /Invalid agent chat id/);
  // A collision: the target already holds a folder of that id. Neither side is touched.
  fs.mkdirSync(path.join(to, '.exsecai', 'agent', chat.id), { recursive: true });
  fs.writeFileSync(path.join(to, '.exsecai', 'agent', chat.id, 'chat.json'), '{"id":"other"}');
  await assert.rejects(moveAgentChat(from, to, chat.id), /already has a chat/);
  assert.equal(readAgentChat(from, chat.id).id, chat.id);
  assert.equal(fs.readFileSync(path.join(to, '.exsecai', 'agent', chat.id, 'chat.json'), 'utf8'), '{"id":"other"}');
});

// ---------------------------------------------------------------- manager

function makeMgr() {
  const dirs = { ws1: tmp('ws1'), ws2: tmp('ws2') };
  const built = new Map();
  const disposed = [];
  const backendFactory = (ws, chat) => {
    const b = makeFakeBackend({ script: () => [] });
    const subs = new Set();
    const orig = b.subscribe.bind(b);
    b.subscribe = (h) => { subs.add(h); const off = orig(h); return () => { subs.delete(h); off(); }; };
    b.emit = (ev) => { for (const h of subs) h(ev); };
    const dispose = b.dispose?.bind(b);
    b.dispose = async () => { disposed.push(`${ws.id}/${chat.id}`); if (dispose) await dispose(); };
    built.set(`${ws.id}/${chat.id}`, b);
    return b;
  };
  const mgr = new WorkspaceAgentManager({
    backendFactory,
    wsManager: { get(id) { return dirs[id] ? { id, directory: dirs[id] } : null; }, list: () => Object.keys(dirs).map((id) => ({ id, directory: dirs[id] })) },
    projectRoot: tmp('root'),
    threadManager: { async delegate() { return {}; } },
    memorySearch: async () => [],
    computeChanges: () => ({ base: null, files: [] }),
    readSettings: () => ({ max_parallel_chats: 4 }),
  });
  return { mgr, built, dirs, disposed };
}

test('manager.moveChat: the chat leaves one workspace and appears in the other; its live runtime is disposed first', async () => {
  const { mgr, built, dirs, disposed } = makeMgr();
  const chat = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', chat.id, { text: 'go' });
  built.get(`ws1/${chat.id}`).emit({ type: 'turn_end', text: 'done' });
  built.get(`ws1/${chat.id}`).emit({ type: 'agent_end' });
  assert.equal(mgr.getActivity('ws1', chat.id).state, 'unread');
  const changes = [];
  mgr.events.on('change', (c) => changes.push(`${c.workspaceId}/${c.chatId}`));

  const moved = await mgr.moveChat('ws1', chat.id, 'ws2');
  assert.equal(moved.id, chat.id);
  assert.deepEqual(disposed, [`ws1/${chat.id}`]);
  assert.equal(mgr.live.has(`ws1/${chat.id}`), false);
  assert.equal(readAgentChat(dirs.ws1, chat.id), null);
  assert.equal(readAgentChat(dirs.ws2, chat.id).id, chat.id);
  // The unread mark follows the chat: one row, under the new key.
  const snap = computeChatActivity([mgr.activityRows()]).chats;
  assert.deepEqual(Object.keys(snap), [`ws2/${chat.id}`]);
  assert.equal(snap[`ws2/${chat.id}`].state, 'unread');
  assert.equal(snap[`ws2/${chat.id}`].workspaceId, 'ws2');
  assert.deepEqual(changes.sort(), [`ws1/${chat.id}`, `ws2/${chat.id}`]);
  // It answers from its new home.
  await mgr.prompt('ws2', chat.id, { text: 'again' });
  assert.ok(built.has(`ws2/${chat.id}`));
});

test('manager.moveChat refuses a chat that is answering (409), the same workspace (400) and an unknown one (404)', async () => {
  const { mgr, dirs } = makeMgr();
  const chat = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', chat.id, { text: 'go' }); // the fake turn never ends: still running
  await assert.rejects(mgr.moveChat('ws1', chat.id, 'ws2'), (e) => e instanceof ChatMoveError && e.status === 409 && /answering/.test(e.message));
  assert.equal(readAgentChat(dirs.ws1, chat.id).id, chat.id);
  assert.equal(mgr.live.has(`ws1/${chat.id}`), true, 'a refused move disposes nothing');
  mgr.abort('ws1', chat.id);
  await assert.rejects(mgr.moveChat('ws1', chat.id, 'ws1'), (e) => e.status === 400);
  await assert.rejects(mgr.moveChat('ws1', chat.id, 'nope'), (e) => e.status === 404);
  await assert.rejects(mgr.moveChat('nope', chat.id, 'ws2'), (e) => e.status === 404);
  await assert.rejects(mgr.moveChat('ws1', 'ac-missing1', 'ws2'), (e) => e.status === 404);
  assert.equal(readAgentChat(dirs.ws1, chat.id).id, chat.id);
});

// ---------------------------------------------------------------- route

const servers = [];
after(() => { for (const s of servers) s.close(); });

async function routeEnv() {
  const calls = [];
  const agents = {
    async moveChat(from, chatId, to) {
      calls.push([from, chatId, to]);
      if (chatId === 'ac-busy1') throw new ChatMoveError('This chat is answering; stop it first', 409);
      return { id: chatId, title: 'T', backend: 'pi', updatedAt: '2026-11-18T10:00:00.000Z' };
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/chat-projects', chatProjectsRouter({
    kinds: { general: { list: async () => [] }, workspace: { list: async () => [] }, agent: { list: async () => [], has: async (id) => id === 'researcher' } },
    terminals: { list: () => [] }, agents, ledger: { chatCostTotals: async () => new Map() },
  }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  const move = async (projectId, chatId, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/chat-projects/${projectId}/chats/${chatId}/move`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  return { move, calls };
}

test('POST .../move { to }: a workspace chat moves and the answer names its new project', async () => {
  const e = await routeEnv();
  const r = await e.move('fw-a', 'ac-one11', { to: 'fw-b' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.projectId, r.body.chat.id], ['fw-b', 'ac-one11']);
  assert.deepEqual(e.calls, [['fw-a', 'ac-one11', 'fw-b']]);
});

test('POST .../move refuses General and agent chats on either side (400), a missing `to` (400), and passes a 409 through', async () => {
  const e = await routeEnv();
  for (const [from, to] of [['general', 'fw-b'], ['fw-a', 'general'], ['researcher', 'fw-b'], ['fw-a', 'researcher'], ['fw-a', undefined], ['fw-a', 7]]) {
    const r = await e.move(from, 'ac-one11', { to });
    assert.equal(r.status, 400, `${from} -> ${to}`);
  }
  assert.deepEqual(e.calls, []);
  const busy = await e.move('fw-a', 'ac-busy1', { to: 'fw-b' });
  assert.equal(busy.status, 409);
  assert.match(busy.body.error, /answering/);
});
