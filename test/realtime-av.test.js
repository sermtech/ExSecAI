import { test } from 'node:test';
import assert from 'node:assert';
import { attachRealtimeAV } from '../scripts/dashboard/server/lib/realtime-av.js';
import { DEFAULT_STT_MODEL } from '../scripts/dashboard/server/lib/stt-service.js';

// --- Fakes ---

function fakeWs() {
  const sent = [];
  return {
    readyState: 1, // ws.OPEN
    OPEN: 1,
    sent,
    send(payload) {
      // safeSend stringifies JSON; binary frames pass through as-is.
      if (typeof payload === 'string') {
        sent.push(JSON.parse(payload));
      } else {
        sent.push({ __binary: true, payload });
      }
    },
  };
}

function fakeStream() {
  const stream = {
    fedAudio: [],
    flushed: 0,
    feedAudio(buf) { stream.fedAudio.push(buf); },
    async flush() { stream.flushed += 1; },
  };
  return stream;
}

function fakeSttService() {
  const svc = {
    isReady: false,
    startedWith: null,
    startCalls: [],
    createdSessions: [],
    removed: [],
    lastStream: null,
    async start(model) { svc.startCalls.push(model); svc.isReady = true; svc.startedWith = model; },
    createStreamingSession(connectionId, opts) {
      const s = fakeStream();
      s.connectionId = connectionId;
      s.opts = opts;
      svc.createdSessions.push(s);
      svc.lastStream = s;
      return s;
    },
    removeStreamingSession(connectionId) { svc.removed.push(connectionId); },
  };
  return svc;
}

function fakeTtsService() {
  return { isReady: true, listVoices: () => ['af_heart'] };
}

function makeAv(overrides = {}) {
  const ws = overrides.ws || fakeWs();
  const sttService = 'sttService' in overrides ? overrides.sttService : fakeSttService();
  const ttsService = overrides.ttsService || fakeTtsService();
  const av = attachRealtimeAV(ws, {
    sttService,
    ttsService,
    sttConnectionId: 'test-conn-1',
    ttsDeps: {},
  });
  return { ws, sttService, ttsService, av };
}

// --- Tests ---

test('stt_start creates a streaming session and sends stt_ready', async () => {
  const { ws, sttService, av } = makeAv();
  const consumed = await av.handleMessage({ type: 'stt_start' });
  assert.equal(consumed, true, 'stt_start is consumed');
  assert.equal(sttService.createdSessions.length, 1, 'one streaming session created');
  // Assert against the SHIPPED default rather than a hard-coded name, so this
  // cannot rot again the next time the engine's default model changes.
  assert.equal(sttService.startedWith, DEFAULT_STT_MODEL, 'service started with the default STT model');
  assert.ok(ws.sent.some(m => m.type === 'stt_ready'), 'stt_ready was sent');
});

test('handleBinary after stt_start feeds the stream', async () => {
  const { sttService, av } = makeAv();
  await av.handleMessage({ type: 'stt_start' });
  const buf = Buffer.from('x');
  av.handleBinary(buf);
  assert.equal(sttService.lastStream.fedAudio.length, 1, 'feedAudio called once');
  assert.ok(Buffer.isBuffer(sttService.lastStream.fedAudio[0]), 'fed a Buffer');
});

test('stt_stop flushes and removes the streaming session', async () => {
  const { sttService, av } = makeAv();
  await av.handleMessage({ type: 'stt_start' });
  const stream = sttService.lastStream;
  const consumed = await av.handleMessage({ type: 'stt_stop' });
  assert.equal(consumed, true, 'stt_stop is consumed');
  assert.equal(stream.flushed, 1, 'stream flushed');
  assert.deepEqual(sttService.removed, ['test-conn-1'], 'session removed by connection id');
});

test('non-AV message returns false and does nothing', async () => {
  const { ws, sttService, av } = makeAv();
  const consumed = await av.handleMessage({ type: 'prompt', text: 'hi' });
  assert.equal(consumed, false, 'non-AV message not consumed');
  assert.equal(sttService.createdSessions.length, 0, 'no STT session created');
  assert.equal(ws.sent.length, 0, 'nothing sent');
});

// --- F5: model-switch must not silently no-op ---

test('stt_start restarts the worker when a different model is requested while already ready', async () => {
  const { sttService, av } = makeAv();
  // Simulate a prior stt_start that already brought the worker up on model 'base'.
  sttService.isReady = true;
  sttService.startedWith = 'base';

  await av.handleMessage({ type: 'stt_start', config: { model: 'small' } });

  assert.deepEqual(
    sttService.startCalls,
    ['small'],
    'start() must be invoked with the newly requested model, not silently skipped because isReady was already true',
  );
  assert.equal(sttService.startedWith, 'small');
});

test('stt_start does not error when the same model is requested while already ready', async () => {
  const { sttService, av } = makeAv();
  sttService.isReady = true;
  sttService.startedWith = 'base';

  const consumed = await av.handleMessage({ type: 'stt_start', config: { model: 'base' } });

  assert.equal(consumed, true);
  assert.deepEqual(sttService.startCalls, ['base'], 'start() is still invoked; the real STTService no-ops internally on an unchanged model');
});

// --- F7: language threading ---

test('stt_start forwards config.language into the streaming session options', async () => {
  const { sttService, av } = makeAv();
  await av.handleMessage({ type: 'stt_start', config: { language: 'es' } });
  assert.equal(sttService.lastStream.opts.language, 'es', 'language from stt_start config must reach createStreamingSession');
});

test('stt_start with no language configured does not invent one at the call site', async () => {
  const { sttService, av } = makeAv();
  await av.handleMessage({ type: 'stt_start' });
  assert.equal(sttService.lastStream.opts.language, undefined, 'absent language must pass through as undefined, not a forced default -- the worker keeps its own en default');
});

test('stt_start with null sttService sends stt_error and consumes', async () => {
  const { ws, av } = makeAv({ sttService: null });
  const consumed = await av.handleMessage({ type: 'stt_start' });
  assert.equal(consumed, true, 'consumed even when no service');
  assert.ok(ws.sent.some(m => m.type === 'stt_error'), 'stt_error was sent');
});

test('cleanup flushes and removes without throwing when a stream is active', async () => {
  const { sttService, av } = makeAv();
  await av.handleMessage({ type: 'stt_start' });
  const stream = sttService.lastStream;
  await assert.doesNotReject(() => av.cleanup());
  assert.equal(stream.flushed, 1, 'stream flushed during cleanup');
  assert.ok(sttService.removed.includes('test-conn-1'), 'session removed during cleanup');
});

test('cleanup is safe with no active stream', async () => {
  const { av } = makeAv();
  await assert.doesNotReject(() => av.cleanup());
});

test('tts_* messages are delegated and consumed', async () => {
  const { ws, av } = makeAv();
  const consumed = await av.handleMessage({ type: 'tts_start', config: { voice: 'af_heart' } });
  assert.equal(consumed, true, 'tts_start is consumed');
  assert.ok(ws.sent.some(m => m.type === 'tts_ready'), 'tts_ready was sent via handleTtsMessage');
});

// --- Smart Turn: end-of-turn checks over the shared voice module -------------
// The client owns the POLICY (when to ask, and the max-wait cap that guarantees
// a turn always ends); the server owns the INFERENCE, because it already has
// the audio and the browser should run no ML for this.

function fakeTurnService(overrides = {}) {
  const svc = {
    isReady: true,
    scored: [],
    async score(pcm) {
      svc.scored.push(pcm);
      if (overrides.throws) throw new Error(overrides.throws);
      return { p: overrides.p ?? 0.83, featMs: 6, inferMs: 27 };
    },
  };
  return svc;
}

function makeAvWithTurn(turnService, overrides = {}) {
  const ws = fakeWs();
  const sttService = fakeSttService();
  const av = attachRealtimeAV(ws, {
    sttService,
    ttsService: fakeTtsService(),
    turnService,
    sttConnectionId: 'turn-conn',
    ttsDeps: {},
    ...overrides,
  });
  return { ws, sttService, av };
}

/** 100ms of PCM16 @16kHz. */
const frame = () => Buffer.alloc(1600 * 2);

test('check_turn scores the audio captured so far and replies with a verdict', async () => {
  const turnService = fakeTurnService({ p: 0.83 });
  const { ws, av } = makeAvWithTurn(turnService);
  await av.handleMessage({ type: 'stt_start' });
  av.handleBinary(frame());
  av.handleBinary(frame());

  const consumed = await av.handleMessage({ type: 'check_turn', id: 7 });
  assert.equal(consumed, true, 'check_turn is consumed by the AV module');

  const verdict = ws.sent.find((m) => m.type === 'turn');
  assert.ok(verdict, 'a turn verdict was sent');
  assert.equal(verdict.id, 7, 'the verdict echoes the request id so stale replies can be dropped');
  assert.equal(verdict.complete, true, 'p=0.83 is above the threshold');
  assert.equal(verdict.p, 0.83);
  assert.equal(turnService.scored.length, 1, 'the buffered utterance was scored');
  assert.equal(turnService.scored[0].length, frame().length * 2, 'both frames were buffered');
});

test('a low probability means keep listening (the thinking pause case)', async () => {
  const { ws, av } = makeAvWithTurn(fakeTurnService({ p: 0.12 }));
  await av.handleMessage({ type: 'stt_start' });
  av.handleBinary(frame());
  await av.handleMessage({ type: 'check_turn', id: 1 });

  const verdict = ws.sent.find((m) => m.type === 'turn');
  assert.equal(verdict.complete, false, 'a mid-thought pause must NOT end the turn');
});

test('a turn check with no audio yet answers "not complete" instead of erroring', async () => {
  const turnService = fakeTurnService();
  const { ws, av } = makeAvWithTurn(turnService);
  await av.handleMessage({ type: 'stt_start' });
  await av.handleMessage({ type: 'check_turn', id: 2 });

  const verdict = ws.sent.find((m) => m.type === 'turn');
  assert.equal(verdict.complete, false);
  assert.equal(turnService.scored.length, 0, 'no pointless inference on an empty buffer');
});

test('a failing turn service never hangs the turn -- it answers not-complete with an error', async () => {
  // The client max-wait cap still ends the turn, so a broken detector degrades
  // to fixed-silence endpointing instead of freezing the conversation.
  const { ws, av } = makeAvWithTurn(fakeTurnService({ throws: 'onnx exploded' }));
  await av.handleMessage({ type: 'stt_start' });
  av.handleBinary(frame());
  await av.handleMessage({ type: 'check_turn', id: 3 });

  const verdict = ws.sent.find((m) => m.type === 'turn');
  assert.ok(verdict, 'a verdict is still sent');
  assert.equal(verdict.complete, false);
  assert.match(verdict.error, /onnx exploded/);
});

test('each new turn starts from a clean buffer', async () => {
  const turnService = fakeTurnService();
  const { av } = makeAvWithTurn(turnService);
  await av.handleMessage({ type: 'stt_start' });
  av.handleBinary(frame());
  await av.handleMessage({ type: 'stt_stop' });      // turn ended
  await av.handleMessage({ type: 'stt_start' });     // new turn
  av.handleBinary(frame());
  await av.handleMessage({ type: 'check_turn', id: 4 });

  assert.equal(turnService.scored[0].length, frame().length,
    'the second turn must not inherit the first turn audio');
});

test('the utterance buffer is capped so a long session cannot grow without bound', async () => {
  const turnService = fakeTurnService();
  const { av } = makeAvWithTurn(turnService);
  await av.handleMessage({ type: 'stt_start' });
  // 30 seconds of audio, well past the model's 8s window.
  for (let i = 0; i < 300; i++) av.handleBinary(frame());
  await av.handleMessage({ type: 'check_turn', id: 5 });

  const bytes = turnService.scored[0].length;
  const seconds = bytes / 2 / 16000;
  assert.ok(seconds <= 10, `buffer should stay near the model window, got ${seconds}s`);
});

test('check_turn without a turn service answers not-complete rather than throwing', async () => {
  const { ws, av } = makeAvWithTurn(undefined);
  await av.handleMessage({ type: 'stt_start' });
  av.handleBinary(frame());
  const consumed = await av.handleMessage({ type: 'check_turn', id: 6 });
  assert.equal(consumed, true);
  const verdict = ws.sent.find((m) => m.type === 'turn');
  assert.equal(verdict.complete, false);
});

// --- Surfaces must be able to REACT to transcripts ---------------------------
// Regression: live-assist's own stt_start used to feed each final transcript
// into its agent queue. When it moved onto the shared module that side effect
// was lost, so STT still appeared live in the UI while the agent never replied.
// A shared module has to carry the hooks its surfaces actually need.

test('onSttResult receives every STT result, in addition to it being sent to the client', async () => {
  const ws = fakeWs();
  const sttService = fakeSttService();
  const seen = [];
  const av = attachRealtimeAV(ws, {
    sttService,
    ttsService: fakeTtsService(),
    sttConnectionId: 'hook-conn',
    onSttResult: (r) => seen.push(r),
  });
  await av.handleMessage({ type: 'stt_start' });

  const emit = sttService.lastStream.opts.onResult;
  emit({ type: 'stt_partial', text: 'hel' });
  emit({ type: 'stt_final', text: 'hello', chunkId: 'c1' });

  assert.equal(seen.length, 2, 'the surface saw both results');
  assert.equal(seen[1].type, 'stt_final');
  assert.equal(seen[1].text, 'hello');
  assert.ok(ws.sent.some((m) => m.type === 'stt_final'), 'and the client still got it');
});

test('a throwing onSttResult does not break delivery to the client', async () => {
  const ws = fakeWs();
  const sttService = fakeSttService();
  const av = attachRealtimeAV(ws, {
    sttService,
    ttsService: fakeTtsService(),
    sttConnectionId: 'hook-throw',
    onSttResult: () => { throw new Error('surface exploded'); },
  });
  await av.handleMessage({ type: 'stt_start' });
  const emit = sttService.lastStream.opts.onResult;

  assert.doesNotThrow(() => emit({ type: 'stt_final', text: 'hi' }));
  assert.ok(ws.sent.some((m) => m.type === 'stt_final'), 'the transcript still reached the client');
});

test('flush() drains in-flight audio but KEEPS the stream open', async () => {
  // stop_session needs a flush, not a teardown: using cleanup() there killed the
  // STT session for the rest of the connection.
  const ws = fakeWs();
  const sttService = fakeSttService();
  const av = attachRealtimeAV(ws, {
    sttService, ttsService: fakeTtsService(), sttConnectionId: 'flush-conn',
  });
  await av.handleMessage({ type: 'stt_start' });
  const stream = sttService.lastStream;

  await av.flush();
  assert.equal(stream.flushed, 1, 'audio was flushed');
  assert.equal(sttService.removed.length, 0, 'the session was NOT removed');

  av.handleBinary(Buffer.alloc(320));
  assert.equal(stream.fedAudio.length, 1, 'the stream still accepts audio afterwards');
});

test('stt_stop survives a finalize that rejects (e.g. "STT stream closed")', async () => {
  // The stream can be torn down while a finalize is in flight -- the shared
  // worker holds ONE live stream and the newest session wins. That rejection
  // must not escape the message handler and surface to the user as an error.
  const ws = fakeWs();
  const sttService = fakeSttService();
  sttService.createStreamingSession = (id, opts) => {
    const s = { opts, fedAudio: [], flushed: 0, feedAudio() {}, async flush() { throw new Error('STT stream closed'); } };
    sttService.lastStream = s;
    sttService.createdSessions.push(s);
    return s;
  };
  const av = attachRealtimeAV(ws, {
    sttService, ttsService: fakeTtsService(), sttConnectionId: 'reject-conn',
  });
  await av.handleMessage({ type: 'stt_start' });

  await assert.doesNotReject(() => av.handleMessage({ type: 'stt_stop' }));
  assert.ok(sttService.removed.includes('reject-conn'), 'the session is still cleaned up');
});

// --- stt_start must be IDEMPOTENT --------------------------------------------
// Observed in production logs: the client sends stt_start twice on a single
// live-assist session. The second call replaced the live streaming session,
// which killed the first one's in-flight finalize ("STT stream closed") and
// lost that transcript -- so STT looked alive while the agent got nothing.
// Re-asking for the SAME thing must be a no-op, not a teardown.

test('a duplicate stt_start with the same config does NOT recreate the session', async () => {
  const ws = fakeWs();
  const sttService = fakeSttService();
  const av = attachRealtimeAV(ws, {
    sttService, ttsService: fakeTtsService(), sttConnectionId: 'idem-conn',
  });

  await av.handleMessage({ type: 'stt_start', config: { language: 'en-US' } });
  await av.handleMessage({ type: 'stt_start', config: { language: 'en-US' } });

  assert.equal(sttService.createdSessions.length, 1, 'the live stream was reused, not replaced');
  assert.equal(ws.sent.filter((m) => m.type === 'stt_ready').length, 2,
    'the client is still acknowledged both times');
});

test('a duplicate stt_start does not drop audio already being streamed', async () => {
  const ws = fakeWs();
  const sttService = fakeSttService();
  const av = attachRealtimeAV(ws, {
    sttService, ttsService: fakeTtsService(), sttConnectionId: 'idem-audio',
  });
  await av.handleMessage({ type: 'stt_start' });
  const first = sttService.lastStream;
  av.handleBinary(Buffer.alloc(320));

  await av.handleMessage({ type: 'stt_start' });
  av.handleBinary(Buffer.alloc(320));

  assert.equal(sttService.lastStream, first, 'still the same stream object');
  assert.equal(first.fedAudio.length, 2, 'audio kept flowing across the duplicate start');
});

test('stt_start with a CHANGED config still restarts the session', async () => {
  const ws = fakeWs();
  const sttService = fakeSttService();
  const av = attachRealtimeAV(ws, {
    sttService, ttsService: fakeTtsService(), sttConnectionId: 'switch-conn',
  });
  await av.handleMessage({ type: 'stt_start', config: { language: 'en-US' } });
  await av.handleMessage({ type: 'stt_start', config: { language: 'es-ES' } });

  assert.equal(sttService.createdSessions.length, 2, 'a real config change must take effect');
  assert.equal(sttService.lastStream.opts.language, 'es-ES');
});

// --- AV messages must be processed IN ORDER ----------------------------------
// ws.on('message', async ...) does NOT serialize handlers, and the client's
// continuous-dictation loop sends stt_stop immediately followed by stt_start
// (useSTT.ts). stt_stop awaits the finalize; that await yields; stt_start then
// replaced the live session and killed the in-flight finalize -- losing the
// transcript for that turn, every turn. Ordering is the fix.

test('stt_stop fully completes before a following stt_start opens a new stream', async () => {
  const ws = fakeWs();
  const sttService = fakeSttService();
  const order = [];
  let releaseFlush;
  const flushGate = new Promise((r) => { releaseFlush = r; });

  sttService.createStreamingSession = (id, opts) => {
    const s = {
      opts, fedAudio: [], flushed: 0,
      feedAudio() {},
      async flush() { order.push('flush:start'); await flushGate; this.flushed++; order.push('flush:done'); },
    };
    order.push('create');
    sttService.lastStream = s;
    sttService.createdSessions.push(s);
    return s;
  };
  sttService.removeStreamingSession = (id) => { order.push('remove'); sttService.removed.push(id); };

  const av = attachRealtimeAV(ws, {
    sttService, ttsService: fakeTtsService(), sttConnectionId: 'order-conn',
  });
  await av.handleMessage({ type: 'stt_start' });
  order.length = 0;

  // Fire both the way the client does: back to back, without awaiting.
  const stopping = av.handleMessage({ type: 'stt_stop' });
  const starting = av.handleMessage({ type: 'stt_start' });
  releaseFlush();
  await Promise.all([stopping, starting]);

  assert.deepEqual(order, ['flush:start', 'flush:done', 'remove', 'create'],
    'the new stream must not be created until the previous finalize has landed');
});

// --- cleanup()/flush() must respect the SAME ordering as messages ------------
// Found in review. handleMessage queues work through avChain, but cleanup() and
// flush() are separate entry points called directly by the socket handlers. If
// the socket closes while an stt_start is still awaiting sttService.start(),
// cleanup() sees sttStream === null, does nothing, and the queued stt_start
// then registers a streaming session AFTER the connection is gone -- orphaned
// in STTService for the life of the process, and silent because safeSend
// no-ops on a closed socket.

test('cleanup() waits for an in-flight stt_start instead of orphaning its session', async () => {
  const ws = fakeWs();
  const sttService = fakeSttService();
  let releaseStart;
  const startGate = new Promise((r) => { releaseStart = r; });
  sttService.start = async () => { await startGate; sttService.isReady = true; };

  const av = attachRealtimeAV(ws, {
    sttService, ttsService: fakeTtsService(), sttConnectionId: 'orphan-conn',
  });

  const starting = av.handleMessage({ type: 'stt_start' });   // parks on start()
  const closing = av.cleanup();                               // socket closes meanwhile
  releaseStart();
  await Promise.all([starting, closing]);

  assert.equal(sttService.createdSessions.length, 1, 'the session was created');
  assert.deepEqual(sttService.removed, ['orphan-conn'],
    'and it MUST be torn down -- otherwise it leaks in STTService forever');
});

test('flush() waits for an in-flight stt_start so tail audio is not silently dropped', async () => {
  const ws = fakeWs();
  const sttService = fakeSttService();
  let releaseStart;
  const startGate = new Promise((r) => { releaseStart = r; });
  sttService.start = async () => { await startGate; sttService.isReady = true; };

  const av = attachRealtimeAV(ws, {
    sttService, ttsService: fakeTtsService(), sttConnectionId: 'flush-race',
  });

  const starting = av.handleMessage({ type: 'stt_start' });
  const flushing = av.flush();
  releaseStart();
  await Promise.all([starting, flushing]);

  assert.equal(sttService.lastStream.flushed, 1,
    'the tail must be finalized, not dropped because the stream did not exist yet');
});

test('a throwing AV handler does not escape handleMessage as an unhandled rejection', async () => {
  // The three socket call sites do `await av.handleMessage(msg)` without a
  // try/catch, so anything that escapes becomes a process-level
  // unhandledRejection -- which this server treats as fatal (index.js logs and
  // exits). A voice message failing must never take the dashboard down.
  const ws = fakeWs();
  const sttService = fakeSttService();
  sttService.start = async () => { throw new Error('worker exploded'); };
  const av = attachRealtimeAV(ws, {
    sttService, ttsService: fakeTtsService(), sttConnectionId: 'throw-conn',
  });
  await assert.doesNotReject(() => av.handleMessage({ type: 'stt_start' }));

  // And a throw from OUTSIDE any handler's own try/catch: an exploding
  // turnService getter, reached before check_turn's internal guard.
  const ws2 = fakeWs();
  const av2 = attachRealtimeAV(ws2, {
    sttService: fakeSttService(),
    ttsService: fakeTtsService(),
    turnService: { get isReady() { throw new Error('boom'); }, async score() { return {}; } },
    sttConnectionId: 'throw-conn-2',
  });
  await av2.handleMessage({ type: 'stt_start' });
  av2.handleBinary(Buffer.alloc(320));
  await assert.doesNotReject(() => av2.handleMessage({ type: 'check_turn', id: 1 }));
});

// A socket that CLOSES must stop its speech. Measured 2026-10-08: cleanup()
// closed STT only, and awaitWsDrain returns on a closed socket, so every queued
// segment of a closed socket's reply was still synthesized -- on the one kokoro
// worker the next reply waits for.
test('cleanup() aborts the speech a closed socket started', async () => {
  const segmentsStarted = [];
  let returned = 0;
  const ttsService = {
    isReady: true,
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine: 'kokoro', voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async *synthesizeStream(text) {
      segmentsStarted.push(text);
      try {
        for (let i = 0; i < 3; i++) {
          await new Promise((r) => setTimeout(r, 20));
          yield { audio: Buffer.alloc(480), sampleRate: 24000, text };
        }
      } finally {
        returned += 1;
      }
    },
  };
  const ws = fakeWs();
  const av = attachRealtimeAV(ws, {
    sttService: fakeSttService(), ttsService, sttConnectionId: 'test-conn-cleanup',
    ttsDeps: { profile: { event() {} } },
  });
  const text = `Cleanup probe ${Date.now()}. Second sentence here for a later piece. `
    + 'A third sentence that should never be synthesized once the socket is gone. '
    + 'And a fourth one, for good measure, that must stay unspoken.';
  await av.handleMessage({ type: 'tts_speak', text, ttsSessionId: 's-cleanup', messageId: 'm-cleanup' });
  await new Promise((r) => setTimeout(r, 30));
  ws.readyState = 3; // CLOSED
  await av.cleanup();
  const startedAtCleanup = segmentsStarted.length;
  assert.ok(startedAtCleanup >= 1, 'speech had started before the socket closed');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(segmentsStarted.length, startedAtCleanup, 'no segment starts after cleanup');
  assert.ok(returned >= 1, 'the in-flight segment stream was closed');
});
