import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { STTService, REQUEST_TIMEOUT_MS, MODEL_LOAD_TIMEOUT_MS } from '../scripts/dashboard/server/lib/stt-service.js';

const tick = () => new Promise((r) => setImmediate(r));

/** Poll until predicate() is true or give up (avoids racing async recovery chains). */
async function waitUntil(predicate, { tries = 200 } = {}) {
  for (let i = 0; i < tries; i++) {
    if (predicate()) return;
    await tick();
  }
  throw new Error('condition not met in time');
}

/** A minimal fake child_process-like object good enough for start()'s needs. */
function makeFakeProc() {
  const proc = new EventEmitter();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  const stdin = new EventEmitter();
  stdin.writable = true;
  stdin.write = () => {};
  proc.stdin = stdin;
  proc.kill = (sig) => { proc.killedWith = sig; };
  return proc;
}

// --- F4: a hung transcribe must not permanently wedge the service ---

test('a transcribe that never responds kills and respawns the worker, then a subsequent transcribe succeeds', async () => {
  const svc = new STTService();
  svc._model = 'base';
  svc._ready = true;
  svc._requestTimeoutMs = 20; // fast for test; production default is REQUEST_TIMEOUT_MS

  const proc1 = { kill: (sig) => { proc1.killedWith = sig; } };
  svc._proc = proc1;

  // The worker is wedged: it accepts the request but never answers.
  svc._send = () => {};

  let startCalls = 0;
  const proc2 = { kill: () => {} };
  svc.start = async (model) => {
    startCalls++;
    svc._model = model;
    svc._ready = true;
    svc._proc = proc2;
  };

  await assert.rejects(
    () => svc.transcribe(Buffer.alloc(10), 5),
    /timeout/i,
    'the caller must be rejected, not hang forever',
  );

  assert.equal(proc1.killedWith, 'SIGKILL', 'the hung worker process must be SIGKILLed');

  await waitUntil(() => startCalls === 1);
  assert.equal(svc._ready, true, 'the service must be ready again after respawn');
  assert.equal(svc._proc, proc2, 'the respawned process must replace the killed one');

  // A subsequent transcribe against the fresh worker must succeed.
  svc._send = (obj) => {
    setImmediate(() => svc._handleLine(JSON.stringify({ id: obj.id, text: 'hello', duration_ms: 5 })));
  };
  const result = await svc.transcribe(Buffer.alloc(10), 5);
  assert.equal(result.text, 'hello');
});

test('a hung transcribe rejects other in-flight requests on the same wedged worker', async () => {
  const svc = new STTService();
  svc._model = 'base';
  svc._ready = true;
  svc._requestTimeoutMs = 20;
  svc._proc = { kill: () => {} };
  svc._send = () => {}; // never answers anything
  svc.start = async (model) => { svc._model = model; svc._ready = true; svc._proc = { kill: () => {} }; };

  // Fire two requests; only the first one's timer will actually elapse first,
  // but both must end up rejected once the worker is killed.
  const p1 = svc.transcribe(Buffer.alloc(10), 5);
  const p2 = svc.transcribe(Buffer.alloc(10), 5);

  await assert.rejects(() => p1, /timeout/i);
  await assert.rejects(() => p2, /./);
});

// --- F12: first model load/download must use a separate, generous timeout ---

test('start() waits for readiness using the generous load timeout, not the transcribe watchdog', async () => {
  const svc = new STTService();
  svc._resolvePythonBin = async () => 'python3';
  svc._requestTimeoutMs = 20;   // tiny -- proves the ready-wait does NOT reuse this
  svc._loadTimeoutMs = 150;     // still generous relative to _requestTimeoutMs, fast for test

  const waitCalls = [];
  const realWaitForMessage = svc._waitForMessage.bind(svc);
  svc._waitForMessage = (predicate, timeoutMs) => {
    waitCalls.push(timeoutMs);
    return realWaitForMessage(predicate, timeoutMs);
  };

  let proc;
  svc._spawnFn = () => { proc = makeFakeProc(); return proc; };

  const startPromise = svc.start('base');

  await tick();
  proc.stdout.write(JSON.stringify({ status: 'started' }) + '\n');
  await tick();

  // Simulate a model load that takes longer than _requestTimeoutMs (20ms) but
  // well within _loadTimeoutMs (150ms) -- e.g. a slow first-time download.
  await new Promise((r) => setTimeout(r, 60));
  proc.stdout.write(JSON.stringify({ status: 'ready', model: 'base', device: 'cpu' }) + '\n');

  await startPromise; // must resolve, not be killed/rejected at the 20ms mark

  assert.equal(svc._ready, true);
  assert.equal(waitCalls[1], svc._loadTimeoutMs, 'the ready-wait must be governed by the load timeout');
  assert.notEqual(waitCalls[1], svc._requestTimeoutMs, 'the ready-wait must NOT reuse the transcribe watchdog value');
});

test('the load timeout default is a distinct, generous constant -- not the transcribe watchdog', () => {
  assert.notEqual(MODEL_LOAD_TIMEOUT_MS, REQUEST_TIMEOUT_MS);
  assert.ok(
    MODEL_LOAD_TIMEOUT_MS >= REQUEST_TIMEOUT_MS * 4,
    `MODEL_LOAD_TIMEOUT_MS (${MODEL_LOAD_TIMEOUT_MS}) should be generously larger than REQUEST_TIMEOUT_MS (${REQUEST_TIMEOUT_MS})`,
  );
});

test('start() resolves fast on the already-cached fast path (unchanged behavior)', async () => {
  const svc = new STTService();
  svc._resolvePythonBin = async () => 'python3';

  let proc;
  svc._spawnFn = () => { proc = makeFakeProc(); return proc; };

  const startPromise = svc.start('base');
  await tick();
  proc.stdout.write(JSON.stringify({ status: 'started' }) + '\n');
  await tick();
  proc.stdout.write(JSON.stringify({ status: 'ready', model: 'base', device: 'cpu' }) + '\n');

  await startPromise;
  assert.equal(svc._ready, true);
  assert.equal(svc._model, 'base');
  assert.equal(svc._device, 'cpu');
});
