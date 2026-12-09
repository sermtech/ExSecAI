/**
 * The failure and race rules of "Move to workspace" (review rework, 2026-11-18):
 *   M2  nothing can start a turn on a chat while it is being moved; the busy check is repeated
 *       after the runtime is disposed
 *   M3  a cross-drive move (EXDEV: copy, then delete) cleans up a failed copy, names a half-done
 *       move, and has cleared the Claude session id before any of it
 *   M4  the chat's banked cost follows it (chat.json `movedFrom` + chat-kinds#chatRow), and trigger
 *       subscriptions that name it are rewritten to its new handle
 * Temp dirs only; fake backends; injected fs operations stand for the second drive.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import {
  createAgentChat, appendAgentEvent, readAgentChat, readAgentEvents, updateAgentChat, moveAgentChat, HalfDoneMoveError,
} from '../scripts/dashboard/server/lib/agent-store.js';
import { WorkspaceAgentManager, ChatMoveError } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { chatRow } from '../scripts/dashboard/server/lib/chat-kinds.js';
import { createSubscriptionStore } from '../scripts/dashboard/server/lib/trigger-subscriptions.js';
import chatProjectsRouter from '../scripts/dashboard/server/routes/workspace/chat-projects.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `chat-move-safe-${name}-`));
const chatDir = (dir, id) => path.join(dir, '.exsecai', 'agent', id);
const exdev = () => Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });

function seeded() {
  const from = tmp('a');
  const to = tmp('b');
  const chat = createAgentChat(from, { title: 'Plan', backend: 'claude-code' });
  appendAgentEvent(from, chat.id, { type: 'user_message', text: 'hello' });
  updateAgentChat(from, chat.id, { claudeSessionId: 'sess-1' });
  return { from, to, id: chat.id };
}

// ---------------------------------------------------------------- M3: store

test('M3: a cross-drive move copies then deletes; the chat is whole in the target and gone from the source', async () => {
  const { from, to, id } = seeded();
  const ops = { ...fs.promises, rename: async (a, b) => { if (a === chatDir(from, id)) throw exdev(); return fs.promises.rename(a, b); } };
  const moved = await moveAgentChat(from, to, id, { fromWorkspaceId: 'ws1', ops });
  assert.equal(readAgentChat(from, id), null);
  assert.equal(fs.existsSync(chatDir(from, id)), false);
  assert.deepEqual([moved.claudeSessionId, moved.movedFrom], [null, ['ws1']]);
  assert.deepEqual(readAgentChat(to, id), moved);
  assert.deepEqual(readAgentEvents(to, id).map((e) => e.text), ['hello']);
});

test('M3: a copy that fails leaves NO partial folder in the target and the chat intact in the source', async () => {
  const { from, to, id } = seeded();
  const ops = {
    ...fs.promises,
    rename: async (a, b) => { if (a === chatDir(from, id)) throw exdev(); return fs.promises.rename(a, b); },
    cp: async (a, b) => { fs.mkdirSync(b, { recursive: true }); fs.writeFileSync(path.join(b, 'chat.json'), '{"half":'); throw new Error('ENOSPC: no space left'); },
  };
  await assert.rejects(moveAgentChat(from, to, id, { fromWorkspaceId: 'ws1', ops }), (e) => !(e instanceof HalfDoneMoveError) && /ENOSPC/.test(e.message));
  assert.equal(fs.existsSync(chatDir(to, id)), false, 'the partial copy was removed');
  assert.equal(readAgentChat(from, id).id, id);
  assert.deepEqual(readAgentEvents(from, id).map((e) => e.text), ['hello']);
});

test('M3: a delete that fails after the copy is a NAMED half-done move, saying where both copies are', async () => {
  const { from, to, id } = seeded();
  const ops = {
    ...fs.promises,
    rename: async (a, b) => { if (a === chatDir(from, id)) throw exdev(); return fs.promises.rename(a, b); },
    rm: async (p, o) => { if (p === chatDir(from, id)) throw new Error('EBUSY: resource busy'); return fs.promises.rm(p, o); },
  };
  await assert.rejects(moveAgentChat(from, to, id, { fromWorkspaceId: 'ws1', ops }), (e) => {
    assert.ok(e instanceof HalfDoneMoveError);
    assert.match(e.message, /copied/);
    assert.match(e.message, /EBUSY/);
    assert.ok(e.message.includes(chatDir(from, id)) && e.message.includes(chatDir(to, id)));
    assert.equal(e.chat.id, id);
    return true;
  });
  // Both copies exist, and NEITHER can resume the old Claude session from the wrong folder.
  assert.equal(readAgentChat(to, id).claudeSessionId, null);
  assert.equal(readAgentChat(from, id).claudeSessionId, null);
});

test('M3: the Claude session id is cleared BEFORE the move, so no failure can leave it behind', async () => {
  const { from, to, id } = seeded();
  const ops = { ...fs.promises, rename: async (a, b) => { if (a === chatDir(from, id)) throw new Error('EPERM: locked'); return fs.promises.rename(a, b); } };
  await assert.rejects(moveAgentChat(from, to, id, { ops }), /EPERM/);
  assert.equal(readAgentChat(from, id).claudeSessionId, null);
  assert.equal(fs.existsSync(chatDir(to, id)), false);
});

test('M4: moving back and forth records each former workspace once', async () => {
  const { from, to, id } = seeded();
  await moveAgentChat(from, to, id, { fromWorkspaceId: 'ws1' });
  await moveAgentChat(to, from, id, { fromWorkspaceId: 'ws2' });
  const back = await moveAgentChat(from, to, id, { fromWorkspaceId: 'ws1' });
  assert.deepEqual(back.movedFrom, ['ws1', 'ws2']);
});

// ---------------------------------------------------------------- M4: cost and subscriptions

test('M4: a moved chat shows the cost banked under every workspace it lived in, each once', () => {
  const chat = { id: 'ac-one11', title: 'T', backend: 'pi', updatedAt: '2026-11-18T10:00:00.000Z', movedFrom: ['ws1', 'ws2', 'ws3'] };
  const costTotals = new Map([['chat:ws1/ac-one11', 0.5], ['chat:ws3/ac-one11', 0.25], ['chat:ws2/ac-other', 9]]);
  assert.equal(chatRow(chat, { projectId: 'ws3', costTotals }).costUsd, 0.75);
  assert.equal(chatRow({ ...chat, movedFrom: undefined }, { projectId: 'ws3', costTotals }).costUsd, 0.25);
  // Nothing banked anywhere stays "unknown" (null), never 0.
  assert.equal(chatRow(chat, { projectId: 'ws3', costTotals: new Map() }).costUsd, null);
});

test('M4: rewriteWorker moves every subscription of one handle to another, and saves it', async () => {
  const dir = tmp('subs');
  const store = await createSubscriptionStore({ dir });
  const now = Date.now();
  await store.subscribe({ task: 'A/a.md', worker: 'workspace/ws1/ac-one11', hours: 2 }, now);
  await store.subscribe({ task: 'A/b.md', worker: 'workspace/ws1/ac-other', hours: 2 }, now);
  await store.subscribe({ task: 'A/c.md', worker: 'workspace/ws1/ac-one11', hours: 2 }, now);
  assert.equal(await store.rewriteWorker('workspace/ws1/ac-one11', 'workspace/ws2/ac-one11', now), 2);
  assert.deepEqual(store.list(now).map((r) => [r.task, r.worker]), [
    ['A/a.md', 'workspace/ws2/ac-one11'], ['A/b.md', 'workspace/ws1/ac-other'], ['A/c.md', 'workspace/ws2/ac-one11'],
  ]);
  const reloaded = await createSubscriptionStore({ dir });
  assert.equal(reloaded.active('A/a.md', now).worker, 'workspace/ws2/ac-one11');
  assert.equal(await store.rewriteWorker('workspace/ws1/ac-one11', 'workspace/ws2/ac-one11', now), 0);
  await assert.rejects(store.rewriteWorker('workspace/ws1/ac-one11', 'not a handle', now), (e) => e.status === 400);
});

const servers = [];
after(() => { for (const s of servers) s.close(); });

async function routeEnv({ onChatMoved, moveChat }) {
  const app = express();
  app.use(express.json());
  app.use('/api/chat-projects', chatProjectsRouter({
    kinds: { general: { list: async () => [] }, workspace: { list: async () => [] }, agent: { list: async () => [], has: async () => false } },
    terminals: { list: () => [] }, ledger: { chatCostTotals: async () => new Map() },
    agents: { moveChat: moveChat ?? (async (from, chatId) => ({ id: chatId, title: 'T', backend: 'pi', updatedAt: '2026-11-18T10:00:00.000Z' })) },
    onChatMoved,
  }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  return async (from, chatId, to) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/chat-projects/${from}/chats/${chatId}/move`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to }),
    });
    return { status: r.status, body: await r.json() };
  };
}

test('M4: the route tells the dashboard which chat moved where (it rewrites the trigger subscriptions)', async () => {
  const seen = [];
  const move = await routeEnv({ onChatMoved: async (m) => { seen.push(m); } });
  assert.equal((await move('fw-a', 'ac-one11', 'fw-b')).status, 200);
  assert.deepEqual(seen, [{ from: 'fw-a', to: 'fw-b', chatId: 'ac-one11' }]);
});

test('M4: a subscription rewrite that fails is reported as such -- the chat HAS moved, and the answer says so', async () => {
  const move = await routeEnv({ onChatMoved: async () => { throw new Error('disk full'); } });
  const r = await move('fw-a', 'ac-one11', 'fw-b');
  assert.equal(r.status, 500);
  assert.match(r.body.error, /moved/);
  assert.match(r.body.error, /trigger subscriptions/);
  assert.match(r.body.error, /disk full/);
  assert.equal(r.body.moved, true);
});

test('M3: a half-done move reaches the client as its own message, with moved: true, and the subscriptions still follow', async () => {
  const seen = [];
  const move = await routeEnv({
    onChatMoved: async (m) => { seen.push(m); },
    moveChat: async () => { throw Object.assign(new ChatMoveError('The chat was copied to X but the original at Y could not be removed', 500), { moved: true }); },
  });
  const r = await move('fw-a', 'ac-one11', 'fw-b');
  assert.equal(r.status, 500);
  assert.match(r.body.error, /copied to X but the original at Y/);
  assert.equal(r.body.moved, true);
  assert.equal(seen.length, 1);
});

// ---------------------------------------------------------------- M2: manager

function makeMgr() {
  const dirs = { ws1: tmp('ws1'), ws2: tmp('ws2') };
  const built = new Map();
  const gates = new Map();
  const backendFactory = (ws, chat) => {
    const b = makeFakeBackend({ script: () => [] });
    const subs = new Set();
    const orig = b.subscribe.bind(b);
    b.subscribe = (h) => { subs.add(h); const off = orig(h); return () => { subs.delete(h); off(); }; };
    b.emit = (ev) => { for (const h of subs) h(ev); };
    const dispose = b.dispose?.bind(b);
    // dispose waits on a gate the test opens: the window in which a prompt from another socket arrives.
    b.dispose = async () => { await gates.get(`${ws.id}/${chat.id}`)?.promise; if (dispose) await dispose(); };
    built.set(`${ws.id}/${chat.id}`, b);
    return b;
  };
  const mgr = new WorkspaceAgentManager({
    backendFactory,
    wsManager: { get(id) { return dirs[id] ? { id, name: id, directory: dirs[id] } : null; } },
    projectRoot: tmp('root'),
    threadManager: { async delegate() { return {}; } },
    memorySearch: async () => [],
    computeChanges: () => ({ base: null, files: [] }),
    readSettings: () => ({ max_parallel_chats: 4 }),
  });
  const gate = (key) => { let open; const promise = new Promise((r) => { open = r; }); gates.set(key, { promise }); return open; };
  return { mgr, built, dirs, gate };
}

async function idleLiveChat(mgr, built) {
  const chat = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', chat.id, { text: 'go' });
  built.get(`ws1/${chat.id}`).emit({ type: 'turn_end', text: 'done' });
  built.get(`ws1/${chat.id}`).emit({ type: 'agent_end' });
  return chat;
}

test('M2: while a chat is being moved, a prompt for it (old or new workspace) is refused and builds no runtime', async () => {
  const { mgr, built, dirs, gate } = makeMgr();
  const chat = await idleLiveChat(mgr, built);
  const open = gate(`ws1/${chat.id}`);
  const moving = mgr.moveChat('ws1', chat.id, 'ws2');
  await new Promise((r) => setImmediate(r)); // the move is now waiting on dispose
  built.clear();
  await assert.rejects(mgr.prompt('ws1', chat.id, { text: 'from another socket' }), (e) => e instanceof ChatMoveError && e.status === 409 && /being moved/.test(e.message));
  await assert.rejects(mgr.getOrCreateAgent('ws1', chat.id), (e) => e instanceof ChatMoveError && e.status === 409);
  await assert.rejects(mgr.moveChat('ws1', chat.id, 'ws2'), (e) => e.status === 409 && /already being moved/.test(e.message));
  assert.equal(built.size, 0, 'no backend was rebuilt from the old folder');
  assert.equal(mgr.isTurnActive('ws1', chat.id), false);
  open();
  await moving;
  assert.equal(readAgentChat(dirs.ws2, chat.id).id, chat.id);
  // The block is lifted with the move: the chat answers from its new home.
  await mgr.prompt('ws2', chat.id, { text: 'again' });
  assert.ok(built.has(`ws2/${chat.id}`));
});

test('M2: the busy check is repeated after dispose -- a prompt held meanwhile refuses the move and nothing is moved', async () => {
  const { mgr, built, dirs, gate } = makeMgr();
  const chat = await idleLiveChat(mgr, built);
  const open = gate(`ws1/${chat.id}`);
  const moving = mgr.moveChat('ws1', chat.id, 'ws2');
  moving.catch(() => {});
  await new Promise((r) => setImmediate(r));
  mgr._promptQueue.push({ workspaceId: 'ws1', chatId: chat.id, payload: { text: 'held' } }); // e.g. a merge clearing its queue
  open();
  await assert.rejects(moving, (e) => e instanceof ChatMoveError && e.status === 409);
  assert.equal(readAgentChat(dirs.ws1, chat.id).id, chat.id);
  assert.equal(readAgentChat(dirs.ws2, chat.id), null);
  // A refused move lifts the block too.
  mgr._promptQueue.length = 0;
  await mgr.getOrCreateAgent('ws1', chat.id);
});

test('M2/M3: a move that fails lifts the block; a half-done one is reported with moved: true after the bookkeeping', async () => {
  const { mgr, built, dirs } = makeMgr();
  const chat = await idleLiveChat(mgr, built);
  assert.equal(mgr.getActivity('ws1', chat.id).state, 'unread');
  const real = fs.promises.rm;
  const src = chatDir(dirs.ws1, chat.id);
  mgr._moveOps = {
    ...fs.promises,
    rename: async (a, b) => { if (a === src) throw exdev(); return fs.promises.rename(a, b); },
    rm: async (p, o) => { if (p === src) throw new Error('EBUSY: resource busy'); return real(p, o); },
  };
  await assert.rejects(mgr.moveChat('ws1', chat.id, 'ws2'), (e) => e instanceof ChatMoveError && e.status === 500 && e.moved === true && /could not be removed/.test(e.message));
  // The chat lives in ws2 now: its unread mark went with it.
  assert.equal(mgr.getActivity('ws2', chat.id).state, 'unread');
  assert.equal(readAgentChat(dirs.ws2, chat.id).movedFrom[0], 'ws1');
  await mgr.getOrCreateAgent('ws2', chat.id);
});
