import test from 'node:test';
import assert from 'node:assert/strict';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';

// Mirrors the fakeEntry() seam used by tts-callonce-timeout.test.js: a
// child_process.ChildProcess surface stubbed out so no real kokoro worker
// is spawned. send() throws synchronously to simulate a child whose IPC
// channel is already gone because it crashed immediately on start -- this
// makes the _callOnce() the respawn path issues reject instantly instead of
// waiting out its 30s watchdog, so the test stays fast.
function fakeEntry() {
  let killed = false;
  return {
    worker: {
      send() { throw new Error('channel closed'); },
      kill() { killed = true; },
    },
    pending: new Map(),
    pendingCount: 0,
    started: false,
    wasKilled: () => killed,
  };
}

test('respawn circuit breaker caps repeated immediate-crash respawns and stops looping', async () => {
  const svc = new TTSService();

  let spawnCount = 0;
  // Stand in for the real _spawnWorker (which would fork() a real kokoro
  // child and reload an ~80MB model). Every "spawned" worker is itself
  // broken -- its send() throws, so the respawn-restart _callOnce inside
  // _handleWorkerExit rejects immediately, simulating a runtime that is
  // persistently broken (e.g. a bad ONNX binding) rather than a one-off
  // crash.
  svc._spawnWorker = () => {
    spawnCount++;
    return fakeEntry();
  };

  let entry = fakeEntry();
  svc._workers = [entry];

  // Fire many consecutive "exit" events for slot 0, well within the breaker's
  // time window (no real delay -- Date.now() calls inside the same tick all
  // land in the same window bucket).
  for (let i = 0; i < 10; i++) {
    svc._handleWorkerExit(entry, 0, 1, null);
    entry = svc._workers[0];
  }

  // Respawn must be capped, not attempted forever.
  assert.ok(
    spawnCount > 0 && spawnCount <= 3,
    `expected respawn attempts capped at MAX_WORKER_RESPAWNS (<=3), got ${spawnCount}`,
  );

  // The failure must be surfaced, not silently swallowed: the slot is marked
  // dead and routing a new call to the pool fails fast with a clear error
  // instead of hanging or silently sending to a broken worker.
  assert.equal(svc._workers[0].dead, true, 'slot should be marked dead once the breaker trips');
  assert.throws(
    () => svc._pickWorker(),
    /circuit breaker/i,
    'picking a worker after the breaker trips must fail fast with a clear error',
  );
});

test('an occasional single crash still respawns normally (breaker does not trip)', async () => {
  const svc = new TTSService();

  let spawnCount = 0;
  svc._spawnWorker = () => {
    spawnCount++;
    return fakeEntry();
  };

  const entry = fakeEntry();
  svc._workers = [entry];

  svc._handleWorkerExit(entry, 0, 1, null);

  assert.equal(spawnCount, 1, 'a single crash should respawn once');
  assert.ok(!svc._workers[0].dead, 'slot must not be marked dead after only one crash');
  // Pool still has a live worker, so picking must succeed.
  assert.doesNotThrow(() => svc._pickWorker());
});
