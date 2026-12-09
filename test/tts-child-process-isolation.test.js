import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';

// Option 1: kokoro runs in an isolated child_process, not a worker_thread, so a
// hung native ONNX session can be SIGKILLed without taking the dashboard down
// with a native 0xC0000409 abort. Option 3a: that child gets its own ONNX thread
// budget via env, independent of the embedding worker's OMP_NUM_THREADS=1 throttle.

test('_forkOptions uses advanced serialization and gives kokoro its own ONNX thread budget', () => {
  const svc = new TTSService();
  const opts = svc._forkOptions();
  assert.equal(opts.serialization, 'advanced', 'binary audio needs v8 structured-clone IPC');
  const threads = Number(opts.env.OMP_NUM_THREADS);
  assert.ok(
    Number.isInteger(threads) && threads >= 2,
    `TTS child should get >=2 ONNX threads, got ${opts.env.OMP_NUM_THREADS}`,
  );
});

test('_ttsThreads honors the TTS_ONNX_THREADS override', () => {
  const prev = process.env.TTS_ONNX_THREADS;
  process.env.TTS_ONNX_THREADS = '3';
  try {
    const svc = new TTSService();
    assert.equal(svc._ttsThreads(), 3);
  } finally {
    if (prev === undefined) delete process.env.TTS_ONNX_THREADS;
    else process.env.TTS_ONNX_THREADS = prev;
  }
});

test('worker is an isolated child process that survives SIGKILL without crashing the parent', async () => {
  const svc = new TTSService();
  const entry = svc._spawnWorker(0);
  try {
    // Real OS process (child_process.fork), not an in-process worker_thread.
    assert.equal(typeof entry.worker.pid, 'number', 'forked child must have a pid');
    assert.equal(typeof entry.worker.kill, 'function', 'child must expose kill()');
    assert.equal(typeof entry.worker.send, 'function', 'child must expose send() for IPC');
    assert.equal(typeof entry.worker.postMessage, 'undefined', 'must not be a worker_thread');

    // Prevent the exit handler from auto-respawning (which would lazy-load kokoro
    // and make the test slow); we only care that the kill is clean here.
    svc._shutdown = true;

    const exitP = once(entry.worker, 'exit');
    const killed = entry.worker.kill('SIGKILL');
    assert.equal(killed, true, 'kill() should report success');
    await exitP; // resolves => child reaped; reaching the next line proves the parent lived
    assert.equal(entry.worker.killed, true);
    assert.ok(process.exitCode === undefined || process.exitCode === 0, 'parent process unharmed');
  } finally {
    svc._shutdown = true;
    try { entry.worker.kill('SIGKILL'); } catch { /* already dead */ }
  }
});
