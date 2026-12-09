/**
 * Main chats run in parallel and a deleted chat stays deleted
 * (docs/plans/2026-10-01-main-chat-parallel-and-delete.md).
 *
 * Driven through the REAL ChatSessionManager and ChannelRouter, with only the Pi
 * session faked, because the defect lived in how those two shared one session:
 * on 2026-10-01 pressing New chat aborted a running turn (`Command aborted`) and
 * its answer was never saved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-main-pool-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    chat_backend: 'pi', chat_inactivity_timeout_minutes: 0,
  }));
  return root;
}

/**
 * A fake Pi session. `prompt` starts a run that stays open until the test calls
 * `finish(text)` (or the session is aborted), like a real multi-step turn.
 */
function fakeSession() {
  const subs = new Set();
  const s = {
    isStreaming: false,
    aborted: 0,
    prompts: [],
    model: { provider: 'fake', id: 'fake' },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    emit(e) { for (const fn of [...subs]) fn(e); },
    prompt(text) {
      s.prompts.push(text);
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
    abort() {
      s.aborted++;
      s.isStreaming = false;
      s.emit({ type: 'agent_end' });
      s._resolve?.();
    },
    getSessionStats() { return { cost: 0 }; },
  };
  return s;
}

function makePool(root, opts = {}) {
  const sessions = [];
  const pool = new MainChatPool(root, {
    managerOptions: {
      bootstrap: async () => { const session = fakeSession(); sessions.push(session); return { session }; },
      disposeSession: async () => {},
    },
    reflect: null,
    ...opts,
  });
  const seen = [];
  pool.registerChannel('websocket', (e) => seen.push(e));
  return { pool, sessions, seen };
}

async function until(pred, what) {
  for (let i = 0; i < 100; i++) { if (pred()) return; await sleep(10); }
  throw new Error(`timed out waiting for ${what}`);
}

const assistantTexts = (root, id) => (chatStore.loadChat(root, id)?.messages || [])
  .filter((m) => m.role === 'assistant').map((m) => m.content);

test('New chat does not stop a running turn, and its answer is saved in its own chat', async () => {
  const root = tempRoot();
  const { pool, sessions } = makePool(root);
  const a = pool.newChat('pi');
  const run = pool.runtime(a).router.prompt('websocket', 'long job');
  await until(() => sessions.length === 1 && sessions[0].isStreaming, 'chat A to start');

  const b = pool.newChat('pi');
  assert.notEqual(b, a, 'a running chat is not "empty" and must not be reused');
  assert.equal(sessions[0].aborted, 0, 'New chat must not abort chat A');

  sessions[0].finish('A is done');
  await run;
  assert.deepEqual(assistantTexts(root, a), ['A is done']);
  assert.deepEqual(assistantTexts(root, b), []);
});

test('a note starts no turn, and waits for a running turn to end before it lands', async () => {
  const root = tempRoot();
  const { pool, sessions } = makePool(root);
  const a = pool.newChat('pi');
  const run = pool.runtime(a).router.prompt('websocket', 'long job');
  await until(() => sessions.length === 1 && sessions[0].isStreaming, 'the turn to start');

  const { settled } = pool.note(a, '[Fleet update] all quiet');
  await sleep(20);
  assert.deepEqual(assistantTexts(root, a), [], 'held while the reply streams');

  sessions[0].finish('done');
  await run;
  await settled;
  assert.deepEqual(assistantTexts(root, a), ['done', '[Fleet update] all quiet']);

  await pool.note(a, 'second note').settled;
  assert.deepEqual(assistantTexts(root, a).at(-1), 'second note', 'an idle chat takes it at once');
  assert.equal(sessions[0].prompts.length, 1, 'no note prompted the model');
});

test('two chats run at once; every event names its chat and each answer lands in its own chat', async () => {
  const root = tempRoot();
  const { pool, sessions, seen } = makePool(root);
  const a = pool.newChat('pi');
  chatStore.appendMessage(root, a, { role: 'user', content: 'first' }); // A is no longer empty
  const b = pool.newChat('pi');
  const runA = pool.runtime(a).router.prompt('websocket', 'job A');
  const runB = pool.runtime(b).router.prompt('websocket', 'job B');
  await until(() => sessions.length === 2 && sessions.every((s) => s.isStreaming), 'both chats to start');

  const [sa, sb] = pool.runtime(a).manager.getSession() === sessions[0] ? sessions : [sessions[1], sessions[0]];
  sb.finish('B answer');
  sa.finish('A answer');
  await Promise.all([runA, runB]);

  assert.deepEqual(assistantTexts(root, a), ['A answer']);
  assert.deepEqual(assistantTexts(root, b), ['B answer']);
  const deltas = seen.filter((e) => e.type === 'text_delta');
  assert.ok(deltas.length >= 2);
  assert.ok(deltas.every((e) => e.chatId === a || e.chatId === b), 'every streamed event carries its chatId');
  assert.ok(deltas.some((e) => e.chatId === a && e.delta === 'A answer'));
  assert.ok(deltas.some((e) => e.chatId === b && e.delta === 'B answer'));
});

test('deleting a running chat aborts only that chat; a late reply never re-creates or misfiles', async () => {
  const root = tempRoot();
  const { pool, sessions } = makePool(root);
  const a = pool.newChat('pi');
  chatStore.appendMessage(root, a, { role: 'user', content: 'first' });
  const b = pool.newChat('pi');
  const runA = pool.runtime(a).router.prompt('websocket', 'job A');
  const runB = pool.runtime(b).router.prompt('websocket', 'job B');
  await until(() => sessions.length === 2 && sessions.every((s) => s.isStreaming), 'both chats to start');
  const sb = pool.runtime(b).manager.getSession();
  const sa = pool.runtime(a).manager.getSession();

  const result = await pool.deleteChats([b]);
  assert.deepEqual(result, { deleted: [b], failed: [] });
  assert.equal(sb.aborted, 1, 'chat B was aborted');
  assert.equal(sa.aborted, 0, 'chat A keeps running');
  assert.equal(chatStore.loadChat(root, b), null);
  assert.equal(pool.peek(b), null, 'B has no runtime any more');

  // A late event from B's session (it was mid-turn) must neither resurrect B nor land in A.
  sb.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'late B' } });
  sb.emit({ type: 'turn_end' });
  sa.finish('A answer');
  await Promise.all([runA, runB]);
  assert.equal(chatStore.loadChat(root, b), null, 'B stays deleted');
  assert.deepEqual(assistantTexts(root, a), ['A answer'], 'B\'s reply did not land in A');
});

test('New chat reuses an empty untitled chat of the same backend instead of piling up blanks', () => {
  const root = tempRoot();
  const { pool } = makePool(root);
  const first = pool.newChat('pi');
  const second = pool.newChat('pi');
  assert.equal(second, first, 'the empty chat is reused');
  assert.equal(chatStore.listChats(root).length, 1);

  // Not when another tab is showing it: that would put two tabs on one chat.
  const third = pool.newChat('pi', { avoid: new Set([first]) });
  assert.notEqual(third, first);
  assert.equal(chatStore.listChats(root).length, 2);
});

test('deleting several chats leaves exactly those gone and creates nothing', async () => {
  const root = tempRoot();
  const { pool } = makePool(root);
  const ids = ['x', 'y', 'z'].map((t) => chatStore.createChat(root, { title: t, messages: [{ role: 'user', content: t }] }).id);
  const keep = chatStore.createChat(root, { title: 'keep', messages: [{ role: 'user', content: 'k' }] }).id;
  const result = await pool.deleteChats(ids);
  assert.deepEqual(result.deleted.sort(), [...ids].sort());
  assert.deepEqual(chatStore.listChats(root).map((c) => c.id), [keep]);
});

test('a chat to show after a delete is the most recent remaining one; one is created only when none remain', async () => {
  const root = tempRoot();
  const { pool } = makePool(root);
  const older = chatStore.createChat(root, { title: 'older', messages: [{ role: 'user', content: 'o' }] }).id;
  await sleep(5);
  const newer = chatStore.createChat(root, { title: 'newer', messages: [{ role: 'user', content: 'n' }] }).id;
  assert.equal(pool.fallbackChatId(), newer);

  await pool.deleteChats([older, newer]);
  const created = pool.fallbackChatId();
  assert.deepEqual(chatStore.listChats(root).map((c) => c.id), [created], 'exactly one fresh chat');
});

test('a delete that fails is reported and the chat stays', async () => {
  const root = tempRoot();
  const { pool } = makePool(root, { deleteChatFile: () => { throw new Error('EBUSY: file locked'); } });
  const id = chatStore.createChat(root, { messages: [{ role: 'user', content: 'x' }] }).id;
  const result = await pool.deleteChats([id]);
  assert.deepEqual(result.deleted, []);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].id, id);
  assert.match(result.failed[0].error, /EBUSY/);
  assert.ok(chatStore.loadChat(root, id), 'the chat is still there');
});

test('a channel (Telegram) drives its own chat; New chat on the web does not touch it', async () => {
  const root = tempRoot();
  const { pool, sessions } = makePool(root);
  const t = pool.channelChatId('telegram');
  const run = pool.prompt('telegram', 'from my phone');
  await until(() => sessions.length === 1 && sessions[0].isStreaming, 'telegram turn to start');
  pool.newChat('pi', { avoid: new Set([t]) });
  assert.equal(sessions[0].aborted, 0);
  sessions[0].finish('phone answer');
  await run;
  assert.deepEqual(assistantTexts(root, t), ['phone answer']);
});

test('a channel\'s model is ITS chat\'s own model, else the default for chats without one', async () => {
  const root = tempRoot();
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    chat_backend: 'pi', chat_inactivity_timeout_minutes: 0, chat_model_override: 'global/default',
  }));
  const own = chatStore.createChat(root, { backend: 'pi', model: 'own/vision' }).id;
  const { pool } = makePool(root);
  assert.equal(pool.channelChatId('telegram'), own);
  assert.equal(pool.channelModel('telegram'), 'own/vision', 'the bound chat\'s own model, not the global setting');
  await pool.resetChannelChat('telegram');
  assert.equal(pool.channelModel('telegram'), 'global/default', 'a chat with no model follows the default');
});

test('/new on a channel binds it to a fresh chat and leaves the old one intact', async () => {
  const root = tempRoot();
  const { pool } = makePool(root);
  const t1 = pool.channelChatId('telegram');
  chatStore.appendMessage(root, t1, { role: 'user', content: 'old thread' });
  const t2 = await pool.resetChannelChat('telegram');
  assert.notEqual(t2, t1);
  assert.equal(pool.channelChatId('telegram'), t2);
  assert.ok(chatStore.loadChat(root, t1), 'the old channel chat is kept');
});

test('an idle chat is released after the timeout; a running one never is', async () => {
  const root = tempRoot();
  let now = 1_000_000;
  const { pool, sessions } = makePool(root, { idleMs: 60_000, now: () => now });
  const idle = pool.newChat('pi');
  pool.runtime(idle);
  chatStore.appendMessage(root, idle, { role: 'user', content: 'x' });
  const busy = pool.newChat('pi');
  const run = pool.runtime(busy).router.prompt('websocket', 'long');
  await until(() => sessions.length === 1 && sessions[0].isStreaming, 'busy chat to start');

  now += 61_000;
  await pool.sweepIdle();
  assert.equal(pool.peek(idle), null, 'the idle chat was released');
  assert.ok(pool.peek(busy), 'the running chat was kept');
  assert.equal(sessions[0].aborted, 0);
  sessions[0].finish('done');
  await run;
});

test('a viewed chat is not released for idleness', async () => {
  const root = tempRoot();
  let now = 1_000_000;
  const { pool } = makePool(root, { idleMs: 60_000, now: () => now });
  const id = pool.newChat('pi');
  pool.runtime(id);
  pool.setViewers(id, 1);
  now += 61_000;
  await pool.sweepIdle();
  assert.ok(pool.peek(id));
});

// Chief (the General Manager, role general-manager) lives in General's storage but is
// never "a General chat" to a picker (docs/plans/2026-11-09-chief-general-routing.md):
// a new tab, a stranded tab, Telegram and the desk hotkey must not land on Chief.
test('General pickers skip Chief chats, even when a Chief chat is the newest', async () => {
  const root = tempRoot();
  const { pool } = makePool(root);
  const general = chatStore.createChat(root, { backend: 'pi', title: 'g', messages: [{ role: 'user', content: 'g' }] }).id;
  await sleep(5);
  chatStore.createChat(root, { backend: 'pi', agent: 'general-manager', title: 'chief', messages: [{ role: 'system', content: 'role' }] });
  assert.equal(pool.defaultChatId('pi'), general, 'defaultChatId');
  assert.equal(pool.fallbackChatId(), general, 'fallbackChatId');
  assert.equal(pool.channelChatId('telegram'), general, 'channelChatId');
});

test('when only Chief chats exist, a General picker makes a fresh General chat', () => {
  const root = tempRoot();
  const { pool } = makePool(root);
  const chief = chatStore.createChat(root, { backend: 'pi', agent: 'general-manager', messages: [{ role: 'system', content: 'role' }] }).id;
  const picked = pool.channelChatId('desk');
  assert.notEqual(picked, chief);
  assert.equal(chatStore.loadChat(root, picked).agent ?? null, null, 'the new chat has no role');
});

test('two quick async New chats behave like two sequential ones: one blank chat, reused', async () => {
  const root = tempRoot();
  const { pool } = makePool(root);
  const [a, b] = await Promise.all([pool.newChatAsync('pi'), pool.newChatAsync('pi')]);
  assert.equal(b, a, 'the second call reuses the first one\'s blank chat');
  assert.equal(chatStore.listChats(root).length, 1);
  const c = await pool.newChatAsync('pi', { avoid: new Set([a]) });
  assert.notEqual(c, a);
  assert.equal(chatStore.listChats(root).length, 2);
});
