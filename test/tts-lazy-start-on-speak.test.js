/**
 * tts_speak must START a cold pool instead of erroring.
 *
 * WHY this is now load-bearing: the worker pool is released after an idle period
 * and whenever the shared speech switch (CONFIG/voice.json output.enabled) goes
 * off, so `isReady === false` is an ordinary state rather than a fault. The
 * client only sends tts_start on connect and on a settings change -- neither
 * happens when the reply that needs speaking arrives -- so a surface that got a
 * "not ready" error would stay silent until the page was reloaded.
 *
 * The refusal path still has to fail LOUD: when the gate says TTS is off, start()
 * throws and the caller must see that reason on the wire, not silence.
 *
 * Honest limitation: the fake service never runs kokoro or ONNX, so this pins the
 * handler's control flow only -- not that a real cold start succeeds.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createTtsState, handleTtsMessage,
} from '../scripts/dashboard/server/routes/realtime/chat-tts-handlers.js';

const OPEN = 1;

/** A fake ws that records every JSON message and binary frame in send order. */
function makeWs() {
  const json = [];
  const binary = [];
  return {
    readyState: OPEN,
    OPEN,
    bufferedAmount: 0,
    send(data, opts) {
      if (opts && opts.binary) binary.push(Buffer.from(data));
      else json.push(JSON.parse(data));
    },
    _json: json,
    _binary: binary,
  };
}

/**
 * A service that begins COLD. `start()` warms it, exactly as the real pool does.
 * `startFails` makes start() throw the way the gate does when speech is off.
 * @param {{ ready?: boolean, startFails?: string }} [opts]
 */
function makeTtsService({ ready = false, startFails = null } = {}) {
  const startCalls = [];
  const svc = {
    isReady: ready,
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine: 'kokoro', voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async start(voice) {
      startCalls.push(voice);
      if (startFails) throw new Error(startFails);
      svc.isReady = true;
    },
    async *synthesizeStream() {
      if (!svc.isReady) throw new Error('TTS service not ready');
      yield { audio: Buffer.from([7, 7]), sampleRate: 24000, text: 'hi', isFinal: false };
    },
    _startCalls: () => startCalls,
  };
  return svc;
}

const deps = (ttsService) => ({ ttsService, sttConnectionId: 'test', profile: { event() {} } });

async function speak(ws, ttsService) {
  const ttsState = createTtsState();
  ttsState.active = true;
  await handleTtsMessage(
    { type: 'tts_speak', text: 'Say something.', messageId: 'm1', ttsSessionId: 'sess-1' },
    ws,
    ttsState,
    deps(ttsService),
  );
  // The synth loop runs in a detached async IIFE; let microtasks/timers drain.
  await new Promise((r) => setTimeout(r, 50));
}

test('a released (cold) pool is started by tts_speak and the answer is spoken', async () => {
  const ws = makeWs();
  const svc = makeTtsService({ ready: false });
  await speak(ws, svc);

  // The session named no voice, so start() gets none and the speech service
  // uses the selected engine's voice from voice.json (2026-10-30; it was a
  // hard-coded 'af_heart' default before).
  assert.deepEqual(svc._startCalls(), [undefined], 'the pool was started once, with the session voice');
  assert.deepEqual(ws._binary.map((b) => b[0]), [7], 'audio was delivered');
  assert.ok(ws._json.some((m) => m.type === 'tts_done'), 'tts_done sent');
  assert.ok(!ws._json.some((m) => m.type === 'tts_error'), 'a cold pool is not an error');
});

test('a warm pool is NOT restarted', async () => {
  const ws = makeWs();
  const svc = makeTtsService({ ready: true });
  await speak(ws, svc);

  assert.deepEqual(svc._startCalls(), [], 'no needless restart of a warm pool');
  assert.deepEqual(ws._binary.map((b) => b[0]), [7], 'audio was delivered');
});

test('a start refused by the gate is reported as tts_error, with its reason', async () => {
  const ws = makeWs();
  const svc = makeTtsService({ ready: false, startFails: 'TTS is disabled in Voice settings' });
  await speak(ws, svc);

  const errors = ws._json.filter((m) => m.type === 'tts_error');
  assert.equal(errors.length, 1, 'exactly one error');
  assert.match(errors[0].message, /disabled in Voice settings/, 'the reason reaches the client');
  assert.equal(ws._binary.length, 0, 'nothing was spoken');
  assert.ok(!ws._json.some((m) => m.type === 'tts_done'), 'no tts_done on a refused start');
});
