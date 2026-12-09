/**
 * Stop must cancel the ENTIRE remaining TTS stream (voice reliability:
 * "pressing STOP only stops the current sentence, the next one keeps playing").
 *
 * Server-side invariants locked here against the REAL shared handler
 * (handleTtsMessage -- used by the chat surface, the workspace dock, and any
 * future surface that reuses it):
 *
 * 1. tts_stop mid-stream aborts the synth loop: NO further audio chunks are
 *    sent after the stop is handled.
 * 2. Abort-controller OWNERSHIP: when a new tts_speak preempts an old one,
 *    the old loop's cleanup must NOT clobber the new speak's abortController.
 *    (Without the guard, a finished stale loop nulled ttsState.abortController
 *    unconditionally, so a subsequent tts_stop found null and could not abort
 *    the live stream -- Stop silently did nothing.)
 * 3. Streaming TTFA guard: the FIRST audio chunk reaches the socket before
 *    later segments are synthesized -- the handler must never regress to
 *    one-shot whole-message synthesis (which would explain a long
 *    time-to-first-audio on Play).
 *
 * Honest limitation: fake ttsService, no real kokoro/ONNX; timing is driven by
 * manual gates, not real synthesis latency.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTtsState,
  handleTtsMessage,
} from '../scripts/dashboard/server/routes/realtime/chat-tts-handlers.js';

/** Fake ws recording every JSON + binary frame. */
function makeFakeWs() {
  const sent = [];
  return {
    readyState: 1,
    OPEN: 1,
    bufferedAmount: 0,
    sent,
    send(payload, opts) {
      if (opts && opts.binary) {
        sent.push({ __binary: true, byteLength: payload.length });
      } else {
        sent.push(JSON.parse(payload));
      }
    },
  };
}

function countBinary(ws) {
  return ws.sent.filter((m) => m && m.__binary).length;
}

/** Deferred gate helper. */
function makeGate() {
  let open;
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
}

/** Let the microtask/macrotask queue settle. */
async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

const deps = (ttsService) => ({
  ttsService,
  sttConnectionId: 'conn-stop',
  profile: { event() {} },
});

test('tts_stop mid-stream: NO further chunks are sent after the stop', async () => {
  const ws = makeFakeWs();
  const ttsState = createTtsState();
  // Per-segment gates so the test controls when each sentence is "synthesized".
  const gates = [makeGate(), makeGate(), makeGate()];
  let calls = 0;
  const ttsService = {
    isReady: true,
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine: 'kokoro', voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async *synthesizeStream(text) {
      const gate = gates[calls++];
      await gate.promise;
      yield { audio: Buffer.alloc(8), sampleRate: 24000, sentenceIndex: 1, text, isFinal: false };
    },
  };

  // Three sentences => three segments (each ~40 chars, under the 200 budget,
  // separated so segmentation keeps them apart is not required -- what matters
  // is multiple synthesizeStream calls).
  const text = 'First spoken sentence here. '.repeat(10); // forces >1 segment at 200 chars
  await handleTtsMessage(
    { type: 'tts_speak', text, messageId: 'm1', ttsSessionId: 'stop-1' },
    ws, ttsState, deps(ttsService),
  );

  // Release segment 1, wait for its chunk to hit the wire.
  gates[0].open();
  await settle();
  assert.equal(countBinary(ws), 1, 'first sentence chunk must be sent');

  // User presses STOP.
  await handleTtsMessage({ type: 'tts_stop', ttsSessionId: 'stop-1' }, ws, ttsState, deps(ttsService));

  // Release the remaining segments -- they must NOT reach the client.
  gates[1].open();
  gates[2].open();
  await settle();

  assert.equal(
    countBinary(ws), 1,
    `no chunk may be sent after tts_stop -- got ${countBinary(ws)} (the "next sentence keeps playing" bug)`,
  );
  assert.ok(
    !ws.sent.some((m) => m && m.type === 'tts_done'),
    'an aborted stream must not report tts_done',
  );
});

test('stale finished loop must NOT clobber the live abortController (Stop after rapid re-Play still works)', async () => {
  const ws = makeFakeWs();
  const ttsState = createTtsState();

  // Speak A: one segment; its generator hangs on gateA, then ENDS without
  // yielding (models an aborted/finished stale loop draining late).
  const gateA = makeGate();
  const serviceA = {
    isReady: true,
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine: 'kokoro', voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async *synthesizeStream() {
      await gateA.promise;
      // ends without yielding
    },
  };
  await handleTtsMessage(
    { type: 'tts_speak', text: 'Old answer sentence.', messageId: 'mA', ttsSessionId: 'race-A' },
    ws, ttsState, deps(serviceA),
  );
  await settle(5);

  // Speak B preempts A (aborts A's controller, installs B's). B has two
  // segments, gated individually.
  const gatesB = [makeGate(), makeGate()];
  let bCalls = 0;
  const serviceB = {
    isReady: true,
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine: 'kokoro', voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async *synthesizeStream(text) {
      const gate = gatesB[bCalls++];
      await gate.promise;
      yield { audio: Buffer.alloc(8), sampleRate: 24000, sentenceIndex: 1, text, isFinal: false };
    },
  };
  const textB = 'New answer sentence goes here now. '.repeat(10); // >1 segment
  await handleTtsMessage(
    { type: 'tts_speak', text: textB, messageId: 'mB', ttsSessionId: 'race-B' },
    ws, ttsState, deps(serviceB),
  );

  // A's stale loop now finishes (aborted) and runs its cleanup.
  gateA.open();
  await settle();

  // B streams its first chunk.
  gatesB[0].open();
  await settle();
  const chunksBeforeStop = countBinary(ws);
  assert.ok(chunksBeforeStop >= 1, 'B must stream its first chunk');

  // User presses STOP. This must abort B even though A's stale loop cleaned
  // up in between (the clobber bug nulled B's controller, making stop a no-op).
  await handleTtsMessage({ type: 'tts_stop', ttsSessionId: 'race-B' }, ws, ttsState, deps(serviceB));

  gatesB[1].open();
  await settle();

  assert.equal(
    countBinary(ws), chunksBeforeStop,
    'tts_stop must halt the LIVE stream -- a stale finished loop must not have clobbered its abortController',
  );
});

test('streaming TTFA guard: first chunk is on the wire before later segments are synthesized (never one-shot)', async () => {
  const ws = makeFakeWs();
  const ttsState = createTtsState();
  const synthesizedTexts = [];
  const gates = [];
  const ttsService = {
    isReady: true,
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine: 'kokoro', voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async *synthesizeStream(text) {
      synthesizedTexts.push(text);
      const gate = makeGate();
      gates.push(gate);
      await gate.promise;
      yield { audio: Buffer.alloc(8), sampleRate: 24000, sentenceIndex: 1, text, isFinal: false };
    },
  };

  const text = 'A reasonably long spoken sentence sits here. '.repeat(15); // several segments
  await handleTtsMessage(
    { type: 'tts_speak', text, messageId: 'm3', ttsSessionId: 'stream-1' },
    ws, ttsState, deps(ttsService),
  );
  await settle(5);

  assert.equal(synthesizedTexts.length, 1, 'only segment 1 may be in synthesis before its chunk is released');
  gates[0].open();
  await settle();

  assert.equal(countBinary(ws), 1, 'segment 1 audio must be sent as soon as it is synthesized');
  assert.ok(
    synthesizedTexts.length <= 2,
    `later segments must not all be pre-synthesized before the first chunk is sent (got ${synthesizedTexts.length})`,
  );

  // Drain the rest so the fire-and-forget loop finishes cleanly.
  const drainDeadline = Date.now() + 5000;
  while (Date.now() < drainDeadline) {
    const gate = gates[gates.length - 1];
    if (gate) gate.open();
    if (ws.sent.some((m) => m && m.type === 'tts_done')) break;
    await settle(3);
  }
  assert.ok(ws.sent.some((m) => m && m.type === 'tts_done'), 'un-stopped stream completes with tts_done');
});
