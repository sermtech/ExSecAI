/**
 * The main chat socket with parallel chats, driven through the REAL handler, pool,
 * managers and routers (only the Pi session is fake).
 * Spec: docs/plans/2026-10-01-main-chat-parallel-and-delete.md.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { writePack } from './helpers/agent-pack-fixture.js';

const OPEN = 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-chat-parallel-'));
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
  return root;
}

function fakeSession() {
  const subs = new Set();
  const s = {
    isStreaming: false,
    aborted: 0,
    /** Every session.prompt call: {text, options} (a follow-up carries streamingBehavior). */
    prompts: [],
    model: { provider: 'fake', id: 'fake' },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    emit(e) { for (const fn of [...subs]) fn(e); },
    prompt(text, options) {
      s.prompts.push({ text, options });
      s.isStreaming = true;
      s.emit({ type: 'agent_start' });
      return new Promise((resolve) => { s._resolve = resolve; });
    },
    say(text) { s.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } }); },
    finish(text) {
      s.say(text);
      s.emit({ type: 'turn_end' });
      s.isStreaming = false;
      s.emit({ type: 'agent_end' });
      s._resolve?.();
    },
    // As the SDK's handleRunFailure: an aborted run ends with an 'aborted' assistant message.
    abort() {
      s.aborted++;
      s.emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'aborted', errorMessage: 'Request was aborted.' } });
      s.isStreaming = false;
      s.emit({ type: 'agent_end' });
      s._resolve?.();
    },
    clearQueue() { return { steering: [], followUp: [] }; },
    getSessionStats() { return { cost: 0 }; },
  };
  return s;
}

function createFakeWs() {
  const handlers = {};
  return {
    readyState: OPEN,
    sent: [],
    on(event, handler) { handlers[event] = handler; },
    emit(event, ...args) { return handlers[event]?.(...args); },
    send(data) { this.sent.push(JSON.parse(data)); },
  };
}

/**
 * A fake Claude backend: `prompt` is the hand-off; the test emits the turn's events.
 * Like the real one (claude-backend.js#prompt), it REFUSES a prompt while a turn is
 * in flight; a terminal event (agent_end, error) ends the turn.
 */
function fakeClaude() {
  const subs = new Set();
  let inFlight = false;
  return {
    name: 'claude-code',
    prompts: [],
    subscribe(h) { subs.add(h); return () => subs.delete(h); },
    emit(e) {
      if (e.type === 'agent_end' || e.type === 'error') inFlight = false;
      for (const h of [...subs]) h(e);
    },
    async getOrCreateSession() {},
    async prompt(input) {
      if (inFlight) throw new Error('A turn is already in progress; abort it before sending another.');
      inFlight = true;
      this.prompts.push(input.text);
    },
    abort() { inFlight = false; return Promise.resolve(); },
    async setModel() {},
    async dispose() { subs.clear(); },
  };
}

function setup({ disposeSession = async () => {} } = {}) {
  const root = tempRoot();
  const sessions = [];
  const claudes = [];
  const mainChats = new MainChatPool(root, {
    managerOptions: {
      bootstrap: async () => { const session = fakeSession(); sessions.push(session); return { session }; },
      disposeSession,
      claudeFactory: () => { const c = fakeClaude(); claudes.push(c); return c; },
      writeMcpConfig: () => path.join(root, 'fake-mcp.json'),
    },
    reflect: null,
  });
  const { wss, chatSettingsManager, requestShow } = setupChatWebSocket(root, mainChats, {});
  const connect = (url = '/ws/chat') => { const ws = createFakeWs(); wss.emit('connection', ws, { url }); return ws; };
  return { root, sessions, claudes, mainChats, connect, chatSettingsManager, requestShow };
}

const send = (ws, m) => ws.emit('message', Buffer.from(JSON.stringify(m)), false);
const lastOf = (ws, type) => [...ws.sent].reverse().find((m) => m.type === type);
const shownChat = (ws) => lastOf(ws, 'chat_history')?.chatId;
async function until(pred, what) {
  for (let i = 0; i < 150; i++) { if (pred()) return; await sleep(10); }
  throw new Error(`timed out waiting for ${what}`);
}

test('one tab opening another chat does not move a second tab', async () => {
  const { root, connect } = setup();
  const a = chatStore.createChat(root, { messages: [{ role: 'user', content: 'a' }] }).id;
  const b = chatStore.createChat(root, { messages: [{ role: 'user', content: 'b' }] }).id;
  const t1 = connect();
  const t2 = connect();
  send(t1, { type: 'open_chat', id: a });
  send(t2, { type: 'open_chat', id: b });
  await until(() => shownChat(t1) === a && shownChat(t2) === b, 'both tabs to open');
  const t1Before = t1.sent.length;
  send(t2, { type: 'open_chat', id: a });
  await until(() => shownChat(t2) === a, 'tab 2 to move');
  assert.equal(t1.sent.filter((m, i) => i >= t1Before && m.type === 'chat_history').length, 0, 'tab 1 got no new chat_history');
  assert.equal(shownChat(t1), a);
});

test('New chat in one tab leaves a turn running in another tab streaming and saved', async () => {
  const { root, sessions, connect } = setup();
  const a = chatStore.createChat(root, { messages: [{ role: 'user', content: 'earlier' }] }).id;
  const t1 = connect();
  const t2 = connect();
  send(t1, { type: 'open_chat', id: a });
  send(t2, { type: 'open_chat', id: a });
  await until(() => shownChat(t1) === a && shownChat(t2) === a, 'tabs on chat A');
  send(t1, { type: 'prompt', text: 'long job', chatId: a });
  await until(() => sessions.length === 1 && sessions[0].isStreaming, 'chat A to run');

  send(t2, { type: 'new_session' });
  await until(() => shownChat(t2) && shownChat(t2) !== a, 'tab 2 on a new chat');
  assert.equal(sessions[0].aborted, 0, 'New chat did not abort chat A');

  sessions[0].finish('A finished');
  await until(() => t1.sent.some((m) => m.type === 'agent_end' && m.chatId === a), 'chat A to end');
  assert.ok(t1.sent.some((m) => m.type === 'text_delta' && m.delta === 'A finished' && m.chatId === a), 'tab 1 saw A stream');
  assert.ok(!t2.sent.some((m) => m.type === 'text_delta' && m.chatId === a && m.delta === 'A finished'), 'tab 2, now elsewhere, did not');
  const saved = chatStore.loadChat(root, a).messages.filter((m) => m.role === 'assistant').map((m) => m.content);
  assert.deepEqual(saved, ['A finished']);
});

test('a prompt sent from one tab shows as a user message in every tab on that chat, under its id', async () => {
  const { root, sessions, connect } = setup();
  const a = chatStore.createChat(root, { messages: [{ role: 'user', content: 'earlier' }] }).id;
  const b = chatStore.createChat(root, { messages: [{ role: 'user', content: 'other' }] }).id;
  const phone = connect();
  const desk = connect();
  const elsewhere = connect();
  send(phone, { type: 'open_chat', id: a });
  send(desk, { type: 'open_chat', id: a });
  send(elsewhere, { type: 'open_chat', id: b });
  await until(() => shownChat(phone) === a && shownChat(desk) === a && shownChat(elsewhere) === b, 'tabs open');
  const messageId = 'msg-1760000000000-abc123';
  send(phone, { type: 'prompt', text: 'from my phone', chatId: a, messageId });
  await until(() => sessions.length === 1 && sessions[0].isStreaming, 'chat A to run');

  for (const ws of [phone, desk]) {
    const echo = ws.sent.find((m) => m.type === 'user_message_received');
    assert.ok(echo, 'tab got the user message');
    assert.equal(echo.chatId, a);
    assert.equal(echo.message.id, messageId);
    assert.equal(echo.message.content, 'from my phone');
    assert.equal(echo.message.role, 'user');
  }
  assert.ok(!elsewhere.sent.some((m) => m.type === 'user_message_received'), 'a tab on another chat did not');
  sessions[0].finish('done');
});

test('a rewind that ends after the tab switched away leaves the tab on the chat it switched to', async () => {
  // Stopping the live session takes time (a Claude child is killed); the tab can move meanwhile.
  const { root, sessions, connect } = setup({ disposeSession: () => sleep(200) });
  const a = chatStore.createChat(root, { messages: [
    { id: 'msg-1-one', role: 'user', content: 'one' },
    { id: 'msg-2-two', role: 'assistant', content: 'two' },
  ] }).id;
  const b = chatStore.createChat(root, { messages: [{ role: 'user', content: 'b' }] }).id;
  const tab = connect();
  const other = connect();
  send(tab, { type: 'open_chat', id: a });
  send(other, { type: 'open_chat', id: a });
  await until(() => shownChat(tab) === a && shownChat(other) === a, 'both tabs on A');
  send(tab, { type: 'prompt', text: 'run', chatId: a, messageId: 'msg-3-run' });
  await until(() => sessions.length === 1 && sessions[0].isStreaming, 'A running');

  send(tab, { type: 'rewind_to_message', messageId: 'msg-1-one' });
  send(tab, { type: 'open_chat', id: b });
  await until(() => other.sent.some((m) => m.type === 'chat_history' && m.chatId === a && m.messages.length === 0), 'the rewind to finish');
  await sleep(20);

  assert.equal(shownChat(tab), b, 'the tab stays on the chat it switched to');
  assert.ok(!tab.sent.some((m) => m.type === 'chat_history' && m.rewoundPrompt), 'the rewound words of the chat it left are not put in this composer');
  send(tab, { type: 'prompt', text: 'next', chatId: b, messageId: 'msg-4-next' });
  await sleep(20);
  assert.equal(lastOf(tab, 'error'), undefined, 'a prompt to the chat on screen is accepted');
});

test('deleting the chat a tab shows moves it to the most recent remaining chat, creating nothing', async () => {
  const { root, connect } = setup();
  const older = chatStore.createChat(root, { messages: [{ role: 'user', content: 'o' }] }).id;
  await sleep(5);
  const shown = chatStore.createChat(root, { messages: [{ role: 'user', content: 's' }] }).id;
  const t1 = connect();
  send(t1, { type: 'open_chat', id: shown });
  await until(() => shownChat(t1) === shown, 'tab on the chat');
  send(t1, { type: 'delete_chat', id: shown });
  await until(() => lastOf(t1, 'delete_result'), 'the delete result');
  assert.deepEqual(lastOf(t1, 'delete_result'), { type: 'delete_result', deleted: [shown], failed: [] });
  assert.equal(shownChat(t1), older);
  assert.deepEqual(chatStore.listChats(root).map((c) => c.id), [older], 'no blank chat was created');
});

test('deleting the last chat leaves exactly one empty chat', async () => {
  const { root, connect } = setup();
  const t1 = connect();
  const only = shownChat(t1);
  assert.ok(only);
  chatStore.appendMessage(root, only, { role: 'user', content: 'x' });
  send(t1, { type: 'delete_chat', id: only });
  await until(() => lastOf(t1, 'delete_result'), 'the delete result');
  const left = chatStore.listChats(root);
  assert.equal(left.length, 1);
  assert.notEqual(left[0].id, only);
  assert.equal(shownChat(t1), left[0].id);
});

test('deleting several chats at once, and a bad id is reported, not swallowed', async () => {
  const { root, connect } = setup();
  const x = chatStore.createChat(root, { messages: [{ role: 'user', content: 'x' }] }).id;
  const y = chatStore.createChat(root, { messages: [{ role: 'user', content: 'y' }] }).id;
  const t1 = connect();
  send(t1, { type: 'delete_chat', ids: [x, y, '../escape'] });
  await until(() => lastOf(t1, 'delete_result'), 'the delete result');
  const r = lastOf(t1, 'delete_result');
  assert.deepEqual(r.deleted.sort(), [x, y].sort());
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].error, /invalid chat id/);
  assert.ok(t1.sent.some((m) => m.type === 'error' && /Failed to delete chat/.test(m.error)));
});

test('repeated New chat reuses the empty chat instead of piling up blanks', async () => {
  const { root, connect } = setup();
  const t1 = connect();
  send(t1, { type: 'new_session' });
  send(t1, { type: 'new_session' });
  send(t1, { type: 'new_session' });
  await sleep(50);
  assert.equal(chatStore.listChats(root).length, 1);
});

// --- A prompt runs in the chat it NAMES (2026-10-15, routing by name 2026-10-20) ---
// Two voice turns landed in a pi chat the owner believed was not on screen: a
// page reload had put the tab on the server's default chat. The client now
// NAMES the chat on screen at the keypress, and the server runs the prompt in
// that chat -- whatever the socket shows when it ARRIVES. Comparing the two
// refused correct prompts whenever the send path awaited something (a location
// fix, up to 15 s) while the owner clicked to the next chat (2026-10-20).

test('a prompt without a chatId is refused and persists nothing', async () => {
  const { root, sessions, connect } = setup();
  const a = chatStore.createChat(root, {}).id;
  const t = connect();
  send(t, { type: 'open_chat', id: a });
  await until(() => shownChat(t) === a, 'tab on A');
  await send(t, { type: 'prompt', text: 'hello' });
  const err = lastOf(t, 'error');
  assert.equal(err?.code, 'chat_required');
  assert.match(err.error, /reload/i);
  assert.equal(chatStore.loadChat(root, a).messages.length, 0, 'nothing persisted');
  assert.equal(sessions.length, 0, 'no session prompted');
});

test('typed in A, tab moved to B before it arrived: it runs in A, B is untouched, and A shows it on return', async () => {
  const { root, sessions, connect } = setup();
  const a = chatStore.createChat(root, {}).id;
  const b = chatStore.createChat(root, {}).id;
  const t = connect();
  send(t, { type: 'open_chat', id: a });
  await until(() => shownChat(t) === a, 'tab on A');
  send(t, { type: 'open_chat', id: b });
  await until(() => shownChat(t) === b, 'tab moved to B');
  const sentBefore = t.sent.length;
  send(t, { type: 'prompt', text: 'typed in A', chatId: a, messageId: 'msg-1-abcdef' });
  await until(() => sessions.length === 1 && sessions[0].isStreaming, 'A to run');
  assert.equal(lastOf(t, 'error'), undefined, 'not refused');
  assert.deepEqual(chatStore.loadChat(root, a).messages.map((m) => m.content), ['typed in A']);
  assert.equal(chatStore.loadChat(root, a).messages[0].id, 'msg-1-abcdef', 'persisted under the id the page showed');
  assert.equal(chatStore.loadChat(root, b).messages.length, 0, 'B untouched');
  sessions[0].say('working');
  assert.ok(!t.sent.slice(sentBefore).some((m) => m.chatId === a), 'the tab on B hears nothing of A');
  send(t, { type: 'open_chat', id: a });
  await until(() => shownChat(t) === a, 'back on A');
  assert.equal(lastOf(t, 'chat_status')?.isStreaming, true, 'A shows its turn running');
});

test('a prompt naming a chat that no longer exists is refused with its messageId; nothing persisted', async () => {
  const { root, sessions, connect } = setup();
  const a = chatStore.createChat(root, {}).id;
  const t = connect(`/ws/chat?chat=${a}`);
  await send(t, { type: 'prompt', text: 'into the void', chatId: 'chat-1-nosuch', messageId: 'msg-3-abcdef' });
  const err = lastOf(t, 'error');
  assert.equal(err?.code, 'chat_missing');
  assert.equal(err.chatId, 'chat-1-nosuch');
  assert.equal(err.messageId, 'msg-3-abcdef');
  assert.equal(chatStore.loadChat(root, a).messages.length, 0);
  assert.equal(sessions.length, 0);
});

test('a prompt naming the chat the socket shows runs there', async () => {
  const { root, sessions, connect } = setup();
  const a = chatStore.createChat(root, {}).id;
  const t = connect();
  send(t, { type: 'open_chat', id: a });
  await until(() => shownChat(t) === a, 'tab on A');
  send(t, { type: 'prompt', text: 'for A', chatId: a });
  await until(() => sessions.length === 1 && sessions[0].isStreaming, 'A to run');
  sessions[0].finish('done');
  await until(() => t.sent.some((m) => m.type === 'agent_end' && m.chatId === a), 'A to end');
  assert.deepEqual(chatStore.loadChat(root, a).messages.map((m) => m.content), ['for A', 'done']);
});

test('an HTTP backend switch persists the default and moves no open tab', async () => {
  const { root, connect, chatSettingsManager } = setup();
  const a = chatStore.createChat(root, { backend: 'pi', messages: [{ role: 'user', content: 'x' }] }).id;
  chatStore.createChat(root, { backend: 'claude-code', messages: [{ role: 'user', content: 'y' }] });
  const t = connect();
  send(t, { type: 'open_chat', id: a });
  await until(() => shownChat(t) === a, 'tab on the pi chat');
  const before = t.sent.filter((m) => m.type === 'chat_history').length;
  await chatSettingsManager.setBackend(root, 'claude-code');
  assert.equal(t.sent.filter((m) => m.type === 'chat_history').length, before, 'no chat_history pushed');
  assert.equal(shownChat(t), a);
  const settings = JSON.parse(fs.readFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), 'utf8'));
  assert.equal(settings.chat_backend, 'claude-code');
  send(t, { type: 'prompt', text: 'still pi', chatId: a });
  await sleep(20);
  assert.equal(lastOf(t, 'error'), undefined, 'the tab still owns its chat');
});

// --- The client names the chat; the server never volunteers another (2026-10-18) ---
// A reconnect used to land on the server's DEFAULT chat and send its history before
// the tab's own open_chat moved it back: the screen flipped to another agent, and a
// prompt typed in that window was refused as chat_mismatch.

test('a connection naming its chat is shown that chat first and never the default', async () => {
  const { root, connect } = setup();
  const named = chatStore.createChat(root, { messages: [{ role: 'user', content: 'mine' }] }).id;
  await sleep(5);
  const newest = chatStore.createChat(root, { messages: [{ role: 'user', content: 'newest' }] }).id;
  const t = connect(`/ws/chat?chat=${encodeURIComponent(named)}`);
  const histories = t.sent.filter((m) => m.type === 'chat_history');
  assert.deepEqual(histories.map((m) => m.chatId), [named]);
  assert.ok(!t.sent.some((m) => m.chatId === newest), 'nothing about the default chat was sent');
  send(t, { type: 'prompt', text: 'right away', chatId: named });
  await sleep(20);
  assert.equal(lastOf(t, 'error'), undefined);
});

test('a connection naming an unknown chat lands on the default chat', async () => {
  const { root, connect } = setup();
  const only = chatStore.createChat(root, { messages: [{ role: 'user', content: 'x' }] }).id;
  const t = connect('/ws/chat?chat=chat-1-nosuch');
  assert.equal(shownChat(t), only);
});

test('requests that move the tab echo their requestId on the answering history, with no session_reset', async () => {
  const { root, connect } = setup();
  const a = chatStore.createChat(root, { messages: [{ role: 'user', content: 'a' }] }).id;
  const t = connect();
  send(t, { type: 'open_chat', id: a, requestId: 'r1' });
  await until(() => lastOf(t, 'chat_history')?.requestId === 'r1', 'open_chat echo');
  assert.equal(shownChat(t), a);
  send(t, { type: 'new_session', requestId: 'r2' });
  await until(() => lastOf(t, 'chat_history')?.requestId === 'r2', 'new_session echo');
  assert.notEqual(shownChat(t), a);
  send(t, { type: 'set_backend', backend: 'claude-code', requestId: 'r3' });
  await until(() => lastOf(t, 'chat_history')?.requestId === 'r3', 'set_backend echo');
  send(t, { type: 'open_chat', id: 'chat-1-nosuch', requestId: 'r4' });
  await until(() => lastOf(t, 'error')?.requestId === 'r4', 'a failed open echoes too');
  assert.ok(!t.sent.some((m) => m.type === 'session_reset'), 'session_reset is gone');
});

test('set_backend REFUSES an unknown harness, naming the legal list, and moves nothing (it used to coerce to pi)', async () => {
  const { root, connect } = setup();
  const a = chatStore.createChat(root, { backend: 'claude-code', messages: [{ role: 'user', content: 'a' }] }).id;
  const t = connect(`/ws/chat?chat=${a}`);
  send(t, { type: 'set_backend', backend: 'claude', requestId: 'r1' });
  await until(() => lastOf(t, 'error')?.requestId === 'r1', 'the refusal');
  assert.match(lastOf(t, 'error').error, /Invalid backend: claude \(expected "pi" or "claude-code"\)/);
  assert.equal(shownChat(t), a, 'the tab stays on its chat');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), 'utf8')).chat_backend, 'pi',
    'the default backend is not rewritten');
});

test('new_session {backend} opens a FRESH chat on that harness, not its most recent one', async () => {
  const { root, connect } = setup();
  const oldPi = chatStore.createChat(root, { backend: 'pi', messages: [{ role: 'user', content: 'old' }] }).id;
  await sleep(5);
  const claude = chatStore.createChat(root, { backend: 'claude-code', messages: [{ role: 'user', content: 'c' }] }).id;
  const t = connect(`/ws/chat?chat=${claude}`);
  send(t, { type: 'new_session', backend: 'pi', requestId: 'r1' });
  await until(() => lastOf(t, 'chat_history')?.requestId === 'r1', 'new_session echo');
  const landed = lastOf(t, 'chat_history');
  assert.notEqual(landed.chatId, oldPi, 'not the most recent Pi chat');
  assert.notEqual(landed.chatId, claude);
  assert.equal(landed.chatBackend, 'pi');
  assert.equal(landed.messages.length, 0, 'a fresh chat');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), 'utf8')).chat_backend, 'pi',
    'the default backend is not rewritten');
});

test('new_session REFUSES an unknown backend and moves nothing', async () => {
  const { root, connect } = setup();
  const a = chatStore.createChat(root, { messages: [{ role: 'user', content: 'a' }] }).id;
  const t = connect(`/ws/chat?chat=${a}`);
  send(t, { type: 'new_session', backend: 'claude', requestId: 'r1' });
  await until(() => lastOf(t, 'error')?.requestId === 'r1', 'the refusal');
  assert.match(lastOf(t, 'error').error, /Invalid backend: claude/);
  assert.equal(shownChat(t), a, 'the tab stays on its chat');
});

test('a tab moved off a deleted chat gets only the landing chat_history', async () => {
  const { root, connect } = setup();
  const older = chatStore.createChat(root, { messages: [{ role: 'user', content: 'o' }] }).id;
  await sleep(5);
  const shown = chatStore.createChat(root, { messages: [{ role: 'user', content: 's' }] }).id;
  const t1 = connect(`/ws/chat?chat=${shown}`);
  const t2 = connect(`/ws/chat?chat=${shown}`);
  send(t1, { type: 'delete_chat', id: shown });
  await until(() => shownChat(t2) === older, 'tab 2 moved');
  assert.ok(!t2.sent.some((m) => m.type === 'session_reset'));
});

test('a prompt for a chat the tab no longer shows is logged with both chats', async () => {
  const { root, connect } = setup();
  const a = chatStore.createChat(root, {}).id;
  const b = chatStore.createChat(root, {}).id;
  const t = connect(`/ws/chat?chat=${a}`);
  const lines = [];
  const orig = console.log;
  console.log = (...args) => { lines.push(args.join(' ')); };
  try {
    send(t, { type: 'prompt', text: 'x', chatId: b, messageId: 'msg-2-abcdef' });
    await until(() => lines.some((l) => l.includes('prompt chat=')), 'the prompt log line');
  } finally {
    console.log = orig;
  }
  assert.ok(lines.some((l) => l.includes('prompt chat=') && l.includes(`chat=${b}`) && l.includes(`viewed=${a}`)), lines.join('\n'));
});

// --- busy from the moment an owner prompt is accepted (General Manager review, 2026-10-21) ---
// A note delivered to the chat (MainChatPool#deliver: a fleet update) waits for the chat
// to be idle. The owner's prompt is saved first and only then PREPARED (memory search, a
// location lookup of up to 15 s, the factory pipeline, the session build); a chat that
// read as idle in that gap let the note start a turn ahead of the owner.

/**
 * Hold chat `chatId`'s next prompt in its PREPARATION: a factory pre-prompt stage
 * (multi-agent) that waits until the test calls the returned release.
 */
function holdPreparation(mainChats, chatId) {
  let release;
  const gate = new Promise((r) => { release = r; });
  const mgr = mainChats.runtime(chatId).manager;
  mgr.getFactoryConfig = () => null;
  mgr.getFactoryContext = () => ({
    getAdvSetting: (key, dflt) => (key === 'factory_enable_multiagent_injection' ? true : dflt),
    emitEvent: () => {},
    multiAgent: async () => { await gate; return { context: '' }; },
  });
  return release;
}

const userTexts = (root, id) => chatStore.loadChat(root, id).messages.filter((m) => m.role === 'user').map((m) => m.content);

test('Pi lane: a delivered note waits while the owner prompt is still being prepared, then runs after its turn', async () => {
  const { root, sessions, mainChats, connect } = setup();
  const a = chatStore.createChat(root, { messages: [{ id: 'm0', role: 'user', content: 'earlier' }] }).id;
  const release = holdPreparation(mainChats, a);
  const tab = connect();
  send(tab, { type: 'open_chat', id: a });
  await until(() => shownChat(tab) === a, 'the chat to open');
  send(tab, { type: 'prompt', text: 'owner question', chatId: a, messageId: 'msg-owner-1' });
  await until(() => userTexts(root, a).includes('owner question'), 'the owner prompt to be saved');
  assert.equal(mainChats.peek(a).manager.isRunning(), true, 'busy from the moment the prompt is accepted');
  assert.equal(mainChats.peek(a).manager.turnRequestMessageId(), 'msg-owner-1');

  const note = mainChats.deliver(a, '[Fleet update]\nnews');
  await sleep(450); // two of deliver's idle polls
  assert.deepEqual(userTexts(root, a), ['earlier', 'owner question'], 'the note did not jump the queue');

  release();
  await until(() => sessions.length === 1 && sessions[0].isStreaming, 'the owner turn to run');
  sessions[0].finish('owner answer');
  await until(() => userTexts(root, a).length === 3, 'the note after the owner turn');
  const roles = chatStore.loadChat(root, a).messages.map((m) => `${m.role}:${m.content.split('\n')[0]}`);
  assert.deepEqual(roles, ['user:earlier', 'user:owner question', 'assistant:owner answer', 'user:[Fleet update]']);
  await until(() => sessions[0].isStreaming, 'the note turn');
  sessions[0].finish('noted');
  await note;
});

test('Claude lane: busy from the accepted prompt through the hand-off until the turn ends; a note waits for it', async () => {
  const { root, claudes, mainChats, connect } = setup();
  const a = chatStore.createChat(root, { backend: 'claude-code', messages: [{ id: 'm0', role: 'user', content: 'earlier' }] }).id;
  const tab = connect();
  send(tab, { type: 'open_chat', id: a });
  await until(() => shownChat(tab) === a, 'the chat to open');
  send(tab, { type: 'prompt', text: 'owner question', chatId: a });
  await until(() => claudes[0]?.prompts.length === 1, 'the hand-off to the CLI');
  assert.equal(mainChats.peek(a).manager.isRunning(), true, 'handed off, no event yet: still busy');

  const note = mainChats.deliver(a, '[Fleet update]\nnews');
  await sleep(450);
  assert.equal(claudes[0].prompts.length, 1, 'the note did not start a turn');

  claudes[0].emit({ type: 'text_delta', delta: 'owner answer' });
  claudes[0].emit({ type: 'turn_end', text: 'owner answer' });
  claudes[0].emit({ type: 'agent_end' });
  await note;
  assert.equal(claudes[0].prompts.length, 2, 'the note ran after the owner turn');
  assert.ok(claudes[0].prompts[1].includes('[Fleet update]'));
  assert.equal(mainChats.peek(a).manager.isRunning(), true, 'the note turn is busy until it ends');
  claudes[0].emit({ type: 'agent_end' });
  assert.equal(mainChats.peek(a).manager.isRunning(), false);
});

test('a prompt stopped while still being prepared leaves the chat idle (nothing else is coming to end it)', async () => {
  const { root, mainChats, connect } = setup();
  const a = chatStore.createChat(root, { messages: [{ id: 'm0', role: 'user', content: 'earlier' }] }).id;
  const release = holdPreparation(mainChats, a);
  const tab = connect();
  send(tab, { type: 'open_chat', id: a });
  await until(() => shownChat(tab) === a, 'the chat to open');
  send(tab, { type: 'prompt', text: 'never mind', chatId: a });
  await until(() => userTexts(root, a).includes('never mind'), 'the prompt to be saved');
  send(tab, { type: 'abort' });
  release();
  await until(() => !mainChats.peek(a).manager.isRunning(), 'the chat to be idle again');
});

// --- ONE HARNESS RULE (chat UX plan E, 2026-10-29; findings H1/H2) ---
// Picking the other harness IN a chat: an empty chat converts in place, a used one
// is continued in a NEW chat on that harness seeded with an excerpt. It never jumps
// to an older chat and never writes `chat_backend` (that is "Default for new chats",
// set from Settings and the HTTP path only).

const defaultBackendOf = (root) => JSON.parse(fs.readFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), 'utf8')).chat_backend;

/** An agent pack. Agents carry no harness: the chat's harness (or the one set_agent names) is used. */
function writeRole(root, name) {
  writePack(path.join(root, 'AGENTS'), name, { persona: `You are ${name}.` });
}

test('set_backend on an EMPTY chat converts it IN PLACE: same id, new harness, runtime rebuilt, every tab told, default untouched', async () => {
  const { root, mainChats, connect } = setup();
  const a = chatStore.createChat(root, { backend: 'pi', model: 'fake/pi-model' }).id;
  const t1 = connect(`/ws/chat?chat=${a}`);
  const t2 = connect(`/ws/chat?chat=${a}`);
  assert.equal(mainChats.runtime(a).manager.getActiveBackendName(), 'pi');
  const t2Before = t2.sent.length;
  send(t1, { type: 'set_backend', backend: 'claude-code', requestId: 'r1' });
  await until(() => lastOf(t1, 'chat_history')?.requestId === 'r1', 'the echo');
  const landed = lastOf(t1, 'chat_history');
  assert.equal(landed.chatId, a, 'the same chat');
  assert.equal(landed.chatBackend, 'claude-code');
  assert.equal(landed.continuedFrom, undefined, 'nothing was continued');
  const rec = chatStore.loadChat(root, a);
  assert.equal(rec.backend, 'claude-code');
  assert.equal(rec.model, null, 'a pi model does not travel to Claude');
  assert.equal(rec.claudeSessionId, null);
  assert.equal(mainChats.runtime(a).manager.getActiveBackendName(), 'claude-code', 'the runtime was rebuilt on the new harness');
  assert.ok(t2.sent.slice(t2Before).some((m) => m.type === 'chat_history' && m.chatId === a && m.chatBackend === 'claude-code'),
    'the other tab on the chat is re-sent it');
  assert.equal(chatStore.listChats(root).length, 1, 'no chat was made');
  assert.equal(defaultBackendOf(root), 'pi', 'chat_backend is not written');
});

test('set_backend on a USED chat continues it in a NEW chat on that harness, seeded with an excerpt; never an older chat; default untouched', async () => {
  const { root, connect } = setup();
  const olderClaude = chatStore.createChat(root, { backend: 'claude-code', messages: [{ id: 'c1', role: 'user', content: 'old claude talk' }] }).id;
  await sleep(5);
  const a = chatStore.createChat(root, {
    backend: 'pi',
    title: 'Trip plan',
    messages: [
      { id: 'm1', role: 'user', content: 'plan a trip to Lisbon' },
      { id: 'm2', role: 'assistant', content: 'Day one: Alfama.' },
    ],
  }).id;
  const t1 = connect(`/ws/chat?chat=${a}`);
  const t2 = connect(`/ws/chat?chat=${a}`);
  send(t1, { type: 'set_backend', backend: 'claude-code', requestId: 'r1' });
  await until(() => lastOf(t1, 'chat_history')?.requestId === 'r1', 'the echo');
  const landed = lastOf(t1, 'chat_history');
  assert.notEqual(landed.chatId, a, 'a new chat');
  assert.notEqual(landed.chatId, olderClaude, 'never the most recent Claude chat');
  assert.equal(landed.chatBackend, 'claude-code');
  assert.deepEqual(landed.continuedFrom, { chatId: a, title: 'Trip plan' });
  assert.equal(landed.messages.length, 1, 'one carried message');
  assert.equal(landed.messages[0].role, 'assistant');
  assert.match(landed.messages[0].content, /User: plan a trip to Lisbon/);
  assert.match(landed.messages[0].content, /Assistant: Day one: Alfama\./);
  const old = chatStore.loadChat(root, a);
  assert.equal(old.backend, 'pi', 'the old chat keeps its harness');
  assert.equal(old.messages.length, 2, 'and its messages');
  assert.equal(shownChat(t2), a, 'another tab on the old chat stays');
  assert.equal(defaultBackendOf(root), 'pi', 'chat_backend is not written');
});

test('set_backend to the harness the chat is already on moves nothing and makes nothing', async () => {
  const { root, connect } = setup();
  const a = chatStore.createChat(root, { backend: 'pi', messages: [{ id: 'm1', role: 'user', content: 'x' }] }).id;
  const t = connect(`/ws/chat?chat=${a}`);
  send(t, { type: 'set_backend', backend: 'pi', requestId: 'r1' });
  await until(() => lastOf(t, 'chat_history')?.requestId === 'r1', 'the echo');
  assert.equal(shownChat(t), a);
  assert.equal(chatStore.listChats(root).length, 1);
});

test('set_agent naming ANOTHER harness, in a used chat: a NEW chat on that harness bound to the agent; the old chat is untouched', async () => {
  const { root, connect } = setup();
  writeRole(root, 'reviewer');
  const a = chatStore.createChat(root, { backend: 'pi', messages: [{ id: 'm1', role: 'user', content: 'mine' }] }).id;
  const t = connect(`/ws/chat?chat=${a}`);
  send(t, { type: 'set_agent', agent: 'reviewer', harness: 'claude-code' });
  await until(() => lastOf(t, 'agent_changed'), 'the agent to be set');
  const fresh = shownChat(t);
  assert.notEqual(fresh, a);
  const rec = chatStore.loadChat(root, fresh);
  assert.equal(rec.backend, 'claude-code');
  assert.equal(rec.agent, 'reviewer');
  const old = chatStore.loadChat(root, a);
  assert.equal(old.agent, null, 'the old chat has no role');
  assert.deepEqual(old.messages.map((m) => m.content), ['mine'], 'and no new messages');
  assert.equal(defaultBackendOf(root), 'pi', 'chat_backend is not written');
});

test('Talk to a Claude expert from Pi (new_session then set_agent): ONE fresh Claude chat bound to the expert, no orphan empty chat, no older Claude chat', async () => {
  const { root, connect } = setup();
  writeRole(root, 'reviewer');
  const olderClaude = chatStore.createChat(root, { backend: 'claude-code', messages: [{ id: 'c1', role: 'user', content: 'old' }] }).id;
  await sleep(5);
  const a = chatStore.createChat(root, { backend: 'pi', messages: [{ id: 'm1', role: 'user', content: 'mine' }] }).id;
  const t = connect(`/ws/chat?chat=${a}`);
  send(t, { type: 'new_session', backend: 'pi', requestId: 'r1' });
  send(t, { type: 'set_agent', agent: 'reviewer', harness: 'claude-code' });
  await until(() => lastOf(t, 'agent_changed'), 'the agent to be set');
  const landed = shownChat(t);
  assert.ok(![a, olderClaude].includes(landed), 'a fresh chat');
  const rec = chatStore.loadChat(root, landed);
  assert.equal(rec.backend, 'claude-code');
  assert.equal(rec.agent, 'reviewer');
  assert.equal(chatStore.listChats(root).length, 3, 'the two old chats and the expert chat -- no empty Pi chat left behind');
  assert.equal(chatStore.loadChat(root, olderClaude).agent, null, 'the older Claude chat is not stamped');
  assert.equal(defaultBackendOf(root), 'pi', 'chat_backend is not written');
});


// --- QUEUED MESSAGES (chat UX plan L, 2026-10-29; finding P-1) ---
// A prompt sent while the chat's turn runs is HELD by the server in a per-chat FIFO
// (MainChatPool), unpersisted, and announced as `prompt_queued` to every socket on the
// chat. It runs as its OWN turn when the running one ends -- never as a pi SDK
// follow-up, never as a rejected second Claude prompt -- announced by `prompt_dequeued`
// and then the usual `user_message_received`. Stop hands held prompts back
// (`turn_stopped.restored`); `cancel_queued` takes one back.

const transcript = (root, id) => chatStore.loadChat(root, id).messages.map((m) => `${m.role}:${m.content.split('\n')[0]}`);
const sentOf = (ws, type) => ws.sent.filter((m) => m.type === type);

/** A chat with one earlier message and two tabs on it; `backend` picks the lane. */
async function twoTabsOn(backend) {
  const env = setup();
  const a = chatStore.createChat(env.root, { backend, messages: [{ id: 'm0', role: 'user', content: 'earlier' }] }).id;
  const tab = env.connect(`/ws/chat?chat=${a}`);
  const other = env.connect(`/ws/chat?chat=${a}`);
  return { ...env, a, tab, other };
}

test('QUEUE Claude lane: a second prompt while a turn runs is HELD (not rejected), announced to every tab, and runs as its own turn after', async () => {
  const { root, claudes, a, tab, other, mainChats } = await twoTabsOn('claude-code');
  send(tab, { type: 'prompt', text: 'first', chatId: a, messageId: 'msg-q-1' });
  await until(() => claudes[0]?.prompts.length === 1, 'the first hand-off');
  send(tab, { type: 'prompt', text: 'second', chatId: a, messageId: 'msg-q-2' });
  await until(() => sentOf(tab, 'prompt_queued').length === 1 || sentOf(tab, 'error').length > 0, 'the second prompt to be held');

  for (const ws of [tab, other]) {
    const q = sentOf(ws, 'prompt_queued')[0];
    assert.deepEqual({ chatId: q?.chatId, messageId: q?.messageId, text: q?.text, position: q?.position },
      { chatId: a, messageId: 'msg-q-2', text: 'second', position: 1 });
  }
  assert.equal(sentOf(tab, 'error').length, 0, 'no "turn already in progress" error');
  assert.deepEqual(transcript(root, a), ['user:earlier', 'user:first'], 'a held prompt is not persisted');
  assert.equal(claudes[0].prompts.length, 1, 'nothing handed to the CLI');

  claudes[0].emit({ type: 'text_delta', delta: 'answer one' });
  claudes[0].emit({ type: 'turn_end', text: 'answer one' });
  claudes[0].emit({ type: 'agent_end' });
  await until(() => claudes[0].prompts.length === 2, 'the held prompt to run');
  assert.ok(claudes[0].prompts[1].includes('second'));
  assert.deepEqual(transcript(root, a), ['user:earlier', 'user:first', 'assistant:answer one', 'user:second']);
  const order = tab.sent.map((m) => m.type);
  const dq = tab.sent.findIndex((m) => m.type === 'prompt_dequeued' && m.messageId === 'msg-q-2');
  const echoed = tab.sent.findIndex((m) => m.type === 'user_message_received' && m.message.id === 'msg-q-2');
  assert.ok(dq >= 0 && echoed > dq, `dequeued, then echoed at START: ${order.join(',')}`);
  assert.equal(tab.sent[dq].chatId, a);
  assert.equal(mainChats.peek(a).manager.turnRequestMessageId(), 'msg-q-2');
  claudes[0].emit({ type: 'agent_end' });
  assert.equal(mainChats.peek(a).manager.isRunning(), false);
});

test('QUEUE Pi lane: a second prompt is held, NOT handed to the SDK as a follow-up, and runs as its own turn', async () => {
  const { root, sessions, a, tab } = await twoTabsOn('pi');
  send(tab, { type: 'prompt', text: 'first', chatId: a, messageId: 'msg-p-1' });
  await until(() => sessions[0]?.isStreaming, 'the first turn');
  send(tab, { type: 'prompt', text: 'second', chatId: a, messageId: 'msg-p-2' });
  await until(() => sentOf(tab, 'prompt_queued').length === 1 || sessions[0].prompts.length === 2, 'the second prompt to be held');
  assert.equal(sessions[0].prompts.length, 1, 'no follow-up into the running turn');
  assert.deepEqual(transcript(root, a), ['user:earlier', 'user:first']);

  sessions[0].finish('answer one');
  await until(() => sessions[0].prompts.length === 2, 'the held prompt to run');
  assert.equal(sessions[0].prompts[1].options?.streamingBehavior, undefined, 'its own turn, not a follow-up');
  assert.ok(sessions[0].prompts[1].text.endsWith('second'));
  assert.deepEqual(transcript(root, a), ['user:earlier', 'user:first', 'assistant:answer one', 'user:second']);
  sessions[0].finish('answer two');
});

test('QUEUE: held prompts run first-in first-out, one turn at a time, with positions 1 and 2', async () => {
  const { root, sessions, a, tab } = await twoTabsOn('pi');
  send(tab, { type: 'prompt', text: 'one', chatId: a, messageId: 'msg-f-1' });
  await until(() => sessions[0]?.isStreaming, 'turn one');
  send(tab, { type: 'prompt', text: 'two', chatId: a, messageId: 'msg-f-2' });
  send(tab, { type: 'prompt', text: 'three', chatId: a, messageId: 'msg-f-3' });
  await until(() => sentOf(tab, 'prompt_queued').length === 2, 'both held');
  assert.deepEqual(sentOf(tab, 'prompt_queued').map((m) => [m.messageId, m.position]), [['msg-f-2', 1], ['msg-f-3', 2]]);

  sessions[0].finish('a1');
  await until(() => sessions[0].prompts.length === 2, 'two to start');
  await sleep(30);
  assert.equal(sessions[0].prompts.length, 2, 'three waits for two');
  sessions[0].finish('a2');
  await until(() => sessions[0].prompts.length === 3, 'three to start');
  sessions[0].finish('a3');
  await until(() => transcript(root, a).length === 7, 'all saved');
  assert.deepEqual(transcript(root, a), ['user:earlier', 'user:one', 'assistant:a1', 'user:two', 'assistant:a2', 'user:three', 'assistant:a3']);
  assert.deepEqual(sentOf(tab, 'prompt_dequeued').map((m) => m.messageId), ['msg-f-2', 'msg-f-3']);
});

test('QUEUE: cancel_queued takes ONE held prompt back -- every tab is told, with its words; it never runs', async () => {
  const { root, sessions, a, tab, other } = await twoTabsOn('pi');
  send(tab, { type: 'prompt', text: 'one', chatId: a, messageId: 'msg-c-1' });
  await until(() => sessions[0]?.isStreaming, 'turn one');
  send(tab, { type: 'prompt', text: 'two', chatId: a, messageId: 'msg-c-2' });
  send(tab, { type: 'prompt', text: 'three', chatId: a, messageId: 'msg-c-3' });
  await until(() => sentOf(tab, 'prompt_queued').length === 2, 'both held');

  send(other, { type: 'cancel_queued', chatId: a, messageId: 'msg-c-3' });
  await until(() => sentOf(tab, 'prompt_dequeued').length === 1, 'the cancel to be answered');
  for (const ws of [tab, other]) {
    const d = sentOf(ws, 'prompt_dequeued')[0];
    assert.deepEqual({ chatId: d.chatId, messageId: d.messageId, cancelled: d.cancelled, text: d.text },
      { chatId: a, messageId: 'msg-c-3', cancelled: true, text: 'three' });
  }
  sessions[0].finish('a1');
  await until(() => sessions[0].prompts.length === 2, 'the next held prompt');
  assert.ok(sessions[0].prompts[1].text.endsWith('two'), 'the one still held runs');
  sessions[0].finish('a2');
  await until(() => transcript(root, a).length === 5, 'saved');
  await sleep(30);
  assert.equal(sessions[0].prompts.length, 2, 'the cancelled one never runs');
  assert.ok(!transcript(root, a).includes('user:three'));
});

test('QUEUE: cancel_queued for a prompt that is not held answers the asking tab only, cancelled:false', async () => {
  const { a, tab, other } = await twoTabsOn('pi');
  send(tab, { type: 'cancel_queued', chatId: a, messageId: 'msg-nope-1' });
  await until(() => sentOf(tab, 'prompt_dequeued').length === 1, 'the answer');
  const d = sentOf(tab, 'prompt_dequeued')[0];
  assert.equal(d.cancelled, false);
  assert.equal(d.messageId, 'msg-nope-1');
  assert.equal(d.chatId, a);
  assert.equal(sentOf(other, 'prompt_dequeued').length, 0);
});

test('QUEUE: Stop hands every held prompt back (turn_stopped.restored) and none of them runs', async () => {
  const { root, sessions, a, tab, mainChats } = await twoTabsOn('pi');
  send(tab, { type: 'prompt', text: 'one', chatId: a, messageId: 'msg-s-1' });
  await until(() => sessions[0]?.isStreaming, 'turn one');
  send(tab, { type: 'prompt', text: 'two', chatId: a, messageId: 'msg-s-2' });
  send(tab, { type: 'prompt', text: 'three', chatId: a, messageId: 'msg-s-3' });
  await until(() => sentOf(tab, 'prompt_queued').length === 2, 'both held');

  send(tab, { type: 'abort' });
  await until(() => sentOf(tab, 'turn_stopped').length === 1, 'the stop answer');
  assert.deepEqual(sentOf(tab, 'turn_stopped')[0].restored, [
    { messageId: 'msg-s-2', text: 'two' }, { messageId: 'msg-s-3', text: 'three' },
  ]);
  await sleep(50);
  assert.equal(sessions[0].prompts.length, 1, 'nothing held ran after the stop');
  assert.deepEqual(mainChats.heldPrompts(a), []);
  assert.deepEqual(transcript(root, a), ['user:earlier', 'user:one']);
});

test('QUEUE: a tab (re)connecting gets the held prompts on its chat_history, in order', async () => {
  const { sessions, a, tab, connect } = await twoTabsOn('pi');
  send(tab, { type: 'prompt', text: 'one', chatId: a, messageId: 'msg-r-1' });
  await until(() => sessions[0]?.isStreaming, 'turn one');
  send(tab, { type: 'prompt', text: 'two', chatId: a, messageId: 'msg-r-2' });
  await until(() => sentOf(tab, 'prompt_queued').length === 1, 'held');
  const late = connect(`/ws/chat?chat=${a}`);
  assert.deepEqual(lastOf(late, 'chat_history').queued, [{ messageId: 'msg-r-2', text: 'two', position: 1 }]);
  sessions[0].finish('a1');
  await until(() => sessions[0].prompts.length === 2, 'two runs');
  sessions[0].finish('a2');
});

test('QUEUE: a delivered note waits behind EVERY held owner prompt, even one sent after it, and is not announced as one', async () => {
  // Owner prompts go ahead of held notes (2026-11-01, Hey Chief): the person is
  // waiting on "three", the fleet update is not.
  const { root, sessions, a, tab, mainChats } = await twoTabsOn('pi');
  send(tab, { type: 'prompt', text: 'one', chatId: a, messageId: 'msg-n-1' });
  await until(() => sessions[0]?.isStreaming, 'turn one');
  send(tab, { type: 'prompt', text: 'two', chatId: a, messageId: 'msg-n-2' });
  await until(() => sentOf(tab, 'prompt_queued').length === 1, 'held');
  const note = mainChats.deliver(a, '[Fleet update]\nnews');
  send(tab, { type: 'prompt', text: 'three', chatId: a, messageId: 'msg-n-3' });
  await until(() => sentOf(tab, 'prompt_queued').length === 2, 'three held');
  assert.deepEqual(sentOf(tab, 'prompt_queued').map((m) => [m.messageId, m.position]), [['msg-n-2', 1], ['msg-n-3', 2]],
    'the note is not a queued bubble, and does not count in a position');

  sessions[0].finish('a1');
  await until(() => sessions[0].prompts.length === 2, 'two');
  sessions[0].finish('a2');
  await until(() => sessions[0].prompts.length === 3, 'three');
  sessions[0].finish('a3');
  await until(() => sessions[0].prompts.length === 4, 'the note');
  sessions[0].finish('noted');
  await note;
  await until(() => transcript(root, a).length === 9, 'all saved');
  assert.deepEqual(transcript(root, a), [
    'user:earlier', 'user:one', 'assistant:a1', 'user:two', 'assistant:a2',
    'user:three', 'assistant:a3', 'user:[Fleet update]', 'assistant:noted',
  ]);
});

test('QUEUE: a note delivered in the SAME tick a Claude turn ends (a lane-activity listener) still waits behind the held prompt', async () => {
  const { root, claudes, a, tab, mainChats } = await twoTabsOn('claude-code');
  send(tab, { type: 'prompt', text: 'first', chatId: a, messageId: 'msg-t-1' });
  await until(() => claudes[0]?.prompts.length === 1, 'the first hand-off');
  send(tab, { type: 'prompt', text: 'second', chatId: a, messageId: 'msg-t-2' });
  await until(() => sentOf(tab, 'prompt_queued').length === 1, 'held');
  // The fleet watcher reacts to a turn ending from its lane-activity listener, which
  // runs synchronously inside the event -- before the queue's own drain.
  let note = null;
  const off = mainChats.onLaneActivity((row) => {
    if (row.chatId === a && row.state !== 'running' && !note) note = mainChats.deliver(a, '[Fleet update]\nnews');
  });
  claudes[0].emit({ type: 'turn_end', text: 'answer one' });
  claudes[0].emit({ type: 'agent_end' });
  off();
  await until(() => claudes[0].prompts.length === 2, 'the next turn');
  assert.ok(claudes[0].prompts[1].includes('second'), `the held prompt runs first, not the note: ${claudes[0].prompts[1]}`);
  claudes[0].emit({ type: 'turn_end', text: 'answer two' });
  claudes[0].emit({ type: 'agent_end' });
  await until(() => claudes[0].prompts.length === 3, 'the note');
  claudes[0].emit({ type: 'turn_end', text: 'noted' });
  claudes[0].emit({ type: 'agent_end' });
  await note;
  assert.deepEqual(transcript(root, a), [
    'user:earlier', 'user:first', 'assistant:answer one', 'user:second', 'assistant:answer two', 'user:[Fleet update]', 'assistant:noted',
  ]);
});

test('QUEUE: an owner prompt held behind a NOTE runs before that note (the voice turn is not made to wait on a fleet update)', async () => {
  const { root, sessions, a, tab, mainChats } = await twoTabsOn('pi');
  send(tab, { type: 'prompt', text: 'one', chatId: a, messageId: 'msg-o-1' });
  await until(() => sessions[0]?.isStreaming, 'turn one');
  const note = mainChats.deliver(a, '[Fleet update]\nnews');
  send(tab, { type: 'prompt', text: 'two', chatId: a, messageId: 'msg-o-2' });
  await until(() => sentOf(tab, 'prompt_queued').length === 1, 'the owner prompt held');
  assert.equal(sentOf(tab, 'prompt_queued')[0].position, 1);
  sessions[0].finish('a1');
  await until(() => sessions[0].prompts.length === 2, 'the next turn');
  assert.ok(sessions[0].prompts[1].text.endsWith('two'), `the owner prompt runs before the note: ${sessions[0].prompts[1].text}`);
  sessions[0].finish('a2');
  await until(() => sessions[0].prompts.length === 3, 'the note');
  sessions[0].finish('noted');
  await note;
  assert.deepEqual(transcript(root, a), ['user:earlier', 'user:one', 'assistant:a1', 'user:two', 'assistant:a2', 'user:[Fleet update]', 'assistant:noted']);
});

// --- SHOW A CHAT ("Chief, show me the one that's waiting", 2026-11-01) ---
// The General Manager's `fleet show` asks THE TAB THAT STARTED ITS CURRENT TURN to
// open another chat. Held until that turn ends, so the reply finishes on screen (and
// is read aloud) first; refused when no owner turn from a tab is running -- a fleet
// update turn has no tab, so the manager can never move a screen on its own.

test('SHOW: requested during an owner turn, it reaches ONLY the tab that sent the turn, and only when the turn ends', async () => {
  const { sessions, a, tab, other, requestShow } = await twoTabsOn('pi');
  send(tab, { type: 'prompt', text: 'show me the waiting one', chatId: a, messageId: 'msg-s-1' });
  await until(() => sessions[0]?.isStreaming, 'the GM turn');
  requestShow(a, 'fw-church/c-9');
  assert.equal(sentOf(tab, 'show_chat').length, 0, 'held until the turn ends');
  sessions[0].finish('Showing Church.');
  await until(() => sentOf(tab, 'show_chat').length === 1, 'the show frame');
  assert.deepEqual(sentOf(tab, 'show_chat')[0], { type: 'show_chat', key: 'fw-church/c-9' });
  assert.equal(sentOf(other, 'show_chat').length, 0, 'the other tab on the chat is not moved');
});

test('SHOW: refused (409) with no owner turn running -- a note turn has no tab to move', async () => {
  const { sessions, a, tab, mainChats, requestShow } = await twoTabsOn('pi');
  assert.throws(() => requestShow(a, 'fw-church/c-9'), (err) => err.status === 409 && /owner/.test(err.message));
  // An owner turn that has ENDED leaves its tab on record; the note turn after it
  // must still be refused -- the tab answers only for the turn it started.
  send(tab, { type: 'prompt', text: 'hello', chatId: a, messageId: 'msg-s-0' });
  await until(() => sessions[0]?.isStreaming, 'the owner turn');
  sessions[0].finish('hi');
  await until(() => !sessions[0].isStreaming && !mainChats.peek(a).manager.isRunning(), 'the owner turn to end');
  const note = mainChats.deliver(a, '[Fleet update]\nnews');
  await until(() => sessions[0].prompts.length === 2 && sessions[0].isStreaming, 'the note turn');
  assert.throws(() => requestShow(a, 'fw-church/c-9'), (err) => err.status === 409);
  sessions[0].finish('noted');
  await note;
});

test('SHOW: a second request in the same turn replaces the first; the tab gets one frame', async () => {
  const { sessions, a, tab, requestShow } = await twoTabsOn('pi');
  send(tab, { type: 'prompt', text: 'go', chatId: a, messageId: 'msg-s-2' });
  await until(() => sessions[0]?.isStreaming, 'the GM turn');
  requestShow(a, 'fw-a/c-1');
  requestShow(a, 'fw-b/c-2');
  sessions[0].finish('ok');
  await until(() => sentOf(tab, 'show_chat').length === 1, 'the show frame');
  await sleep(30);
  assert.deepEqual(sentOf(tab, 'show_chat').map((m) => m.key), ['fw-b/c-2']);
});

