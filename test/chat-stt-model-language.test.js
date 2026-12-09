import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';

const OPEN = 1;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Minimal fake WebSocket. */
function createFakeWs() {
  const handlers = {};
  return {
    readyState: OPEN,
    sent: [],
    on(event, handler) { handlers[event] = handler; },
    emit(event, ...args) { return handlers[event]?.(...args); },
    send(data) { this.sent.push(data); },
  };
}

/** Minimal fake ChannelRouter -- setupChatWebSocket only needs registration hooks. */
function fakeChannelRouter() {
  return {
    registerChannel() {},
    getActivitySnapshot() { return null; },
    onResponseComplete() {},
  };
}

function fakeSttService() {
  const svc = {
    isReady: false,
    startedWith: null,
    startCalls: [],
    lastStream: null,
    async start(model) { svc.startCalls.push(model); svc.isReady = true; svc.startedWith = model; },
    createStreamingSession(connectionId, opts) {
      const s = { connectionId, opts, feedAudio() {}, async flush() {} };
      svc.lastStream = s;
      return s;
    },
    removeStreamingSession() {},
  };
  return svc;
}

function sttStartMessage(config) {
  return Buffer.from(JSON.stringify({ type: 'stt_start', config }));
}

// --- F5: model-switch must not silently no-op ---

test('chat WS stt_start restarts the worker when a different model is requested while already ready', async () => {
  const sttService = fakeSttService();
  sttService.isReady = true;
  sttService.startedWith = 'base';

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-chat-stt-'));
  const { wss } = setupChatWebSocket(root, new MainChatPool(root, { createRouter: () => fakeChannelRouter(), reflect: null }), { sttService });
  const ws = createFakeWs();
  wss.emit('connection', ws);

  ws.emit('message', sttStartMessage({ model: 'small' }), false);
  await sleep(20);

  assert.deepEqual(
    sttService.startCalls,
    ['small'],
    'start() must be invoked with the newly requested model even though isReady was already true',
  );
});

// --- F7: language threading ---

test('chat WS stt_start forwards config.language into the streaming session options', async () => {
  const sttService = fakeSttService();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-chat-stt-'));
  const { wss } = setupChatWebSocket(root, new MainChatPool(root, { createRouter: () => fakeChannelRouter(), reflect: null }), { sttService });
  const ws = createFakeWs();
  wss.emit('connection', ws);

  ws.emit('message', sttStartMessage({ language: 'es' }), false);
  await sleep(20);

  assert.equal(sttService.lastStream.opts.language, 'es', 'language from stt_start config must reach createStreamingSession');
});

test('chat WS stt_start with no language configured does not invent one', async () => {
  const sttService = fakeSttService();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-chat-stt-'));
  const { wss } = setupChatWebSocket(root, new MainChatPool(root, { createRouter: () => fakeChannelRouter(), reflect: null }), { sttService });
  const ws = createFakeWs();
  wss.emit('connection', ws);

  ws.emit('message', sttStartMessage(), false);
  await sleep(20);

  assert.equal(sttService.lastStream.opts.language, undefined, 'absent language must not be invented at the call site');
});
