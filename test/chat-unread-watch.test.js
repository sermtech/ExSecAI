/**
 * UNREAD MEANS NOBODY WAS WATCHING (2026-10-20). A socket that SHOWS a chat is
 * not the same as a person watching it: the voice roster holds a socket on a
 * chat until its reply settles, and the app-wide General socket keeps showing
 * the last General chat with the panel closed or the browser tab hidden. Only a
 * socket that has said `{type:'watch', watching:true}` counts, on both chat
 * surfaces, so a reply that lands while nobody looks reads as unread.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { handleAgentConnection } from '../scripts/dashboard/server/routes/realtime/workspace-agent.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, what) {
  for (let i = 0; i < 150; i++) { if (pred()) return; await sleep(10); }
  throw new Error(`timed out waiting for ${what}`);
}

function fakeWs() {
  const handlers = {};
  return {
    readyState: 1,
    sent: [],
    on(event, handler) { handlers[event] = handler; },
    emit(event, ...args) { return handlers[event]?.(...args); },
    send(data) { this.sent.push(JSON.parse(data)); },
  };
}

// ---------------------------------------------------------------- General chats

function fakeSession() {
  const subs = new Set();
  const s = {
    isStreaming: false,
    model: { provider: 'fake', id: 'fake' },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    emit(e) { for (const fn of [...subs]) fn(e); },
    prompt() {
      s.isStreaming = true;
      s.emit({ type: 'agent_start' });
      return new Promise((resolve) => { s._resolve = resolve; });
    },
    finish(text) {
      s.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });
      s.emit({ type: 'turn_end' });
      s.isStreaming = false;
      s.emit({ type: 'agent_end' });
      s._resolve?.();
    },
    abort() { s.isStreaming = false; s.emit({ type: 'agent_end' }); s._resolve?.(); },
    getSessionStats() { return { cost: 0 }; },
  };
  return s;
}

function generalSetup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-unread-watch-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    chat_backend: 'pi',
    chat_inactivity_timeout_minutes: 0,
    factory_enable_multiagent_injection: false,
    factory_enable_pre_execution_planning: false,
    factory_enable_evaluation: false,
    factory_enable_checkpoints: false,
    factory_enable_skill_extraction: false,
    factory_enable_model_per_role: false,
  }));
  const sessions = [];
  const mainChats = new MainChatPool(root, {
    managerOptions: {
      bootstrap: async () => { const session = fakeSession(); sessions.push(session); return { session }; },
      disposeSession: async () => {},
    },
    reflect: null,
  });
  const { wss } = setupChatWebSocket(root, mainChats, {});
  const connect = () => { const ws = fakeWs(); wss.emit('connection', ws, { url: '/ws/chat' }); return ws; };
  const state = (chatId) => [...mainChats.getLaneActivityRows()].find((r) => r.chatId === chatId)?.state ?? 'idle';
  return { root, sessions, connect, state, mainChats };
}

const send = (ws, m) => ws.emit('message', Buffer.from(JSON.stringify(m)), false);
const shownChat = (ws) => [...ws.sent].reverse().find((m) => m.type === 'chat_history')?.chatId;

async function generalTurn(t, ws, chatId) {
  send(ws, { type: 'prompt', text: 'go', chatId });
  await until(() => t.sessions.length === 1 && t.sessions[0].isStreaming, 'the turn to run');
  t.sessions[0].finish('done');
  await until(() => !t.sessions[0].isStreaming, 'the turn to end');
  await sleep(20);
}

test('General: a socket that SHOWS a chat but does not watch it leaves the answer unread', async () => {
  const t = generalSetup();
  const a = chatStore.createChat(t.root, { messages: [{ role: 'user', content: 'a' }] }).id;
  const ws = t.connect();
  send(ws, { type: 'open_chat', id: a });
  await until(() => shownChat(ws) === a, 'chat A on the socket');
  await generalTurn(t, ws, a);
  assert.equal(t.state(a), 'unread');
});

test('General: watch:true reads the chat, and an answer that lands while watching is idle', async () => {
  const t = generalSetup();
  const a = chatStore.createChat(t.root, { messages: [{ role: 'user', content: 'a' }] }).id;
  const ws = t.connect();
  send(ws, { type: 'open_chat', id: a });
  await until(() => shownChat(ws) === a, 'chat A on the socket');
  await generalTurn(t, ws, a);
  assert.equal(t.state(a), 'unread');
  send(ws, { type: 'watch', watching: true });
  await until(() => t.state(a) === 'idle', 'watching to read the chat');

  send(ws, { type: 'prompt', text: 'again', chatId: a });
  await until(() => t.sessions[0].isStreaming, 'the second turn to run');
  t.sessions[0].finish('done again');
  await sleep(20);
  assert.equal(t.state(a), 'idle', 'watched while it ended');
});

// SPEAKERS (2026-10-25): desk chat's one-speaker rule asks whether a tab will
// READ the chat aloud, which is `tts_auto.speaks` -- not whether it shows it.
// ChatPanel's socket keeps showing the main chat while an agent is on screen.
test('General: tts_auto.speaks decides whether a socket showing a chat counts as its speaker', async () => {
  const t = generalSetup();
  const a = chatStore.createChat(t.root, { messages: [{ role: 'user', content: 'a' }] }).id;
  const ws = t.connect();
  send(ws, { type: 'open_chat', id: a });
  await until(() => shownChat(ws) === a, 'chat A on the socket');
  assert.equal(t.mainChats.speakers(a), 0, 'no tts_auto yet: not a speaker');
  send(ws, { type: 'tts_auto', live: true, backend: 'browser', speaks: true });
  await until(() => t.mainChats.speakers(a) === 1, 'the socket to count as a speaker');
  send(ws, { type: 'tts_auto', live: false, backend: 'browser', speaks: false });
  await until(() => t.mainChats.speakers(a) === 0, 'speaks:false to drop it');
  assert.equal(t.mainChats.showing(a), 1, 'still showing the chat');
  // A bundle older than the field: a tts_auto with no `speaks` keeps the old rule.
  send(ws, { type: 'tts_auto', live: false, backend: 'browser' });
  await until(() => t.mainChats.speakers(a) === 1, 'absent speaks to count as speaking');
  ws.emit('close');
  await until(() => t.mainChats.speakers(a) === 0, 'a closed socket to stop counting');
});

test('General: watch:false (panel closed, tab hidden) makes the next answer unread again', async () => {
  const t = generalSetup();
  const a = chatStore.createChat(t.root, { messages: [{ role: 'user', content: 'a' }] }).id;
  const ws = t.connect();
  send(ws, { type: 'open_chat', id: a });
  await until(() => shownChat(ws) === a, 'chat A on the socket');
  send(ws, { type: 'watch', watching: true });
  send(ws, { type: 'watch', watching: false });
  await generalTurn(t, ws, a);
  assert.equal(t.state(a), 'unread');
});

test('General: SHOWING is counted apart from watching (desk chat must not talk over a tab that will speak)', async () => {
  const t = generalSetup();
  const a = chatStore.createChat(t.root, { messages: [{ role: 'user', content: 'a' }] }).id;
  const b = chatStore.createChat(t.root, { messages: [{ role: 'user', content: 'b' }] }).id;
  const ws = t.connect();
  send(ws, { type: 'open_chat', id: a });
  await until(() => shownChat(ws) === a, 'chat A on the socket');
  assert.equal(t.mainChats.showing(a), 1, 'shown, though nobody watches');
  assert.equal(t.mainChats.viewers(a), 0);
  send(ws, { type: 'open_chat', id: b });
  await until(() => shownChat(ws) === b, 'chat B on the socket');
  assert.deepEqual([t.mainChats.showing(a), t.mainChats.showing(b)], [0, 1]);
  ws.emit('close');
  assert.equal(t.mainChats.showing(b), 0);
});

// ---------------------------------------------------------------- workspace agent chats

function workspaceManager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-unread-watch-'));
  return new WorkspaceAgentManager({
    // Every prompt is one whole turn: the fake streams, ends the turn, ends the run.
    backendFactory: (_w, chat) => makeFakeBackend({
      name: chat.backend,
      script: () => [{ type: 'text_delta', delta: 'x' }, { type: 'turn_end', text: 'done' }, { type: 'agent_end' }],
    }),
    wsManager: { get(id) { return { id, directory: dir }; } },
    projectRoot: dir,
    threadManager: { async delegate() { return {}; } },
    memorySearch: async () => [],
    computeChanges: () => ({ base: null, files: [] }),
    readSettings: () => ({ max_parallel_chats: 4, fast_mode_enabled: false }),
  });
}

const workspaceTurn = (mgr, chatId) => mgr.prompt('w1', chatId, { text: 'go' });

test('workspace: a bound socket that never watches (a voice-roster socket) leaves the answer unread', async () => {
  const mgr = workspaceManager();
  const a = await mgr.createChat('w1', { backend: 'pi' });
  await handleAgentConnection(fakeWs(), { workspaceId: 'w1', chatId: a.id, manager: mgr });
  await workspaceTurn(mgr, a.id);
  assert.equal(mgr.getActivity('w1', a.id).state, 'unread');
});

test('workspace: connecting does not read the chat; watch:true does', async () => {
  const mgr = workspaceManager();
  const a = await mgr.createChat('w1', { backend: 'pi' });
  await workspaceTurn(mgr, a.id);
  const ws = fakeWs();
  await handleAgentConnection(ws, { workspaceId: 'w1', chatId: a.id, manager: mgr });
  assert.equal(mgr.getActivity('w1', a.id).state, 'unread', 'connect alone is not a person looking');
  await ws.emit('message', JSON.stringify({ type: 'watch', watching: true }));
  assert.equal(mgr.getActivity('w1', a.id).state, 'idle');
});

test('workspace: an answer that ends while watched is idle; after watch:false or close it is unread', async () => {
  const mgr = workspaceManager();
  const a = await mgr.createChat('w1', { backend: 'pi' });
  const ws = fakeWs();
  await handleAgentConnection(ws, { workspaceId: 'w1', chatId: a.id, manager: mgr });
  await ws.emit('message', JSON.stringify({ type: 'watch', watching: true }));
  await workspaceTurn(mgr, a.id);
  assert.equal(mgr.getActivity('w1', a.id).state, 'idle');

  await ws.emit('message', JSON.stringify({ type: 'watch', watching: false }));
  await workspaceTurn(mgr, a.id);
  assert.equal(mgr.getActivity('w1', a.id).state, 'unread');

  await ws.emit('message', JSON.stringify({ type: 'watch', watching: true }));
  assert.equal(mgr.getActivity('w1', a.id).state, 'idle');
  await ws.emit('close');
  await workspaceTurn(mgr, a.id);
  assert.equal(mgr.getActivity('w1', a.id).state, 'unread', 'a closed socket watches nothing');
});
