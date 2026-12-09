import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { STTService } from '../scripts/dashboard/server/lib/stt-service.js';

const tick = () => new Promise((r) => setImmediate(r));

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

// --- F7: language threading through STTService ---

test('transcribe() forwards an explicit language to the worker payload', async () => {
  const svc = new STTService();
  svc._model = 'base';
  svc._ready = true;
  svc._proc = { stdin: { writable: true } };

  let sentPayload;
  svc._send = (obj) => {
    sentPayload = obj;
    setImmediate(() => svc._handleLine(JSON.stringify({ id: obj.id, text: 'hola', duration_ms: 5 })));
  };

  await svc.transcribe(Buffer.alloc(10), 5, 'es');
  assert.equal(sentPayload.language, 'es', 'the requested language must reach the worker payload');
});

test('transcribe() omits language from the worker payload when none is given', async () => {
  const svc = new STTService();
  svc._model = 'base';
  svc._ready = true;
  svc._proc = { stdin: { writable: true } };

  let sentPayload;
  svc._send = (obj) => {
    sentPayload = obj;
    setImmediate(() => svc._handleLine(JSON.stringify({ id: obj.id, text: 'hi', duration_ms: 5 })));
  };

  await svc.transcribe(Buffer.alloc(10), 5);
  assert.equal('language' in sentPayload, false, 'no language key sent -- the worker keeps its own en default, backward-compatible with older clients');
});

test('createStreamingSession threads its configured language into every transcribe() request', async () => {
  const svc = new STTService();
  svc._model = 'base';
  svc._ready = true;
  svc._proc = { stdin: { writable: true } };

  const seen = [];
  svc._send = (obj) => {
    seen.push(obj);
    setImmediate(() => svc._handleLine(JSON.stringify({ id: obj.id, text: 't', duration_ms: 1 })));
  };

  const results = [];
  const session = svc.createStreamingSession('conn-1', {
    onResult: (r) => results.push(r),
    language: 'es',
  });

  // 8000 samples == MIN_AUDIO_SAMPLES (16kHz * 0.5s), 2 bytes/sample.
  session.feedAudio(Buffer.alloc(16000));
  await session.flush();

  assert.equal(seen.length, 1);
  assert.equal(seen[0].language, 'es', 'the streaming session must forward its configured language on every transcribe request');
});

test('createStreamingSession without a language leaves transcribe() requests language-less', async () => {
  const svc = new STTService();
  svc._model = 'base';
  svc._ready = true;
  svc._proc = { stdin: { writable: true } };

  const seen = [];
  svc._send = (obj) => {
    seen.push(obj);
    setImmediate(() => svc._handleLine(JSON.stringify({ id: obj.id, text: 't', duration_ms: 1 })));
  };

  const session = svc.createStreamingSession('conn-2', { onResult: () => {} });
  session.feedAudio(Buffer.alloc(16000));
  await session.flush();

  assert.equal(seen.length, 1);
  assert.equal('language' in seen[0], false, 'no language configured on the session -- none forced onto the worker payload');
});

// --- F5b regression: the _shutdown() SIGTERM timer must not target a
// freshly-respawned proc (restart race). Uses node:test's built-in timer
// mocking so the 2s delay is exercised deterministically without a real wait.

test("_shutdown's stale SIGTERM timer must not kill a freshly-respawned proc", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const svc = new STTService();
  svc._resolvePythonBin = async () => 'python3';

  const procs = [];
  svc._spawnFn = () => {
    const p = makeFakeProc();
    procs.push(p);
    return p;
  };

  // Start #1 (model A) -- fully ready.
  const start1 = svc.start('base');
  await tick();
  procs[0].stdout.write(JSON.stringify({ status: 'started' }) + '\n');
  await tick();
  procs[0].stdout.write(JSON.stringify({ status: 'ready', model: 'base', device: 'cpu' }) + '\n');
  await start1;
  assert.equal(svc._proc, procs[0]);

  // Start #2 (model B) -- triggers _shutdown() on procs[0], arming a 2s SIGTERM
  // timer against whatever this._proc is when it fires. procs[0] never emits
  // 'exit' here (simulating an unresponsive/slow shutdown), so that timer is
  // still pending when procs[1] becomes the current worker.
  const start2 = svc.start('small');
  await tick();
  procs[1].stdout.write(JSON.stringify({ status: 'started' }) + '\n');
  await tick();
  procs[1].stdout.write(JSON.stringify({ status: 'ready', model: 'small', device: 'cpu' }) + '\n');
  await start2;
  assert.equal(svc._proc, procs[1], 'the new proc is now current');

  // Fire the stale shutdown timer from proc[0]'s _shutdown() call.
  t.mock.timers.tick(2000);
  await tick();

  assert.equal(svc._proc, procs[1], 'the freshly-respawned proc must survive the stale shutdown timer');
  assert.equal(procs[1].killedWith, undefined, 'the new proc must not be SIGTERM-killed by the old timer');
  // ...but the OLD proc this _shutdown() was reaping MUST still be force-killed,
  // otherwise a hung old worker orphans/leaks when a restart swapped the ref.
  assert.equal(procs[0].killedWith, 'SIGTERM', 'the old reaped proc must be SIGTERM-killed even after the ref was replaced');
});
