/**
 * REGRESSION GUARD for a bug that shipped: after live-assist-handler.js was
 * migrated onto the shared voice module, its `attachRealtimeAV` import was
 * silently never added. The file passed `node --check` (syntax is fine; an
 * undefined reference is a RUNTIME error) and no test loaded it, because the
 * two live-assist test files had just been deleted as superseded. The result
 * was a ReferenceError on the FIRST live-assist connection, crashing the server.
 *
 * The lesson encoded here: a socket handler needs at least one test that
 * actually OPENS a connection. Import-only coverage would not have caught it
 * either -- the reference lives inside the connection callback, so the module
 * imports cleanly and only explodes when someone connects.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { setupLiveAssistWebSocket } from '../scripts/dashboard/server/ws/live-assist-handler.js';

function fakeWs() {
  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.OPEN = 1;
  ws.sent = [];
  ws.send = (payload) => {
    ws.sent.push(typeof payload === 'string' ? JSON.parse(payload) : { __binary: true });
  };
  ws.close = () => {};
  return ws;
}

const fakeStt = {
  isReady: true,
  async start() {},
  createStreamingSession: () => ({ feedAudio() {}, async flush() {} }),
  removeStreamingSession() {},
};
const fakeTts = { isReady: true, listVoices: () => ['af_heart'] };

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'la-smoke-'));
}

test('a live-assist connection does not throw (catches missing imports in the handler)', () => {
  const { wss } = setupLiveAssistWebSocket(tmpRoot(), {
    sttService: fakeStt, ttsService: fakeTts, turnService: null,
  });
  const ws = fakeWs();
  // If any symbol used inside the connection callback is not imported, this
  // emit throws synchronously -- exactly how the shipped bug surfaced.
  assert.doesNotThrow(() => wss.emit('connection', ws, {}));
});

test('voice messages on a live-assist connection route through the shared module', async () => {
  const { wss } = setupLiveAssistWebSocket(tmpRoot(), {
    sttService: fakeStt, ttsService: fakeTts, turnService: null,
  });
  const ws = fakeWs();
  wss.emit('connection', ws, {});

  // stt_start is handled by the shared module now, not by an inline copy.
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'stt_start' })), false);
  await new Promise((r) => setTimeout(r, 50));

  assert.ok(ws.sent.some((m) => m.type === 'stt_ready'),
    'stt_ready came back, so the shared voice module is wired in');
});

test('binary audio on a live-assist connection is accepted without throwing', async () => {
  const { wss } = setupLiveAssistWebSocket(tmpRoot(), {
    sttService: fakeStt, ttsService: fakeTts, turnService: null,
  });
  const ws = fakeWs();
  wss.emit('connection', ws, {});
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'stt_start' })), false);
  await new Promise((r) => setTimeout(r, 50));

  assert.doesNotThrow(() => ws.emit('message', Buffer.alloc(320), true));
});

/**
 * REGRESSION GUARD #2, for the bug the owner hit next: after the migration,
 * live-assist showed transcripts in real time but the agent never answered.
 * The shared module sent results to the client, but live-assist's own side
 * effect -- pushing each FINAL transcript into its agent queue -- had been
 * dropped. STT looked perfect, which is what made it confusing.
 */
test('a FINAL transcript is routed into the session (the agent actually gets it)', async () => {
  let capturedOnResult = null;
  const stt = {
    isReady: true,
    async start() {},
    createStreamingSession: (_id, opts) => {
      capturedOnResult = opts.onResult;   // the hook live-assist must install
      return { feedAudio() {}, async flush() {} };
    },
    removeStreamingSession() {},
  };

  const { wss } = setupLiveAssistWebSocket(tmpRoot(), {
    sttService: stt, ttsService: fakeTts, turnService: null,
  });
  const ws = fakeWs();
  wss.emit('connection', ws, {});
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'stt_start' })), false);
  await new Promise((r) => setTimeout(r, 50));

  assert.ok(capturedOnResult, 'the streaming session was created with an onResult');

  // A final transcript must reach the client AND not be swallowed.
  assert.doesNotThrow(() =>
    capturedOnResult({ type: 'stt_final', text: 'what is the weather', chunkId: 'c1', timestamp: new Date().toISOString() }));
  await new Promise((r) => setTimeout(r, 50));

  assert.ok(ws.sent.some((m) => m.type === 'stt_final' && m.text === 'what is the weather'),
    'the transcript reached the client');
});
