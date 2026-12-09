/**
 * Regression test for the workspace-agent voice dock TTS crash.
 *
 * attachRealtimeAV forwards ttsDeps straight into chat-tts-handlers.js's
 * handleTtsMessage, which calls `profile.event(...)` unconditionally on
 * tts_speak (see chat-tts-handlers.js:163). The chat socket (chat.js) builds a
 * real profile via core/profiling.js#createProfileLogger and passes it in
 * ttsDeps; the workspace-agent socket (routes/realtime/workspace-agent.js)
 * called attachRealtimeAV with NO ttsDeps at all, so `profile` was undefined
 * and every tts_speak threw a TypeError before tts_started was ever sent.
 *
 * This test drives handleAgentConnection (the real per-connection handler,
 * same as workspace-agent-ws.test.js) with a fake ws + fake manager + a fake
 * ttsService that behaves like the real TTS service just enough to reach the
 * profile.event call, and asserts the tts_speak flow completes without
 * throwing / without an unhandled rejection.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleAgentConnection } from '../scripts/dashboard/server/routes/realtime/workspace-agent.js';

/** A fake ws that records what safeSend(ws)/ws.send(...) sends and lets the test fire events. */
function makeFakeWs() {
  return {
    _sent: [],
    _handlers: {},
    readyState: 1, // WebSocket.OPEN
    OPEN: 1, // chat-tts-handlers.js's sendChunkToClient compares against ws.OPEN directly
    on(ev, cb) { this._handlers[ev] = cb; },
    send(payload) {
      // safeSend always stringifies JSON; binary audio frames pass through as-is
      // and are wrapped in try/catch by the producer, so just record them.
      if (typeof payload === 'string') {
        this._sent.push(JSON.parse(payload));
      } else {
        this._sent.push({ __binary: true });
      }
    },
    emit(ev, ...a) { return this._handlers[ev]?.(...a); },
  };
}

/** A fake manager -- only subscribe is exercised by this test (voice path doesn't touch it). */
function makeFakeManager() {
  return {
    subscribe() { return () => {}; },
    // sendHistory reads this unguarded, so every fake manager must answer it.
    isTurnActive() { return false; },
    async getOrCreateAgent() { return { backendName: 'pi', model: null }; },
    async getTranscript() { return []; },
    listChats() { return []; },
  };
}

/** A minimal fake TTS service that reaches the same code paths the real kokoro-backed one does. */
function makeFakeTtsService() {
  return {
    isReady: true,
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine: 'kokoro', voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async *synthesizeStream(text) {
      yield { audio: Buffer.from([0, 0, 0, 0]), sampleRate: 24000, text };
    },
  };
}

test('tts_speak on the workspace-agent socket reaches handleTtsMessage without throwing on a missing profile', async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  const ttsService = makeFakeTtsService();

  await handleAgentConnection(ws, { workspaceId: 'w1', chatId: 'ac-1', manager, sttService: null, ttsService });

  await assert.doesNotReject(async () => {
    await ws.emit('message', JSON.stringify({
      type: 'tts_speak',
      text: 'hello from the dock',
      messageId: 'm-1',
      ttsSessionId: 'tts-1',
    }), false);
  });

  // tts_started is sent synchronously by handleTtsMessage AFTER the profile.event
  // call that used to throw -- its presence proves profile.event was callable.
  const started = ws._sent.find((m) => m.type === 'tts_started');
  assert.ok(started, 'expected a tts_started reply (profile.event must not throw before it)');
  assert.equal(started.ttsSessionId, 'tts-1');

  // Let the fire-and-forget synthesis IIFE inside handleTtsMessage settle so any
  // late unhandled rejection from that branch also surfaces as a test failure.
  await new Promise((resolve) => setTimeout(resolve, 20));

  const done = ws._sent.find((m) => m.type === 'tts_done');
  assert.ok(done, 'expected tts_done once the fake synth stream completes');

  // No error frame should have reached the client.
  assert.ok(!ws._sent.some((m) => m.type === 'tts_error'), 'no tts_error should have been sent');
});
