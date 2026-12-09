/**
 * RED phase: the background transcription worker pool and the tick that drives
 * it.
 *
 * The Python subprocess is INJECTED (the same fake-child technique the STT
 * service suite uses), so nothing here spawns anything or loads a model. What is
 * pinned is the part that decides HOW MUCH compute exists and when it is used --
 * because that is what has to yield to the live voice path.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import {
  resolveWorkerSpecs, CaptureWorkerPool, runTranscriptionTick,
} from '../scripts/dashboard/server/lib/capture-worker-pool.js';

const tick = () => new Promise((r) => setImmediate(r));

/** A child_process-shaped fake that speaks the worker's JSONL protocol. */
function fakeWorker() {
  const proc = new EventEmitter();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.sent = [];
  proc.stdin = {
    writable: true,
    write: (line) => {
      const msg = JSON.parse(line);
      proc.sent.push(msg);
      // Answer on the next tick, as a real subprocess would.
      setImmediate(() => {
        if (msg.cmd === 'init') {
          proc.stdout.write(JSON.stringify({ status: 'ready', model: msg.model, device: msg.backend }) + '\n');
        } else if (msg.cmd === 'transcribe_window') {
          proc.stdout.write(JSON.stringify({
            id: msg.id, text: 'hi', segments: [{ text: 'hi', t0_ms: 0, t1_ms: 900 }],
          }) + '\n');
        } else if (msg.cmd === 'shutdown') {
          proc.stdout.write(JSON.stringify({ status: 'shutdown' }) + '\n');
        }
      });
      return true;
    },
    on: () => {},
  };
  proc.kill = (sig) => { proc.killedWith = sig; };
  // The real worker announces itself before it is asked anything.
  setImmediate(() => proc.stdout.write(JSON.stringify({ status: 'started' }) + '\n'));
  return proc;
}

// --- how much compute a setting means --------------------------------------

test('the device setting resolves to concrete workers', () => {
  // 'both' is the default because the spike measured the two devices as
  // genuinely parallel: iGPU 2.22x plus CPU 2.93x, about 5.1x together, versus
  // 2.22x for the iGPU alone.
  assert.deepEqual(resolveWorkerSpecs('both'), [
    { backend: 'vulkan', gpuDevice: 1, label: 'igpu' },
    { backend: 'cpu', gpuDevice: null, label: 'cpu' },
  ]);
  assert.deepEqual(resolveWorkerSpecs('vulkan1'), [
    { backend: 'vulkan', gpuDevice: 1, label: 'igpu' },
  ]);
  assert.deepEqual(resolveWorkerSpecs('cpu'), [
    { backend: 'cpu', gpuDevice: null, label: 'cpu' },
  ]);
  assert.deepEqual(resolveWorkerSpecs('vulkan0'), [
    { backend: 'vulkan', gpuDevice: 0, label: 'gpu' },
  ]);
});

test('the CPU spec carries NO gpu device', () => {
  // Measured, not stylistic: transcribe.cpp raises InvalidArgument for
  // backend='cpu' with a non-zero gpu_device, and the spike's own documented CPU
  // invocation threw because of it.
  assert.equal(resolveWorkerSpecs('cpu')[0].gpuDevice, null);
  assert.equal(resolveWorkerSpecs('both')[1].gpuDevice, null);
});

test('an unknown device setting fails fast', () => {
  assert.throws(() => resolveWorkerSpecs('cuda'), /device/);
});

// --- the pool ---------------------------------------------------------------

test('a worker is spawned lazily and initialized once', async () => {
  const spawned = [];
  const pool = new CaptureWorkerPool({
    device: 'cpu', model: 'whisper-large-v3-turbo-q8',
    spawnFn: () => { const p = fakeWorker(); spawned.push(p); return p; },
  });

  assert.equal(spawned.length, 0, 'nothing spawns until there is work');
  const segs = await pool.transcribeWindow(Buffer.alloc(32), { language: 'en' });
  assert.deepEqual(segs, [{ text: 'hi', t0_ms: 0, t1_ms: 900 }]);
  assert.equal(spawned.length, 1);

  await pool.transcribeWindow(Buffer.alloc(32), { language: 'en' });
  assert.equal(spawned.length, 1, 'the same worker is reused');
  assert.equal(spawned[0].sent.filter(m => m.cmd === 'init').length, 1);

  await pool.shutdown();
});

test('the CPU worker is told cpu and given no gpu_device on the wire', async () => {
  const spawned = [];
  const pool = new CaptureWorkerPool({
    device: 'cpu', model: 'whisper-large-v3-turbo-q8',
    spawnFn: () => { const p = fakeWorker(); spawned.push(p); return p; },
  });
  await pool.transcribeWindow(Buffer.alloc(32), {});
  const init = spawned[0].sent.find(m => m.cmd === 'init');
  assert.equal(init.backend, 'cpu');
  assert.equal(init.gpu_device, undefined, 'omitted entirely, not sent as 0');
  await pool.shutdown();
});

test('two devices run windows CONCURRENTLY -- that is the point of the pool', async () => {
  const spawned = [];
  const pool = new CaptureWorkerPool({
    device: 'both', model: 'whisper-large-v3-turbo-q8',
    spawnFn: () => { const p = fakeWorker(); spawned.push(p); return p; },
  });

  const both = await Promise.all([
    pool.transcribeWindow(Buffer.alloc(32), {}),
    pool.transcribeWindow(Buffer.alloc(32), {}),
  ]);
  assert.equal(both.length, 2);
  assert.equal(spawned.length, 2, 'one window each, on different silicon');
  await pool.shutdown();
});

test('a third window WAITS rather than piling onto a busy worker', async () => {
  // One window in flight per worker. Two on the same device merely timeslice it
  // and make both slower, and a queue that grows without bound is how the live
  // path starves.
  const spawned = [];
  let release;
  const held = new Promise((r) => { release = r; });

  const pool = new CaptureWorkerPool({
    device: 'cpu', model: 'whisper-large-v3-turbo-q8',
    spawnFn: () => {
      const p = fakeWorker();
      const inner = p.stdin.write;
      p.stdin.write = (line) => {
        const msg = JSON.parse(line);
        if (msg.cmd === 'transcribe_window' && p.sent.filter(m => m.cmd === 'transcribe_window').length === 0) {
          p.sent.push(msg);
          held.then(() => p.stdout.write(JSON.stringify({
            id: msg.id, text: 'slow', segments: [],
          }) + '\n'));
          return true;
        }
        return inner(line);
      };
      spawned.push(p);
      return p;
    },
  });

  const first = pool.transcribeWindow(Buffer.alloc(32), {});
  await tick();
  const second = pool.transcribeWindow(Buffer.alloc(32), {});
  await tick();
  assert.equal(pool.stats().inFlight, 1, 'only one is running');
  assert.equal(pool.stats().waiting, 1);

  release();
  await Promise.all([first, second]);
  assert.equal(pool.stats().inFlight, 0);
  await pool.shutdown();
});

test('a worker error rejects that window without killing the pool', async () => {
  const pool = new CaptureWorkerPool({
    device: 'cpu', model: 'whisper-large-v3-turbo-q8',
    spawnFn: () => {
      const p = fakeWorker();
      const inner = p.stdin.write;
      p.stdin.write = (line) => {
        const msg = JSON.parse(line);
        if (msg.cmd === 'transcribe_window') {
          p.sent.push(msg);
          setImmediate(() => p.stdout.write(JSON.stringify({
            id: msg.id, error: 'model exploded',
          }) + '\n'));
          return true;
        }
        return inner(line);
      };
      return p;
    },
  });

  await assert.rejects(() => pool.transcribeWindow(Buffer.alloc(32), {}), /model exploded/);
  assert.equal(pool.stats().inFlight, 0, 'the slot is released');
  await pool.shutdown();
});

test('the pool runs the interpreter it was given, never a bare python', async () => {
  for (const python of ['C:/venvs/voice/Scripts/python.exe', 'D:/other env/python.exe']) {
    const calls = [];
    const pool = new CaptureWorkerPool({
      device: 'cpu', model: 'whisper-large-v3-turbo-q8', python,
      spawnImpl: (bin, args, opts) => { calls.push({ bin, args, opts }); return fakeWorker(); },
    });
    await pool.transcribeWindow(Buffer.alloc(32), {});
    assert.equal(calls.length, 1);
    assert.equal(calls[0].bin, python);
    assert.deepEqual(calls[0].args.slice(0, 2), ['-X', 'utf8']);
    assert.equal(calls[0].opts.env.STT_BACKEND, 'cpu');
    await pool.shutdown();
  }
});

test('a pool with no interpreter and no injected spawn refuses to build', () => {
  assert.throws(
    () => new CaptureWorkerPool({ device: 'cpu', model: 'whisper-large-v3-turbo-q8' }),
    /python/,
  );
});

// --- the tick ---------------------------------------------------------------

test('a tick with no pending capture does no work and spawns nothing', async () => {
  let spawns = 0;
  const out = await runTranscriptionTick({
    pickCapture: () => null,
    pool: { transcribeWindow: async () => { spawns += 1; return []; } },
    transcribe: async () => { throw new Error('must not run'); },
  });
  assert.equal(out.ran, false);
  assert.equal(spawns, 0);
});

test('a tick transcribes the chosen capture and reports what it did', async () => {
  const calls = [];
  const out = await runTranscriptionTick({
    pickCapture: () => 'capture-2026-07-30_09-00-00-aaaaaa',
    pool: { transcribeWindow: async () => [] },
    transcribe: async (id) => { calls.push(id); return { windows: 3, failed: 0, measured: 1 }; },
  });
  assert.equal(out.ran, true);
  assert.equal(out.captureId, 'capture-2026-07-30_09-00-00-aaaaaa');
  assert.equal(out.windows, 3);
  assert.deepEqual(calls, ['capture-2026-07-30_09-00-00-aaaaaa']);
});

test('a tick that throws is reported, not propagated into the interval', async () => {
  // This runs on a setInterval in a server where an uncaught exception is fatal
  // by design (lib/crash-log.js). One bad capture must not take the dashboard
  // down, and must not stop later ticks either.
  const out = await runTranscriptionTick({
    pickCapture: () => 'capture-2026-07-30_09-00-00-aaaaaa',
    pool: { transcribeWindow: async () => [] },
    transcribe: async () => { throw new Error('disk on fire'); },
  });
  assert.equal(out.ran, true);
  assert.match(out.error, /disk on fire/);
});
