/**
 * TTS pool STORM acceptance harness (Voice reliability Phase 0).
 *
 * Proves, deterministically and without spawning real kokoro workers, that
 * under a storm of overlapping requests the TTS pool:
 *   1. NEVER HANGS -- every synthesize()/synthesizeStream() call settles
 *      (resolves or rejects) within a bounded number of ticks, even when
 *      some workers never reply.
 *   2. STAYS LIVE under more concurrent requests than pool slots -- nothing
 *      is stranded, lost, or double-counted.
 *   3. Holds its RESPAWN CIRCUIT BREAKER under a storm of repeated crashes
 *      -- respawns stop after MAX_WORKER_RESPAWNS, the dead slot is
 *      excluded from routing, and both call shapes (synthesize and
 *      synthesizeStream) then fail fast and clearly instead of hanging or
 *      respawning forever.
 *   4. Applies BOUNDED SEND -- a real synthesizeStream() producer wired to
 *      the shipped awaitWsDrain() helper against a stalled fake client
 *      gates chunk delivery instead of blasting the whole stream through
 *      synchronously.
 *
 * All timing is driven by node:test's mock timers (apis: ['setTimeout']) so
 * the 30s watchdogs fire on a virtual clock -- no wall-clock sleeps, no
 * flakiness, CI-safe. Workers are plain EventEmitter stand-ins wired the
 * exact same way TTSService._spawnWorker() wires a real child_process
 * ('message' / 'error' / 'exit'), so the service code under test never
 * knows it isn't talking to a real fork()'d kokoro child.
 *
 * Honest limitation: this is entirely stub-driven. It proves the pool's own
 * concurrency, timeout, and circuit-breaker bookkeeping is sound under
 * scripted worker behavior -- it does not exercise real kokoro/ONNX, real
 * child_process fork() timing, or real OS process-kill latency.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';
import { awaitWsDrain, WS_BUFFER_LIMIT_BYTES } from '../scripts/dashboard/server/lib/ws-helpers.js';

// Real (unmocked) macrotask flush -- lets microtask chains and any
// setImmediate-scheduled work (e.g. a simulated child_process 'exit') settle,
// mirroring the tick() helper used in test/stt-model-language.test.js.
const tick = () => new Promise((resolve) => setImmediate(resolve));

// Matches _callOnce's default timeoutMs and synthesizeStream's inline
// watchdog delay in scripts/dashboard/server/lib/tts-service.js. Used as the
// single bound every storm test below drives the mock clock to.
const STORM_WATCHDOG_MS = 30_000;

// Mirrors MAX_WORKER_RESPAWNS in tts-service.js (not exported; hardcoded here
// the same way test/tts-respawn-circuit-breaker.test.js already does).
const MAX_WORKER_RESPAWNS = 3;

/**
 * Wrap a promise so its settlement can be observed without ever `await`ing
 * it directly -- awaiting an unsettled promise would hang the TEST itself if
 * a hang regression were reintroduced. Every "no hang" assertion below reads
 * `.settled` after a bounded number of ticks instead.
 */
function trackSettled(promise) {
  const state = { settled: false, ok: null, value: undefined, error: undefined };
  promise.then(
    (v) => { state.settled = true; state.ok = true; state.value = v; },
    (e) => { state.settled = true; state.ok = false; state.error = e; },
  );
  return state;
}

/** Fully drain a synthesizeStream() async generator into an array of chunks. */
async function drainStream(gen) {
  const chunks = [];
  while (true) {
    const { value, done } = await gen.next();
    if (done) break;
    chunks.push(value);
  }
  return chunks;
}

/**
 * A scripted worker "child process": an EventEmitter wired exactly the way
 * TTSService._spawnWorker() wires a real forked child (message/error/exit),
 * so _handleWorkerMessage/_handleWorkerError/_handleWorkerExit run
 * unmodified. Its send() replies synchronously for any text NOT in
 * `hangTexts` (simulating a healthy kokoro worker); for a text in
 * `hangTexts` it replies never (simulating a worker wedged inside native
 * ONNX generate()), leaving the caller to the service's own watchdogs.
 */
function makeScriptedEntry(svc, index, { hangTexts = new Set(), multiChunkCounts = new Map() } = {}) {
  const emitter = new EventEmitter();
  const sentLog = [];
  let killSignal = null;

  const worker = Object.assign(emitter, {
    send(msg) {
      sentLog.push(msg);
      if (hangTexts.has(msg.text)) return; // hung worker: never replies

      if (msg.type === 'synthesize' || msg.type === 'start') {
        emitter.emit('message', {
          id: msg.id,
          type: msg.type === 'start' ? 'started' : 'result',
          audio: new Uint8Array([1, 2, 3, 4]),
          sampleRate: 24000,
          duration_ms: 12,
          voice: 'af_heart',
          voices: ['af_heart'],
        });
        return;
      }

      if (msg.type === 'synthesizeStream') {
        const count = multiChunkCounts.get(msg.text) || 1;
        for (let i = 0; i < count; i++) {
          emitter.emit('message', {
            id: msg.id,
            type: 'chunk',
            audio: new Uint8Array([i, i]),
            sampleRate: 24000,
            sentenceIndex: i,
            text: msg.text,
            isFinal: i === count - 1,
          });
        }
        emitter.emit('message', { id: msg.id, type: 'streamEnd' });
      }
    },
    kill(signal) {
      killSignal = signal || 'SIGKILL';
      // A real fork()'d child's exit is reaped by the OS asynchronously. A
      // real (unmocked) setImmediate stands in for that so _handleWorkerExit
      // fires on a later real tick, same shape as production, independent of
      // whatever the mocked setTimeout clock is doing.
      setImmediate(() => emitter.emit('exit', null, killSignal));
    },
  });

  const entry = {
    worker,
    pending: new Map(),
    pendingCount: 0,
    started: true,
    sentLog,
    wasKilled: () => killSignal !== null,
  };

  worker.on('message', (msg) => svc._handleWorkerMessage(entry, msg));
  worker.on('error', (err) => svc._handleWorkerError(entry, index, err));
  worker.on('exit', (code, signal) => svc._handleWorkerExit(entry, index, code, signal));

  return entry;
}

/**
 * A worker whose IPC channel is already gone -- send() throws synchronously,
 * exactly like test/tts-respawn-circuit-breaker.test.js's fakeEntry(), used
 * to drive the circuit breaker without waiting out real timers.
 */
function makeCrashyEntry() {
  return {
    worker: {
      send() { throw new Error('channel closed'); },
      kill() { /* already dead */ },
    },
    pending: new Map(),
    pendingCount: 0,
    started: false,
  };
}

// ---------------------------------------------------------------------------
// Harness teeth: prove the "no hang" assertion style used below actually
// catches a hang before trusting it to grade the real storm tests.
// ---------------------------------------------------------------------------

test('harness has teeth (control/RED): a regressed, effectively-disabled watchdog leaves a hung request unsettled within the storm bound', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const svc = new TTSService();
  const entry = makeScriptedEntry(svc, 0, { hangTexts: new Set(['x']) });

  // Simulate what a regression looks like: someone widens or effectively
  // disables the watchdog by passing a huge timeoutMs into the exact same
  // seam _callOnce's own default argument uses. If this were ever the real
  // production default, the "real" storm tests below -- which only advance
  // the clock by STORM_WATCHDOG_MS -- would fail to observe settlement.
  const NO_EFFECTIVE_WATCHDOG_MS = 24 * 60 * 60 * 1000; // 24h
  const state = trackSettled(svc._callOnce(entry, { type: 'synthesize', text: 'x' }, NO_EFFECTIVE_WATCHDOG_MS));

  t.mock.timers.tick(STORM_WATCHDOG_MS); // the exact bound the real tests below use
  await tick();

  assert.equal(
    state.settled,
    false,
    'CONTROL: with an oversized/regressed timeout the request is still pending after the storm bound -- ' +
    'this is the RED case a hang-detecting harness must be able to observe',
  );
});

test('harness has teeth (real/GREEN): the shipped 30s watchdog settles the same hung request within the same storm bound', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const svc = new TTSService();
  const entry = makeScriptedEntry(svc, 0, { hangTexts: new Set(['x']) });

  // Same hung worker, same request text, this time letting _callOnce use its
  // real shipped default (30s) instead of the control's oversized value.
  const state = trackSettled(svc._callOnce(entry, { type: 'synthesize', text: 'x' }));

  t.mock.timers.tick(STORM_WATCHDOG_MS);
  await tick();

  assert.equal(state.settled, true, 'GREEN: the real watchdog settles the same hung request within the same bound');
  assert.equal(state.ok, false);
  assert.match(state.error.message, /unresponsive after 30000ms/);
  assert.equal(entry.wasKilled(), true, 'the real watchdog must SIGKILL the hung worker');
});

// ---------------------------------------------------------------------------
// Invariant 1: NO HANG under a storm of overlapping requests.
// N = 16 (10 synthesize + 6 synthesizeStream), 2 of which hang -- one of
// each call shape, so both watchdog code paths (the _callOnce timer used by
// synthesize, and synthesizeStream's own inline timer) are exercised in the
// same storm. Bound: one 30s mock-clock tick + up to 5 real macrotask
// flushes for exit/respawn propagation.
// ---------------------------------------------------------------------------

const HANG_SYN = 'HANG-SYN';
const HANG_STREAM = 'HANG-STREAM';

test('NO HANG: a storm of 16 overlapping synthesize + synthesizeStream calls all settle -- including two that hang -- within the watchdog bound', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const svc = new TTSService();
  svc._ready = true;

  const hangTexts = new Set([HANG_SYN, HANG_STREAM]);
  let respawnCount = 0;
  svc._spawnWorker = (index) => { respawnCount++; return makeScriptedEntry(svc, index, { hangTexts }); };

  const POOL_SIZE = 2;
  svc._workers = Array.from({ length: POOL_SIZE }, (_, i) => makeScriptedEntry(svc, i, { hangTexts }));

  const synthTexts = ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', HANG_SYN];
  const streamTexts = ['t0', 't1', 't2', 't3', 't4', HANG_STREAM];
  assert.equal(synthTexts.length + streamTexts.length, 16);

  // Dispatch the whole storm synchronously (each call/drain reaches its
  // first await inside the same synchronous turn), exactly like real
  // concurrent WS/REST callers arriving back-to-back.
  const synthStates = synthTexts.map((text) => trackSettled(svc.synthesize(text)));
  const streamStates = streamTexts.map((text) => trackSettled(drainStream(svc.synthesizeStream(text))));
  const allStates = [...synthStates, ...streamStates];

  await tick(); // flush every synchronously-resolved fast request's .then()

  const hangSynState = synthStates[synthTexts.indexOf(HANG_SYN)];
  const hangStreamState = streamStates[streamTexts.indexOf(HANG_STREAM)];
  assert.equal(hangSynState.settled, false, 'the hung synthesize() call is still pending before its watchdog fires');
  assert.equal(hangStreamState.settled, false, 'the hung synthesizeStream() call is still pending before its watchdog fires');

  const fastStates = allStates.filter((s) => s !== hangSynState && s !== hangStreamState);
  assert.ok(
    fastStates.every((s) => s.settled && s.ok),
    'every non-hung request in the storm already resolved -- the two hangs did not block the rest of the pool',
  );

  // Drive the real 30s watchdogs -- a single bounded clock advance, not a
  // wall-clock wait -- then give respawn/exit propagation a few real ticks.
  t.mock.timers.tick(STORM_WATCHDOG_MS);
  for (let i = 0; i < 5 && !(hangSynState.settled && hangStreamState.settled); i++) await tick();

  assert.equal(hangSynState.settled, true, 'synthesize() watchdog must settle its caller, not hang it');
  assert.equal(hangSynState.ok, false);
  assert.match(hangSynState.error.message, /unresponsive after 30000ms/);

  assert.equal(hangStreamState.settled, true, 'synthesizeStream() watchdog must settle its caller, not hang it');
  assert.equal(hangStreamState.ok, false);
  assert.match(hangStreamState.error.message, /unresponsive after 30s|timeout/i);

  assert.ok(
    allStates.every((s) => s.settled),
    'NO HANG: every one of the 16 overlapping requests settled -- none left pending forever',
  );

  // Watchdog behavior proper: both hung workers were killed and respawned,
  // and a single crash per slot must not trip the circuit breaker.
  assert.equal(respawnCount, 2, 'both hung slots must have been respawned exactly once');
  assert.ok(svc._workers.every((w) => !w.dead), 'a lone crash per slot must not trip the circuit breaker');
});

// ---------------------------------------------------------------------------
// Invariant 2: pool liveness under a storm with more concurrent requests
// than worker slots. N = 10 against a 2-worker pool, none of which hang.
// ---------------------------------------------------------------------------

test('POOL LIVENESS under storm: 10 concurrent requests against a 2-worker pool are all serviced -- none stranded or lost', async () => {
  const svc = new TTSService();
  svc._ready = true;
  const POOL_SIZE = 2;
  svc._workers = Array.from({ length: POOL_SIZE }, (_, i) => makeScriptedEntry(svc, i));

  const N = 10;
  const specs = Array.from({ length: N }, (_, i) => (
    i % 2 === 0 ? { kind: 'synth', text: `s${i}` } : { kind: 'stream', text: `t${i}` }
  ));
  const states = specs.map((spec) => (
    spec.kind === 'synth'
      ? trackSettled(svc.synthesize(spec.text))
      : trackSettled(drainStream(svc.synthesizeStream(spec.text)))
  ));

  for (let i = 0; i < 5 && !states.every((s) => s.settled); i++) await tick();

  assert.ok(
    states.every((s) => s.settled && s.ok),
    `all ${N} requests must be serviced: ${states.filter((s) => !s.settled).length} still pending, ` +
    `${states.filter((s) => s.settled && !s.ok).length} errored`,
  );

  const totalDispatched = svc._workers.reduce((n, w) => n + w.sentLog.length, 0);
  assert.equal(totalDispatched, N, 'every request must actually have been dispatched to some worker -- none silently dropped');

  for (const w of svc._workers) {
    assert.equal(w.pending.size, 0, 'no leaked pending-call entries after the storm drains');
    assert.equal(w.pendingCount, 0, 'no leaked pendingCount after the storm drains (least-busy bookkeeping stays correct)');
  }
});

// ---------------------------------------------------------------------------
// Invariant 3: circuit breaker holds under a storm of repeated crashes on
// BOTH pool slots. Each slot is crashed 10 times (well past
// MAX_WORKER_RESPAWNS=3) within the breaker's window; respawns must stop and
// both slots must end up dead. A follow-up storm of overlapping synthesize +
// synthesizeStream calls fired at the exhausted pool must then fail fast and
// clearly -- not hang, not trigger another respawn attempt.
// ---------------------------------------------------------------------------

test('CIRCUIT BREAKER under storm: repeated crashes on both slots trip the breaker; an exhausted pool fails fast for both call shapes', async () => {
  const svc = new TTSService();
  svc._ready = true;

  let spawnCount = 0;
  svc._spawnWorker = (index) => { spawnCount++; return makeCrashyEntry(index); };

  let entry0 = makeCrashyEntry(0);
  let entry1 = makeCrashyEntry(1);
  svc._workers = [entry0, entry1];

  // Storm of crashes on both slots, well within the breaker's 60s window
  // (Date.now() calls within the same synchronous loop all land in the same
  // window bucket, same technique as test/tts-respawn-circuit-breaker.test.js).
  for (let i = 0; i < 10; i++) {
    svc._handleWorkerExit(entry0, 0, 1, null);
    entry0 = svc._workers[0];
    svc._handleWorkerExit(entry1, 1, 1, null);
    entry1 = svc._workers[1];
  }

  assert.ok(
    spawnCount > 0 && spawnCount <= 2 * MAX_WORKER_RESPAWNS,
    `respawn attempts must be capped at 2 slots * MAX_WORKER_RESPAWNS (<=${2 * MAX_WORKER_RESPAWNS}), got ${spawnCount}`,
  );
  assert.equal(svc._workers[0].dead, true, 'slot 0 must be marked dead once its breaker trips');
  assert.equal(svc._workers[1].dead, true, 'slot 1 must be marked dead once its breaker trips');

  // Pool fully exhausted: fire an overlapping storm of both call shapes and
  // assert every one fails CLEANLY and immediately -- no hang, no further
  // respawn attempts (spawnCount must not grow from here on).
  const spawnCountAfterBreaker = spawnCount;

  const results = await Promise.all([
    svc.synthesize('a').then(() => ({ ok: true }), (e) => ({ ok: false, e })),
    svc.synthesize('b').then(() => ({ ok: true }), (e) => ({ ok: false, e })),
    (async () => {
      try { await drainStream(svc.synthesizeStream('c')); return { ok: true }; }
      catch (e) { return { ok: false, e }; }
    })(),
    (async () => {
      try { await drainStream(svc.synthesizeStream('d')); return { ok: true }; }
      catch (e) { return { ok: false, e }; }
    })(),
  ]);

  for (const r of results) {
    assert.equal(r.ok, false, 'every call against an exhausted pool must fail, not silently succeed');
    assert.match(r.e.message, /circuit breaker|exhausted/i, 'the failure must be a clear, surfaced error -- not a generic/timeout-shaped one');
  }

  assert.equal(spawnCount, spawnCountAfterBreaker, 'an exhausted pool must not attempt any further respawns');
});

// ---------------------------------------------------------------------------
// Invariant 4: bounded send / backpressure.
//
// tts-service.js itself never touches a WebSocket -- that wiring lives in
// scripts/dashboard/server/routes/realtime/chat-tts-handlers.js, which pairs
// a real synthesizeStream() loop with the shared awaitWsDrain() helper (see
// test/ws-backpressure.test.js for that helper's own unit coverage). Rather
// than duplicate either implementation, this test wires the REAL
// synthesizeStream() producer straight into the REAL, imported
// awaitWsDrain() helper against a fake stalled ws -- the same pattern the
// handler uses -- and proves a stalled client gates delivery instead of
// receiving the whole stream synchronously.
// ---------------------------------------------------------------------------

test('BOUNDED SEND: a stalled client (high bufferedAmount) gates chunk delivery via awaitWsDrain instead of receiving the whole stream synchronously', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const svc = new TTSService();
  svc._ready = true;
  svc._workers = [makeScriptedEntry(svc, 0, { multiChunkCounts: new Map([['MULTI', 5]]) })];

  const OPEN = 1;
  const ws = { bufferedAmount: 10 * WS_BUFFER_LIMIT_BYTES, readyState: OPEN };
  const delivered = [];
  let consumeDone = false;

  (async () => {
    for await (const chunk of svc.synthesizeStream('MULTI')) {
      delivered.push(chunk);
      // Same pattern chat-tts-handlers.js uses: await drain before producing/
      // sending the next chunk instead of blasting the whole stream through.
      await awaitWsDrain(ws, { threshold: WS_BUFFER_LIMIT_BYTES, intervalMs: 25 });
    }
  })().then(() => { consumeDone = true; });

  await tick();
  assert.equal(
    delivered.length,
    1,
    'only the first chunk should be delivered before the stalled client drains -- ' +
    'the underlying stream already has all 5 chunks queued, so without backpressure gating all 5 would land here',
  );

  // Client stays stalled across a couple of drain-poll intervals: still gated.
  t.mock.timers.tick(25);
  await tick();
  t.mock.timers.tick(25);
  await tick();
  assert.equal(delivered.length, 1, 'a client that never drains must not receive further chunks');

  // Client catches up: delivery must resume.
  ws.bufferedAmount = 0;
  t.mock.timers.tick(25);
  await tick();
  assert.ok(delivered.length > 1, 'once the client drains, delivery must resume');

  for (let i = 0; i < 10 && !consumeDone; i++) { t.mock.timers.tick(25); await tick(); }
  assert.equal(consumeDone, true, 'the consumer must finish once the client keeps draining -- no hang');
  assert.equal(delivered.length, 5, 'all 5 chunks must eventually be delivered');
});
