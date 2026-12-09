/**
 * TTS start GATE + IDLE UNLOAD acceptance tests.
 *
 * A warm kokoro worker holds ~700MB RSS for as long as it lives, whether or
 * not anyone is listening, and until now nothing ever released it: the pool
 * started on the first request and stayed up until the process died. These
 * tests pin the two seams that fix that, both of which live in TTSService and
 * neither of which may read config itself (the caller injects the answer, so
 * this module stays unit-testable without a data root):
 *   1. GATE -- `isAllowed()` returning false refuses start() and forks NOTHING.
 *   2. IDLE UNLOAD -- `idleMs` releases the pool after a quiet period, and a
 *      release is NON-TERMINAL: a later start() gets a fresh working pool.
 * Plus the race between them: a release landing during a cold start (which can
 * take tens of seconds) must not be overwritten by that start's `_ready = true`.
 *
 * Workers are EventEmitter stand-ins wired exactly the way
 * TTSService._spawnWorker() wires a real forked child, the same harness shape
 * as test/tts-storm.test.js -- no child_process, no kokoro, no ONNX.
 *
 * Honest limitation: entirely stub-driven. It proves the service's own gate,
 * teardown and idle bookkeeping; it does not prove that real RSS drops when a
 * real kokoro child is SIGKILLed.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';

/** Real macrotask flush (the idle tests run on REAL timers, no mock clock). */
const tick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A scripted worker "child process". Replies synchronously to start/synthesize
 * unless `deferStart` is set, in which case the 'started' reply is parked until
 * the test fires `releaseStart()` -- that is what lets a test place another
 * call (release()) inside the window a real cold load leaves open.
 */
function makeFakeEntry(svc, index, { deferStart = false } = {}) {
  const emitter = new EventEmitter();
  const parkedStarts = [];
  let killSignal = null;

  const worker = Object.assign(emitter, {
    send(msg) {
      const reply = () => emitter.emit('message', {
        id: msg.id,
        type: msg.type === 'start' ? 'started' : 'result',
        audio: new Uint8Array([1, 2, 3, 4]),
        sampleRate: 24000,
        duration_ms: 12,
        voice: 'af_heart',
        voices: ['af_heart'],
      });
      if (msg.type === 'start' && deferStart) { parkedStarts.push(reply); return; }
      reply();
    },
    kill(signal) {
      killSignal = signal || 'SIGKILL';
      // A real fork()'d child is reaped asynchronously by the OS.
      setImmediate(() => emitter.emit('exit', null, killSignal));
    },
  });

  const entry = {
    worker,
    pending: new Map(),
    pendingCount: 0,
    started: false,
    wasKilled: () => killSignal !== null,
    /** Deliver a parked 'started' reply, synchronously. */
    releaseStart: () => { const reply = parkedStarts.shift(); if (reply) reply(); },
  };

  worker.on('message', (msg) => svc._handleWorkerMessage(entry, msg));
  worker.on('error', (err) => svc._handleWorkerError(entry, index, err));
  worker.on('exit', (code, signal) => svc._handleWorkerExit(entry, index, code, signal));

  return entry;
}

/** Stub _spawnWorker and count forks, so "started nothing" is observable. */
function stubSpawn(svc, opts = {}) {
  const spawned = [];
  svc._spawnWorker = (index) => {
    const entry = makeFakeEntry(svc, index, opts);
    spawned.push(entry);
    return entry;
  };
  return spawned;
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

test('GATE: a refused start() rejects naming the setting and forks NO worker at all', async () => {
  const svc = new TTSService({ isAllowed: () => false });
  const spawned = stubSpawn(svc);

  await assert.rejects(
    () => svc.start(),
    /disabled in Voice settings/,
    'a refused start must name the setting the user has to change, not fail generically',
  );

  assert.equal(
    spawned.length,
    0,
    'the gate must sit BEFORE the fork loop -- refusing after spawning would pay the ' +
    'whole 723MB the gate exists to avoid and then tear it down',
  );
  assert.equal(svc.isReady, false);
});

test('GATE: an allowing gate lets the pool start normally', async () => {
  const svc = new TTSService({ isAllowed: () => true });
  const spawned = stubSpawn(svc);

  await svc.start();

  assert.equal(svc.isReady, true);
  assert.equal(spawned.length, 1, 'the default pool is one warm worker');
});

test('GATE: with no gate injected the pool starts (back-compat for every existing caller)', async () => {
  const svc = new TTSService();
  const spawned = stubSpawn(svc);

  await svc.start();

  assert.equal(svc.isReady, true, 'an absent gate must mean "always allowed"');
  assert.equal(spawned.length, 1);
});

// ---------------------------------------------------------------------------
// release() is the NON-terminal teardown
// ---------------------------------------------------------------------------

test('RELEASE: kills the workers, clears ready, and a LATER start() gets a fresh working pool', async () => {
  const svc = new TTSService();
  const spawned = stubSpawn(svc);

  await svc.start();
  const firstPool = spawned.slice();
  assert.equal(firstPool.length, 1);

  svc.release('test');

  assert.equal(svc.isReady, false, 'a released pool must not report ready');
  assert.equal(svc._workers.length, 0, 'a released pool must hold no worker entries');
  assert.ok(firstPool.every((w) => w.wasKilled()), 'every worker of the released pool must be killed');
  await tick(); // let the simulated child exits land

  // The whole point of release() being separate from shutdown(): shutdown sets
  // the permanent _shutdown flag, which disables respawn forever.
  await svc.start();
  assert.equal(svc.isReady, true, 'release() must not be terminal -- a later start must work');
  assert.equal(spawned.length, 2, 'the later start must fork a genuinely fresh worker');
  assert.equal(svc._shutdown, false, 'release() must never set the permanent shutdown flag');

  // And a real synthesis works on the fresh pool.
  const out = await svc.synthesize('hello');
  assert.equal(out.sampleRate, 24000);
});

test('SHUTDOWN: is terminal -- a later start() rejects and forks nothing', async () => {
  // The dashboard shuts this service down several seconds before it stops
  // accepting sockets, and `tts_speak` now starts a cold pool by itself. A fork
  // in that window would outlive the parent on Windows and orphan ~723MB.
  const svc = new TTSService();
  const spawned = stubSpawn(svc);

  await svc.start();
  svc.shutdown();
  const forkedBeforeShutdown = spawned.length;

  await assert.rejects(
    () => svc.start(),
    /shut down/,
    'a start after shutdown must be refused, not silently forked',
  );
  assert.equal(spawned.length, forkedBeforeShutdown, 'no worker may be forked after shutdown');
  assert.equal(svc.isReady, false);
});

test('RELEASE: idempotent -- releasing a pool that was never started does nothing', () => {
  const svc = new TTSService();
  svc.release('never started');
  assert.equal(svc.isReady, false);
  assert.equal(svc._workers.length, 0);
});

// ---------------------------------------------------------------------------
// Idle unload (REAL timers -- an unref'd timer's behaviour is the thing tested)
// ---------------------------------------------------------------------------

test('IDLE: a pool nobody has used for idleMs is released', async () => {
  const svc = new TTSService({ idleMs: 20 });
  stubSpawn(svc);

  await svc.start();
  await svc.synthesize('hi'); // arms the idle timer via _pickWorker
  assert.equal(svc.isReady, true, 'the pool is up immediately after a request');

  await sleep(60);

  assert.equal(svc.isReady, false, 'the idle timer must have released the pool');
  assert.equal(svc._workers.length, 0, 'an idle release must drop the workers, not just the flag');
});

test('IDLE: a pool that was WARMED but never used is released too', async () => {
  // The dominant real case, and the one an "arm on first request" timer misses
  // entirely: every chat surface sends tts_start the moment it connects, so
  // opening a tab warms the pool. With auto-play off nobody then speaks, so no
  // synthesis ever arms the timer and the 723MB stays resident for the life of
  // the process -- which is the exact cost this feature exists to remove.
  const svc = new TTSService({ idleMs: 20 });
  stubSpawn(svc);

  await svc.start();
  assert.equal(svc.isReady, true);

  await sleep(60);   // no synthesize() at all

  assert.equal(svc.isReady, false, 'a warm-but-unused pool must still be released');
  assert.equal(svc._workers.length, 0, 'and its workers must be gone, not just the flag');
});

test('IDLE: idleMs 0 (the default) never unloads', async () => {
  const svc = new TTSService();
  stubSpawn(svc);

  await svc.start();
  await svc.synthesize('hi');
  await sleep(60);

  assert.equal(svc.isReady, true, 'without an idle budget the pool must stay warm forever, as before');
});

// ---------------------------------------------------------------------------
// The race: a release landing inside a cold start
// ---------------------------------------------------------------------------

test('GENERATION GUARD: a release during an in-flight start must not be overwritten by that start', async () => {
  const svc = new TTSService();
  const spawned = stubSpawn(svc, { deferStart: true });

  const startPromise = svc.start();
  await tick();
  assert.equal(spawned.length, 1);
  assert.equal(svc.isReady, false, 'the start is still parked on the worker load');

  // Deliver the worker's 'started' reply and, in the SAME synchronous turn,
  // release the pool -- i.e. land the release in the window between the load
  // finishing and _doStart resuming. That is exactly the shape of a user
  // toggling TTS off during a cold load.
  spawned[0].releaseStart();
  svc.release('toggled off mid-start');

  // It must REJECT, not resolve quietly. Every caller treats a resolved start()
  // as "the pool is ready" and uses it immediately: the REST voices route would
  // answer 200 with a stale list, and a chat surface would surface this as a
  // synthesis failure two attempts later rather than naming what happened.
  await assert.rejects(
    () => startPromise,
    /superseded by a release/,
    'a superseded start must tell its caller, not resolve over an empty pool',
  );

  assert.equal(
    svc.isReady,
    false,
    'the superseded start must not flip a released pool back to ready -- ' +
    'the workers it warmed are already dead',
  );
  assert.equal(svc._workers.length, 0, 'no worker entry may survive the superseded start');
});
