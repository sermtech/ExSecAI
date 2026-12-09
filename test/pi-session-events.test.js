/**
 * The manager owns the Pi session's event stream
 * (docs/plans/2026-10-16-pi-session-events.md).
 *
 * Incident 2026-10-16: after a rewind, the General chat built a new Pi session that
 * answered every request upstream, while nothing reached the chat or was saved --
 * ChannelRouter had subscribed ONCE to the old session and nothing told it to move.
 * Driven through the REAL MainChatPool, ChatSessionManager, ChannelRouter and
 * PiBackend; only the Pi session is fake.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';
import { createPiBackend } from '../scripts/dashboard/server/lib/backends/pi-backend.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-pi-events-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    chat_backend: 'pi', chat_inactivity_timeout_minutes: 0,
  }));
  return root;
}

/** A fake Pi session whose run stays open until `finish(text)` or `abort()`. */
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
    say(text) {
      s.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });
      s.emit({ type: 'turn_end' });
    },
    finish(text) {
      s.say(text);
      s.isStreaming = false;
      s.emit({ type: 'agent_end' });
      s._resolve?.();
    },
    abort() {
      s.isStreaming = false;
      s._resolve?.();
    },
    getSessionStats() { return { cost: 0 }; },
  };
  return s;
}

const fakeBootstrap = (sessions) => async () => {
  const session = fakeSession();
  sessions.push(session);
  return { session };
};

function makePool(root) {
  const sessions = [];
  const pool = new MainChatPool(root, {
    managerOptions: { bootstrap: fakeBootstrap(sessions), disposeSession: async () => {} },
    reflect: null,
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
const deltas = (seen) => seen.filter((e) => e.type === 'text_delta').map((e) => e.delta);

/** A chat with one answered prompt, ready to be rewound at `u2`. */
async function answeredChat() {
  const root = tempRoot();
  const { pool, sessions, seen } = makePool(root);
  const chatId = pool.newChat('pi');
  chatStore.appendMessage(root, chatId, { id: 'u1', role: 'user', content: 'first question' });
  const rt = pool.runtime(chatId);
  const run = rt.router.prompt('websocket', 'first question');
  await until(() => sessions[0]?.isStreaming, 'the first run to start');
  sessions[0].finish('first answer');
  await run;
  rt.manager.appendHistoryForBackend('pi', { id: 'u2', role: 'user', content: 'second question', timestamp: Date.now() });
  return { root, pool, sessions, seen, chatId, rt };
}

test('after a rewind, the NEW session is heard: its answer streams and is saved', async () => {
  const { root, sessions, seen, chatId, rt } = await answeredChat();
  await rt.manager.rewindAtMessage('u2');

  const run = rt.router.prompt('websocket', 'second question, again');
  await until(() => sessions[1]?.isStreaming, 'a second session to start');
  sessions[1].finish('answer after rewind');
  await run;

  assert.ok(deltas(seen).includes('answer after rewind'), 'the reply reached the channel');
  assert.ok(seen.filter((e) => e.type === 'agent_end').every((e) => e.chatId === chatId));
  assert.deepEqual(assistantTexts(root, chatId), ['first answer', 'answer after rewind']);
});

test('a torn-down session can no longer write into the chat', async () => {
  const { root, sessions, seen, chatId, rt } = await answeredChat();
  await rt.manager.rewindAtMessage('u2');
  seen.length = 0;

  sessions[0].say('ghost from the old session');

  assert.deepEqual(deltas(seen), [], 'nothing from the old session reached a channel');
  assert.deepEqual(assistantTexts(root, chatId), ['first answer'], 'nothing was persisted');
});

test('a session torn down mid-interjection does not mute the next answer', async () => {
  const { sessions, seen, rt } = await answeredChat();
  rt.router.markNextTurnInterjection();
  await rt.manager.rewindAtMessage('u2');
  seen.length = 0;

  const run = rt.router.prompt('websocket', 'a question the person asked');
  await until(() => sessions[1]?.isStreaming, 'a second session to start');
  sessions[1].finish('a real answer');
  await run;

  assert.ok(deltas(seen).includes('a real answer'), 'the answer streamed instead of being withheld');
});

test('a run whose session is torn down is not re-prompted as an empty completion', async () => {
  const root = tempRoot();
  const { pool, sessions, seen } = makePool(root);
  const rt = pool.runtime(pool.newChat('pi'));
  const run = rt.router.prompt('websocket', 'long job');
  await until(() => sessions[0]?.isStreaming, 'the run to start');

  await rt.manager._teardownPiSession();
  await run;

  assert.equal(seen.filter((e) => e.type === 'api_error' && e.stopReason === 'empty').length, 0,
    'no "empty response - retrying" for a run that was stopped on purpose');
  assert.equal(sessions.length, 1, 'no retry was sent to any session');
});

test('a teardown mid-run ends that run on screen and completes its callback', async () => {
  const root = tempRoot();
  const { pool, sessions, seen } = makePool(root);
  const chatId = pool.newChat('pi');
  const rt = pool.runtime(chatId);
  const completed = [];
  rt.router.onResponseComplete((text) => completed.push(text));
  const run = rt.router.prompt('websocket', 'long job');
  await until(() => sessions[0]?.isStreaming, 'the run to start');
  sessions[0].emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'half an ans' } });

  await rt.manager._teardownPiSession();
  await run;

  // The aborted session's own agent_end can never arrive (the manager stopped
  // listening first); without this the UI showed "answering" until the next turn.
  const ends = seen.filter((e) => e.type === 'agent_end');
  assert.equal(ends.length, 1, 'exactly one agent_end');
  assert.equal(ends[0].chatId, chatId);
  assert.equal(completed.length, 1, 'the factory pipeline callback ran, so its stage completes');

  // And no phantom end once the run is already over.
  seen.length = 0;
  const run2 = rt.router.prompt('websocket', 'next');
  await until(() => sessions[1]?.isStreaming, 'a second run to start');
  sessions[1].finish('done');
  await run2;
  await rt.manager._teardownPiSession();
  assert.equal(seen.filter((e) => e.type === 'agent_end').length, 1, 'only the real agent_end');
});

test('PiBackend hears a replacement session', async () => {
  const sessions = [];
  const chatManager = new ChatSessionManager(tempRoot(), {
    bootstrap: fakeBootstrap(sessions), disposeSession: async () => {},
  });
  const backend = createPiBackend({ chatManager });
  const events = [];
  backend.subscribe((e) => events.push(e));

  await backend.getOrCreateSession();
  sessions[0].say('a whole turn');
  // A turn cut off mid-sentence: its text_delta arrives, its turn_end never does.
  sessions[0].emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'half a sente' } });
  await chatManager._teardownPiSession();
  await backend.getOrCreateSession();
  sessions[1].say('from the new session');

  const turnEnds = events.filter((e) => e.type === 'turn_end').map((e) => e.text);
  assert.deepEqual(turnEnds, ['a whole turn', 'from the new session'],
    'the new session is heard, and the cut-off text does not prefix its first turn');
});
