import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TurnService, SMART_TURN_MODEL_PATH } from '../scripts/dashboard/server/lib/turn-service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Fake python child process speaking the house protocol (line-delimited JSON on
 * stdin/stdout). `reply` decides what the worker answers for each request.
 */
function fakeSpawn(reply) {
  const calls = { spawns: [], writes: [] };
  const spawnFn = (bin, args, opts) => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.killed = false;
    proc.kill = () => { proc.killed = true; };
    proc.stdin = {
      write: (line) => {
        calls.writes.push(line);
        const msg = JSON.parse(line);
        // Answer asynchronously, like a real process would.
        setImmediate(() => {
          const out = reply(msg);
          if (out) proc.stdout.emit('data', Buffer.from(JSON.stringify(out) + '\n'));
        });
        return true;
      },
    };
    calls.spawns.push({ bin, args, opts, proc });
    return proc;
  };
  return { spawnFn, calls };
}

/** 1 second of silence as PCM16 LE -- shape only; the fake worker does the scoring. */
function pcm(samples = 16000) {
  return Buffer.alloc(samples * 2);
}

test('score() sends base64 PCM and resolves with the probability and timings', async () => {
  const { spawnFn, calls } = fakeSpawn((msg) =>
    msg.cmd === 'score' ? { id: msg.id, p: 0.83, feat_ms: 6, infer_ms: 27 } : { id: msg.id, ok: true });

  const svc = new TurnService({ spawnFn, modelPath: SMART_TURN_MODEL_PATH });
  await svc.start();
  const out = await svc.score(pcm());

  assert.equal(out.p, 0.83);
  assert.equal(out.featMs, 6);
  assert.equal(out.inferMs, 27);

  const scoreCall = calls.writes.map((w) => JSON.parse(w)).find((m) => m.cmd === 'score');
  assert.ok(scoreCall, 'a score command was sent');
  assert.equal(typeof scoreCall.audio, 'string', 'audio is base64, matching stt-worker');
  svc.shutdown();
});

test('the worker process pins BLAS to a single thread', async () => {
  // LOAD-BEARING (measured in spikes/unified-stt): numpy's threaded BLAS
  // oversubscribes the cores transcribe.cpp's ggml workers already hold, which
  // inflated feature extraction from 6 ms to 261 ms.
  const { spawnFn, calls } = fakeSpawn((msg) => ({ id: msg.id, ok: true }));
  const svc = new TurnService({ spawnFn, modelPath: SMART_TURN_MODEL_PATH });
  await svc.start();

  const env = calls.spawns[0].opts.env;
  for (const v of ['OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'NUMEXPR_NUM_THREADS']) {
    assert.equal(env[v], '1', `${v} must be 1`);
  }
  svc.shutdown();
});

test('runs as its own process, separate from the STT worker script', async () => {
  const { spawnFn, calls } = fakeSpawn((msg) => ({ id: msg.id, ok: true }));
  const svc = new TurnService({ spawnFn, modelPath: SMART_TURN_MODEL_PATH });
  await svc.start();

  const script = calls.spawns[0].args.find((a) => String(a).endsWith('.py'));
  assert.ok(script.endsWith('turn-worker.py'), 'uses its own worker script');
  assert.ok(!script.endsWith('stt-worker.py'), 'must NOT share the STT worker process (GIL contention)');
  svc.shutdown();
});

test('start() fails loud when the model file is missing', async () => {
  const { spawnFn } = fakeSpawn((msg) => ({ id: msg.id, ok: true }));
  const svc = new TurnService({ spawnFn, modelPath: path.join(__dirname, 'no-such-model.onnx') });
  await assert.rejects(() => svc.start(), /model/i);
});

test('a worker error rejects, so the caller can answer complete=false instead of hanging', async () => {
  const { spawnFn } = fakeSpawn((msg) =>
    msg.cmd === 'score' ? { id: msg.id, error: 'bad tensor' } : { id: msg.id, ok: true });

  const svc = new TurnService({ spawnFn, modelPath: SMART_TURN_MODEL_PATH });
  await svc.start();
  await assert.rejects(() => svc.score(pcm()), /bad tensor/);
  svc.shutdown();
});

test('score() before start() throws rather than silently starting', async () => {
  const { spawnFn } = fakeSpawn((msg) => ({ id: msg.id, ok: true }));
  const svc = new TurnService({ spawnFn, modelPath: SMART_TURN_MODEL_PATH });
  await assert.rejects(() => svc.score(pcm()), /not (started|ready)/i);
});
