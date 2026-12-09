/**
 * chat_control for WORKSPACE (project) agent chats: the owner asks the agent "start a
 * fresh chat" / "rewind to my last message" / "fork this", its tool posts
 * {workspaceId, chatId, action} to POST /api/chat/control, and the action runs when THAT
 * chat's turn ends -- the same contract as the General chat (test/chat-control-route.test.js).
 * The moves are the workspace's own (createChat, rewind, fork); every socket bound to the
 * chat is told, as `chat_created` (the panel opens the new chat) or as an `agent_history`
 * carrying `rewoundPrompt` (the composer refills).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { handleAgentConnection } from '../scripts/dashboard/server/routes/realtime/workspace-agent.js';
import { createChatRestRouter } from '../scripts/dashboard/server/routes/realtime/chat.js';
import {
  createAgentChat, appendAgentEvent, buildAgentTranscript, listAgentChats, readAgentEvents,
} from '../scripts/dashboard/server/lib/agent-store.js';
import { writePiMcpConfig } from '../scripts/dashboard/server/lib/backends/pi-mcp-config.js';
import { initModelCatalog } from '../scripts/core/model-catalog.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, what) {
  for (let i = 0; i < 200; i++) { if (pred()) return; await sleep(10); }
  throw new Error(`timed out waiting for ${what}`);
}

/** A backend whose turn ends only when the test calls finish(). */
function manualBackend() {
  const subs = new Set();
  const b = makeFakeBackend({ script: () => [] });
  b.subscribe = (h) => { subs.add(h); return () => subs.delete(h); };
  b.finish = (text) => {
    for (const h of [...subs]) h({ type: 'turn_end', text });
    for (const h of [...subs]) h({ type: 'agent_end' });
  };
  b.dispose = async () => { subs.clear(); };
  return b;
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-chat-control-'));
  const backends = [];
  const mcpCalls = [];
  const mgr = new WorkspaceAgentManager({
    wsManager: { get(id) { return id === 'ws1' ? { id, directory: dir } : null; } },
    threadManager: { async delegate() { return { id: 'th-x' }; } },
    backendFactory: () => { const b = manualBackend(); backends.push(b); return b; },
    memorySearch: async () => [],
    mcpConfigBuilder: async (_root, chat) => { mcpCalls.push(chat); return 'C:/fake-mcp.json'; },
    projectRoot: dir,
  });
  return { dir, mgr, backends, mcpCalls };
}

/** A chat with `history` ([[user, assistant], ...]) and a turn RUNNING for `request`. */
async function running(history, request) {
  const env = setup();
  const chat = createAgentChat(env.dir, { backend: 'pi' });
  for (const [u, a] of history) {
    appendAgentEvent(env.dir, chat.id, { type: 'user_message', text: u });
    appendAgentEvent(env.dir, chat.id, { type: 'assistant_message', text: a });
  }
  const seen = [];
  env.mgr.subscribe('ws1', chat.id, (e) => seen.push(e));
  await env.mgr.prompt('ws1', chat.id, { text: request, messageId: 'msg-request-1' });
  await until(() => env.mgr.isTurnActive('ws1', chat.id) && env.backends.length > 0, 'the turn to run');
  const finish = (text) => env.backends.at(-1).finish(text);
  return { ...env, id: chat.id, seen, finish };
}
const contents = (dir, id) => buildAgentTranscript(dir, id).map((m) => m.content);
const controlEvent = (seen) => seen.find((e) => e.type === 'chat_control');

test('new_chat waits for the turn to end, then names a fresh chat; the old chat keeps everything', async () => {
  const { dir, mgr, id, seen, finish } = await running([['hello', 'hi']], 'start a fresh chat');
  const r = mgr.requestControl({ workspaceId: 'ws1', chatId: id, action: 'new_chat' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.queued, true);
  await sleep(30);
  assert.equal(controlEvent(seen), undefined, 'nothing moves while the turn runs');
  finish('Starting a fresh chat.');
  await until(() => controlEvent(seen), 'the move');
  const ev = controlEvent(seen);
  assert.equal(ev.action, 'new_chat');
  assert.notEqual(ev.newChatId, id);
  assert.deepEqual(contents(dir, ev.newChatId), []);
  assert.deepEqual(contents(dir, id), ['hello', 'hi', 'start a fresh chat', 'Starting a fresh chat.']);
});

test('new_chat with a carry summary puts the summary in the fresh chat, on the same backend', async () => {
  const { dir, mgr, id, seen, finish } = await running([['plan the trip', 'Lisbon']], 'fresh chat, keep the gist');
  assert.equal(mgr.requestControl({ workspaceId: 'ws1', chatId: id, action: 'new_chat', carrySummary: 'Trip: Lisbon, 3 days.' }).status, 200);
  finish('Fresh chat, gist carried.');
  await until(() => controlEvent(seen), 'the move');
  const fresh = buildAgentTranscript(dir, controlEvent(seen).newChatId);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].role, 'assistant');
  assert.match(fresh[0].content, /Trip: Lisbon, 3 days\./);
  assert.equal(listAgentChats(dir).find((c) => c.id === controlEvent(seen).newChatId).backend, 'pi');
});

test('rewind removes the previous exchange AND the request in place, returns the prompt, and can be undone', async () => {
  const { dir, mgr, id, seen, finish } = await running([['first', 'one'], ['second', 'two']], 'rewind to my last message');
  const r = mgr.requestControl({ workspaceId: 'ws1', chatId: id, action: 'rewind' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.description, /second/);
  finish('Rewinding.');
  await until(() => controlEvent(seen), 'the rewind');
  const ev = controlEvent(seen);
  assert.equal(ev.action, 'rewind');
  assert.equal(ev.rewoundPrompt, 'second');
  assert.deepEqual(contents(dir, id), ['first', 'one']);
  assert.equal(listAgentChats(dir).length, 1, 'no copy of the chat is made');
  await mgr.undoRewind('ws1', id);
  assert.ok(contents(dir, id).includes('rewind to my last message'), 'undo restores the request in the same chat');
});

test('rewind count=2 goes back two of the user\'s messages', async () => {
  const { dir, mgr, id, seen, finish } = await running([['a', '1'], ['b', '2'], ['c', '3']], 'go back two');
  assert.equal(mgr.requestControl({ workspaceId: 'ws1', chatId: id, action: 'rewind', count: 2 }).status, 200);
  finish('Going back two.');
  await until(() => controlEvent(seen), 'the rewind');
  assert.equal(controlEvent(seen).rewoundPrompt, 'b');
  assert.deepEqual(contents(dir, id), ['a', '1']);
});

test('rewind with nothing earlier is refused up front and queues nothing', async () => {
  const { dir, mgr, id, seen, finish } = await running([], 'rewind');
  const r = mgr.requestControl({ workspaceId: 'ws1', chatId: id, action: 'rewind' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /nothing to rewind/i);
  finish('Nothing to rewind.');
  await sleep(300);
  assert.equal(controlEvent(seen), undefined);
  assert.deepEqual(contents(dir, id), ['rewind', 'Nothing to rewind.']);
});

test('fork names a copy of the whole chat; the original is untouched', async () => {
  const { dir, mgr, id, seen, finish } = await running([['x', 'y']], 'fork this');
  assert.equal(mgr.requestControl({ workspaceId: 'ws1', chatId: id, action: 'fork' }).status, 200);
  finish('Forking.');
  await until(() => controlEvent(seen), 'the fork');
  const ev = controlEvent(seen);
  assert.equal(ev.action, 'fork');
  assert.deepEqual(contents(dir, ev.newChatId), contents(dir, id));
});

test('a second request while one is queued is refused; bad input is refused; nothing runs twice', async () => {
  const { dir, mgr, id, finish } = await running([['x', 'y']], 'new chat');
  const req = (b) => mgr.requestControl({ workspaceId: 'ws1', chatId: id, ...b });
  assert.equal(req({ action: 'new_chat' }).status, 200);
  assert.equal(req({ action: 'fork' }).status, 409);
  assert.equal(req({ action: 'explode' }).status, 400);
  assert.equal(req({ action: 'rewind', count: 0 }).status, 400);
  assert.equal(req({ action: 'new_chat', carrySummary: '   ' }).status, 400);
  assert.equal(mgr.requestControl({ workspaceId: 'ws1', chatId: 'ac-nosuch-chat', action: 'new_chat' }).status, 404);
  assert.equal(mgr.requestControl({ workspaceId: 'ws1', chatId: '../x', action: 'new_chat' }).status, 400);
  assert.equal(mgr.requestControl({ workspaceId: 'ws-nope', chatId: id, action: 'new_chat' }).status, 404);
  finish('ok');
  await sleep(500);
  assert.equal(listAgentChats(dir).length, 2, 'the original plus exactly one fresh chat');
});

test('a request for a chat with no turn running runs right away', async () => {
  const { dir, mgr } = setup();
  const chat = createAgentChat(dir, { backend: 'pi' });
  appendAgentEvent(dir, chat.id, { type: 'user_message', text: 'x' });
  const seen = [];
  mgr.subscribe('ws1', chat.id, (e) => seen.push(e));
  assert.equal(mgr.requestControl({ workspaceId: 'ws1', chatId: chat.id, action: 'new_chat' }).status, 200);
  await until(() => controlEvent(seen), 'the move');
});

// --- the socket: what a bound tab is told ---------------------------------------------

function fakeWs() {
  const handlers = {};
  return {
    readyState: 1,
    sent: [],
    on(ev, h) { handlers[ev] = h; },
    send(d) { this.sent.push(JSON.parse(d)); },
    close() {},
  };
}
const lastOf = (ws, type) => [...ws.sent].reverse().find((m) => m.type === type);

test('a bound tab is told chat_created for a new chat, and never sees the raw control event', async () => {
  const env = await running([['x', 'y']], 'new chat');
  const ws = fakeWs();
  await handleAgentConnection(ws, { workspaceId: 'ws1', chatId: env.id, manager: env.mgr, sttService: null, ttsService: null });
  env.mgr.requestControl({ workspaceId: 'ws1', chatId: env.id, action: 'new_chat' });
  env.finish('Fresh.');
  await until(() => lastOf(ws, 'chat_created'), 'chat_created');
  const created = lastOf(ws, 'chat_created');
  assert.equal(created.chatId, controlEvent(env.seen).newChatId);
  assert.equal(created.backend, 'pi');
  assert.ok(created.chats.some((c) => c.id === created.chatId));
  assert.equal(lastOf(ws, 'chat_control'), undefined);
});

test('a bound tab is told the rewind as agent_history with the rewound prompt', async () => {
  const env = await running([['first', 'one'], ['second', 'two']], 'rewind');
  const ws = fakeWs();
  await handleAgentConnection(ws, { workspaceId: 'ws1', chatId: env.id, manager: env.mgr, sttService: null, ttsService: null });
  env.mgr.requestControl({ workspaceId: 'ws1', chatId: env.id, action: 'rewind' });
  env.finish('Rewinding.');
  await until(() => lastOf(ws, 'agent_history')?.rewoundPrompt, 'the rewound history');
  const h = lastOf(ws, 'agent_history');
  assert.equal(h.chatId, env.id);
  assert.equal(h.rewoundPrompt, 'second');
  assert.deepEqual(h.messages.map((m) => m.content), ['first', 'one']);
});

test('a bound tab is told chat_created with forkedFromChatId for a fork', async () => {
  const env = await running([['x', 'y']], 'fork');
  const ws = fakeWs();
  await handleAgentConnection(ws, { workspaceId: 'ws1', chatId: env.id, manager: env.mgr, sttService: null, ttsService: null });
  env.mgr.requestControl({ workspaceId: 'ws1', chatId: env.id, action: 'fork' });
  env.finish('Forking.');
  await until(() => lastOf(ws, 'chat_created'), 'chat_created');
  assert.equal(lastOf(ws, 'chat_created').forkedFromChatId, env.id);
});

// --- the door and the Claude lane ---------------------------------------------------

test('POST /api/chat/control with a workspaceId reaches the workspace door', async () => {
  const { dir, mgr } = setup();
  const chat = createAgentChat(dir, { backend: 'pi' });
  appendAgentEvent(dir, chat.id, { type: 'user_message', text: 'x' });
  const app = express();
  app.use(express.json());
  app.use('/api/chat', createChatRestRouter(dir, {
    mainChats: null, getChatSettingsManager: () => null, getChatControl: () => null, getWorkspaceControl: () => ({ request: (b) => mgr.requestControl(b) }),
  }));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/chat/control`;
    const post = (body) => fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await post({ workspaceId: 'ws1', chatId: chat.id })).status, 400);
    const ok = await post({ workspaceId: 'ws1', chatId: chat.id, action: 'fork' });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).queued, true);
  } finally {
    server.close();
  }
});

test('a claude-code workspace chat gets an MCP config built for THAT chat', async () => {
  const { dir, mgr, mcpCalls } = setup();
  const chat = await mgr.createChat('ws1', { backend: 'claude-code' });
  await mgr.getOrCreateAgent('ws1', chat.id);
  // projectDir: the workspace folder, for memory_write scope 'project'.
  assert.deepEqual(mcpCalls.at(-1), { workspaceId: 'ws1', chatId: chat.id, projectDir: dir });
});

test('deleting a workspace chat removes its per-chat MCP config file', async () => {
  const { dir, mgr } = setup();
  const chat = createAgentChat(dir, { backend: 'claude-code' });
  const cfg = writePiMcpConfig({ projectRoot: dir, capabilityTools: true, workspaceId: 'ws1', chatId: chat.id });
  assert.ok(fs.existsSync(cfg));
  await mgr.deleteChat('ws1', chat.id);
  assert.equal(fs.existsSync(cfg), false);
  assert.equal(readAgentEvents(dir, chat.id).length, 0);
});

// --- harness and model (plan 2026-10-21-general-manager.md, B3) -----------------------

const CATALOG = ['zen/big-pickle', 'zen/glm-flash'].map((s) => ({ provider: s.split('/')[0], id: s.split('/')[1] }));
await initModelCatalog('unused', {
  buildInfra: async () => ({ modelRegistry: { getAll: () => CATALOG, find: (p, id) => CATALOG.find((m) => m.provider === p && m.id === id) } }),
});

/** A workspace chat on `backend` with one exchange and no turn running. */
function idle(backend, model = null) {
  const env = setup();
  const chat = createAgentChat(env.dir, { backend, model });
  appendAgentEvent(env.dir, chat.id, { type: 'user_message', text: 'x' });
  appendAgentEvent(env.dir, chat.id, { type: 'assistant_message', text: 'y' });
  const seen = [];
  env.mgr.subscribe('ws1', chat.id, (e) => seen.push(e));
  const req = (b) => env.mgr.requestControl({ workspaceId: 'ws1', chatId: chat.id, ...b });
  return { ...env, id: chat.id, seen, req };
}
const record = (dir, id) => listAgentChats(dir).find((c) => c.id === id);

test('workspace new_chat with nothing named stays on this chat\'s harness AND model', async () => {
  const { dir, seen, req } = idle('claude-code', 'opus');
  assert.equal(req({ action: 'new_chat' }).status, 200);
  await until(() => controlEvent(seen), 'the move');
  const fresh = record(dir, controlEvent(seen).newChatId);
  assert.deepEqual([fresh.backend, fresh.model], ['claude-code', 'opus']);
});

test('workspace new_chat on a named harness and model; unknown harness and unknown pi model refused', async () => {
  const { dir, seen, req } = idle('pi');
  assert.equal(req({ action: 'new_chat', harness: 'opencode' }).body.error, 'harness must be one of "pi" or "claude-code", got "opencode"');
  assert.match(req({ action: 'new_chat', model: 'zen/glm-flsh' }).body.error, /not in the pi model catalog; closest: zen\/glm-flash/);
  assert.equal(req({ action: 'new_chat', harness: 'claude-code', model: 'sonnet' }).status, 200);
  await until(() => controlEvent(seen), 'the move');
  const fresh = record(dir, controlEvent(seen).newChatId);
  assert.deepEqual([fresh.backend, fresh.model], ['claude-code', 'sonnet']);
});

test('workspace fork onto another harness needs a carry summary, then is a new chat there carrying it', async () => {
  const { dir, id, seen, req } = idle('claude-code');
  assert.equal(req({ action: 'fork', harness: 'pi' }).status, 400);
  assert.equal(req({ action: 'fork', harness: 'pi', carrySummary: 'the gist' }).status, 200);
  await until(() => controlEvent(seen), 'the move');
  const ev = controlEvent(seen);
  assert.equal(ev.action, 'fork');
  assert.equal(record(dir, ev.newChatId).backend, 'pi');
  assert.deepEqual(contents(dir, ev.newChatId), ['Carried over from "New chat":\n\nthe gist']);
  assert.deepEqual(contents(dir, id), ['x', 'y']);
});

test('workspace same-harness fork with a named model: a real copy, on that model', async () => {
  const { dir, id, seen, req } = idle('pi');
  assert.equal(req({ action: 'fork', model: 'zen/big-pickle' }).status, 200);
  await until(() => controlEvent(seen), 'the fork');
  const ev = controlEvent(seen);
  assert.deepEqual(contents(dir, ev.newChatId), contents(dir, id));
  assert.equal(record(dir, ev.newChatId).model, 'zen/big-pickle');
});

test('workspace set_model changes this chat\'s model only, and a bound tab is re-sent its history', async () => {
  const env = idle('claude-code');
  const other = createAgentChat(env.dir, { backend: 'claude-code' });
  const ws = fakeWs();
  await handleAgentConnection(ws, { workspaceId: 'ws1', chatId: env.id, manager: env.mgr, sttService: null, ttsService: null });
  const before = ws.sent.filter((m) => m.type === 'agent_history').length;
  assert.equal(env.req({ action: 'set_model', model: 'opus' }).status, 200);
  await until(() => record(env.dir, env.id).model === 'opus', 'the model');
  assert.equal(record(env.dir, other.id).model, null);
  await until(() => ws.sent.filter((m) => m.type === 'agent_history').length > before, 'a fresh agent_history');
  assert.equal(lastOf(ws, 'chat_created'), undefined, 'set_model opens no chat');
});
