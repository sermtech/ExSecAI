/**
 * Live speech wired into the sockets (plan docs/plans/2026-10-08-voice-smoothness-
 * and-stalls.md, Task V3): the server cuts the reply it is streaming into sentences
 * and speaks them on every socket that opted in with tts_auto -- with NO tts_stream
 * from the client.
 *
 * Driven through the REAL chat handler, pool, managers, routers, realtime-av and
 * tts handlers; only the Pi session and the TTS engine are fakes. The workspace
 * agent socket is driven through its real handler with a fake manager.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { handleAgentConnection } from '../scripts/dashboard/server/routes/realtime/workspace-agent.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import { createCapture, readCaptureEvents } from '../scripts/dashboard/server/lib/capture-store.js';

const OPEN = 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-reply-speaker-'));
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
    model: { provider: 'fake', id: 'fake' },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    emit(e) { for (const fn of [...subs]) fn(e); },
    prompt() {
      s.isStreaming = true;
      s.emit({ type: 'agent_start' });
      return new Promise((resolve) => { s._resolve = resolve; });
    },
    say(text) { s.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } }); },
    turnEnd() { s.emit({ type: 'turn_end' }); },
    finish() {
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

/** A fake ws recording JSON and binary frames in one ordered list. */
function createFakeWs() {
  const handlers = {};
  return {
    readyState: OPEN,
    OPEN,
    bufferedAmount: 0,
    sent: [],
    binary: 0,
    on(event, handler) { handlers[event] = handler; },
    emit(event, ...args) { return handlers[event]?.(...args); },
    send(data, opts) {
      if (opts && opts.binary) { this.binary += 1; return; }
      this.sent.push(JSON.parse(data));
    },
  };
}

/** Synthesizes one chunk per piece, after a short delay, carrying the piece's text. */
function fakeTts() {
  const texts = [];
  return {
    isReady: true,
    texts,
    async start() {},
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine: 'kokoro', voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async *synthesizeStream(text) {
      texts.push(text);
      await sleep(15);
      yield { audio: Buffer.alloc(480), sampleRate: 24000, text, isFinal: false };
    },
  };
}

function setup({ capturesDir } = {}) {
  const root = tempRoot();
  const sessions = [];
  const mainChats = new MainChatPool(root, {
    managerOptions: {
      bootstrap: async () => { const session = fakeSession(); sessions.push(session); return { session }; },
      disposeSession: async () => {},
    },
    reflect: null,
  });
  const tts = fakeTts();
  const { wss } = setupChatWebSocket(root, mainChats, { ttsService: tts, capturesDir });
  const connect = (url = '/ws/chat') => { const ws = createFakeWs(); wss.emit('connection', ws, { url }); return ws; };
  return { root, sessions, connect, tts };
}

const send = (ws, m) => ws.emit('message', Buffer.from(JSON.stringify(m)), false);
async function until(pred, what) {
  for (let i = 0; i < 300; i++) { if (pred()) return; await sleep(10); }
  throw new Error(`timed out waiting for ${what}`);
}
const audioTexts = (ws) => ws.sent.filter((m) => m.type === 'tts_audio_header').map((m) => m.text);
const has = (ws, type) => ws.sent.some((m) => m.type === type);

/** The chat the server says this socket shows; every prompt names it (2026-10-15). */
const shownChatOf = (ws) => [...ws.sent].map((s) => (typeof s === 'string' ? JSON.parse(s) : s))
  .reverse().find((m) => m.type === 'chat_history')?.chatId;

/** Start a run on the chat `ws` shows and wait until the fake session is streaming. */
async function startRun(ws, sessions, n = 1) {
  send(ws, { type: 'prompt', text: 'go', chatId: shownChatOf(ws) });
  await until(() => sessions.length === 1 && sessions[0].isStreaming && sessions[0]._runs !== n, 'the run to start');
  sessions[0]._runs = n;
}

test('an opted-in socket hears each sentence with no client tts_stream; a second socket on the same chat hears nothing', async () => {
  const { sessions, connect } = setup();
  const a = connect();
  const b = connect();
  send(a, { type: 'tts_auto', live: true, backend: 'kokoro' });
  await startRun(a, sessions);

  sessions[0].say('Sure. Here is');
  await until(() => audioTexts(a).includes('Sure.'), 'audio for "Sure." before the rest arrives');
  assert.ok(has(a, 'tts_started'));
  sessions[0].say(' the plan.\n');
  await until(() => audioTexts(a).includes('Here is the plan.'), 'audio for the second sentence');
  sessions[0].finish();
  await until(() => has(a, 'tts_done'), 'tts_done after agent_end');

  assert.deepEqual(audioTexts(a), ['Sure.', 'Here is the plan.']);
  assert.ok(a.binary >= 2, 'each header is followed by its PCM frame');
  assert.ok(b.sent.some((m) => m.type === 'text_delta'), 'B saw the reply text');
  assert.deepEqual(audioTexts(b), [], 'B, not opted in, gets no audio');
  assert.ok(!has(b, 'tts_started') && !has(b, 'speech_piece'));
});

test('a note between tool calls is spoken at its turn_end; tts_idle while the tool runs; tts_done after agent_end', async () => {
  const { sessions, connect } = setup();
  const a = connect();
  send(a, { type: 'tts_auto', live: true, backend: 'kokoro' });
  await startRun(a, sessions);
  sessions[0].say('Checking your calendar');
  sessions[0].turnEnd();
  await until(() => audioTexts(a).includes('Checking your calendar'), 'the note spoken at turn_end');
  // received: 1 -- the idle that answers the note's push (one with received: 0
  // is sent at open, before any push, and proves nothing here).
  await until(() => a.sent.some((m) => m.type === 'tts_idle' && m.received === 1), 'tts_idle while the tool runs');
  assert.ok(!has(a, 'tts_done'), 'not done mid-run');
  sessions[0].say('You are free at three.');
  sessions[0].finish();
  await until(() => has(a, 'tts_done'), 'tts_done');
  assert.deepEqual(audioTexts(a), ['Checking your calendar', 'You are free at three.']);
});

test('tts_stop silences the rest of the run; the next run speaks from its first sentence', async () => {
  const { sessions, connect } = setup();
  const a = connect();
  send(a, { type: 'tts_auto', live: true, backend: 'kokoro' });
  await startRun(a, sessions, 1);
  sessions[0].say('One. ');
  await until(() => audioTexts(a).includes('One.'), 'the first sentence');
  send(a, { type: 'tts_stop' });
  const stoppedAt = a.sent.length;
  sessions[0].say('Two. Three. ');
  sessions[0].finish();
  await until(() => a.sent.some((m) => m.type === 'agent_end'), 'the run to end');
  await sleep(80);
  const after = a.sent.slice(stoppedAt);
  assert.deepEqual(after.filter((m) => m.type.startsWith('tts_')), [], 'no tts traffic at all after the stop');

  await startRun(a, sessions, 2);
  sessions[0].say('Next run. ');
  sessions[0].finish();
  await until(() => audioTexts(a).includes('Next run.'), 'the next run speaks');
  assert.deepEqual(audioTexts(a), ['One.', 'Next run.']);
});

test('tts_stop before the run has spoken anything still silences that run (no session was open to abort)', async () => {
  const { sessions, connect } = setup();
  const a = connect();
  send(a, { type: 'tts_auto', live: true, backend: 'kokoro' });
  await startRun(a, sessions);
  sessions[0].say('Thinking it over');
  await until(() => a.sent.some((m) => m.type === 'text_delta'), 'the first delta');
  send(a, { type: 'tts_stop' });
  sessions[0].say(' now. Then more. ');
  sessions[0].finish();
  await until(() => has(a, 'agent_end'), 'the run to end');
  await sleep(60);
  assert.deepEqual(audioTexts(a), []);
  assert.ok(!has(a, 'tts_started'), 'no session was opened after the stop');
});

test('browser backend: tts_stop silences the rest of the run; the next run speaks', async () => {
  const { sessions, connect } = setup();
  const a = connect();
  send(a, { type: 'tts_auto', live: true, backend: 'browser' });
  await startRun(a, sessions, 1);
  sessions[0].say('One. ');
  await until(() => has(a, 'speech_piece'), 'the first piece');
  send(a, { type: 'tts_stop' });
  sessions[0].say('Two. ');
  sessions[0].finish();
  await until(() => has(a, 'agent_end'), 'the run to end');
  await startRun(a, sessions, 2);
  sessions[0].say('Next run. ');
  sessions[0].finish();
  await until(() => a.sent.filter((m) => m.type === 'speech_piece').length === 2, 'the next run');
  assert.deepEqual(a.sent.filter((m) => m.type === 'speech_piece').map((m) => [m.text, m.run]), [['One.', 1], ['Next run.', 2]]);
});

test('the browser backend gets speech_piece and no audio', async () => {
  const { sessions, connect, tts } = setup();
  const a = connect();
  send(a, { type: 'tts_auto', live: true, backend: 'browser' });
  await startRun(a, sessions);
  sessions[0].say('Hello there. ');
  await until(() => has(a, 'speech_piece'), 'speech_piece');
  sessions[0].finish();
  await until(() => has(a, 'agent_end'), 'the run to end');
  await sleep(40);
  const pieces = a.sent.filter((m) => m.type === 'speech_piece');
  assert.deepEqual(pieces.map(({ type, text, run }) => ({ type, text, run })), [{ type: 'speech_piece', text: 'Hello there.', run: 1 }]);
  assert.equal(a.binary, 0);
  assert.ok(!has(a, 'tts_audio_header') && !has(a, 'tts_started'));
  assert.deepEqual(tts.texts, [], 'nothing synthesized');
});

test('tts_auto { live: false } turns it back off', async () => {
  const { sessions, connect } = setup();
  const a = connect();
  send(a, { type: 'tts_auto', live: true, backend: 'kokoro' });
  send(a, { type: 'tts_auto', live: false, backend: 'kokoro' });
  await startRun(a, sessions);
  sessions[0].say('Quiet. ');
  sessions[0].finish();
  await until(() => has(a, 'agent_end'), 'the run to end');
  await sleep(40);
  assert.deepEqual(audioTexts(a), []);
  assert.ok(!has(a, 'tts_started'));
});

test('a tab connecting mid-reply is replayed the text so far, NOT read it again', async () => {
  const { sessions, connect } = setup();
  const a = connect();
  await startRun(a, sessions);
  sessions[0].say('Already said. Half');
  await until(() => a.sent.some((m) => m.type === 'text_delta'), 'the first delta');

  const c = connect();
  assert.ok(c.sent.some((m) => m.type === 'text_delta' && m.delta === 'Already said. Half'), 'replayed to the new tab');
  send(c, { type: 'tts_auto', live: true, backend: 'kokoro' });
  sessions[0].say('way. Next. ');
  sessions[0].finish();
  await until(() => has(c, 'tts_done'), 'the new tab finishes');
  assert.deepEqual(audioTexts(c), ['Halfway.', 'Next.']);
});

test('the Phoenix marker tap records one phoenix_reply per spoken piece', async () => {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-reply-speaker-cap-'));
  const capture = createCapture(capturesDir, { deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic' });
  const { sessions, connect } = setup({ capturesDir });
  const a = connect('/ws/chat?device=dev-desk');
  send(a, { type: 'tts_auto', live: true, backend: 'kokoro' });
  await startRun(a, sessions);
  sessions[0].say('First one. Second');
  sessions[0].say(' one.\n```js\nx()\n```\n');
  sessions[0].finish();
  await until(() => has(a, 'tts_done'), 'tts_done');
  const replies = readCaptureEvents(capturesDir, capture.id).filter((e) => e.type === 'phoenix_reply').map((e) => e.text);
  assert.deepEqual(replies, ['First one.', 'Second one.', '```js\nx()\n```']);
  // The fence is pushed (and marked) whole, then dropped by normalizeTextForTts (V-6).
  assert.deepEqual(audioTexts(a), ['First one.', 'Second one.']);
});

test('a client tts_stream (an old cached bundle) is still spoken', async () => {
  const { connect } = setup();
  const a = connect();
  send(a, { type: 'tts_stream', op: 'open', ttsSessionId: 'old-1', messageId: 'm' });
  send(a, { type: 'tts_stream', op: 'push', ttsSessionId: 'old-1', text: 'Still works.' });
  send(a, { type: 'tts_stream', op: 'end', ttsSessionId: 'old-1' });
  await until(() => has(a, 'tts_done'), 'tts_done');
  assert.deepEqual(audioTexts(a), ['Still works.']);
});

/** The smallest manager handleAgentConnection's subscribe path needs. */
function fakeWorkspaceManager() {
  return {
    handlers: [],
    _streamText: '',
    subscribe(_ws, _chat, handler) { this.handlers.push(handler); return () => {}; },
    emit(event) { for (const h of this.handlers) h(event); },
    markRead() {},
    getStreamText() { return this._streamText; },
    getActivitySnapshot: () => null,
    getActivity: () => null,
    isTurnActive: () => false,
    async getOrCreateAgent() { return { backendName: 'pi', model: null }; },
    async getTranscript() { return []; },
    listChats: () => [{ id: 'ac-1' }],
  };
}

test('workspace agent socket: an opted-in socket speaks the subscribed reply; another does not', async () => {
  const manager = fakeWorkspaceManager();
  const tts = fakeTts();
  const a = createFakeWs();
  const b = createFakeWs();
  await handleAgentConnection(a, { workspaceId: 'w1', chatId: 'ac-1', manager, sttService: null, ttsService: tts });
  await handleAgentConnection(b, { workspaceId: 'w1', chatId: 'ac-1', manager, sttService: null, ttsService: tts });
  await a.emit('message', Buffer.from(JSON.stringify({ type: 'tts_auto', live: true, backend: 'kokoro' })), false);
  await a.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe' })), false);
  await b.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe' })), false);
  assert.equal(manager.handlers.length, 2);

  manager.emit({ type: 'text_delta', delta: 'Workspace says hi. And', chatId: 'ac-1' });
  manager.emit({ type: 'text_delta', delta: ' bye.', chatId: 'ac-1' });
  manager.emit({ type: 'turn_end', chatId: 'ac-1' });
  manager.emit({ type: 'agent_end', chatId: 'ac-1' });
  await until(() => has(a, 'tts_done'), 'tts_done on A');
  assert.deepEqual(audioTexts(a), ['Workspace says hi.', 'And bye.']);
  await sleep(40);
  assert.deepEqual(audioTexts(b), []);
});

test('workspace agent socket: a run already streaming when the socket subscribes is not re-read', async () => {
  const manager = fakeWorkspaceManager();
  manager._streamText = 'Old sentence. Half';
  const tts = fakeTts();
  const a = createFakeWs();
  await handleAgentConnection(a, { workspaceId: 'w1', chatId: 'ac-1', manager, sttService: null, ttsService: tts });
  await a.emit('message', Buffer.from(JSON.stringify({ type: 'tts_auto', live: true, backend: 'kokoro' })), false);
  await a.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe' })), false);
  manager.emit({ type: 'text_delta', delta: 'way. ', chatId: 'ac-1' });
  manager.emit({ type: 'agent_end', chatId: 'ac-1' });
  await until(() => has(a, 'tts_done'), 'tts_done');
  assert.deepEqual(audioTexts(a), ['Halfway.']);
});
