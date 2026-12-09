/**
 * RED phase: the transcription pool must follow `capture.model` / `capture.device`,
 * and must never be swapped out from under a pass that is decoding audio.
 *
 * Why this exists. index.js read the capture settings on EVERY pass but built the
 * pool behind `if (!_capturesPool)` and never nulled it, so the engine and the
 * device were whatever the first pass after boot happened to see and were fixed
 * for the life of the process. A model picker in the UI would have written a new
 * value into CONFIG/voice.json, the settings read would have picked it up, and
 * the decode would still have run on the old model -- a setting that silently
 * does nothing, which is this codebase's most-repeated defect.
 *
 * AUDIO IS THE ONLY SOURCE OF TRUTH here: a transcript can be regenerated from
 * audio and never the reverse. The pool owns Python child processes, and killing
 * one mid-window loses that window (the pass advances its watermark past failed
 * windows by design, so the span reads as covered and is never redone, and at day
 * 7 retention deletes the audio that could have refilled it). So the swap happens
 * BETWEEN passes and the old pool's shutdown is awaited before the new one is
 * built.
 *
 * Passes CAN overlap: `captureTranscribeLock` is per capture id, so the route's
 * "Transcribe now" on capture A runs alongside the background tick on capture B.
 * That is why in-flight passes are counted rather than assumed to be at most one.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { createCapturePoolManager } from '../scripts/dashboard/server/lib/capture-worker-pool.js';

const tick = () => new Promise((r) => setImmediate(r));

/** A CaptureWorkerPool-shaped fake that records its lifecycle. */
function fakePool({ device, model }, { shutdownGate } = {}) {
  return {
    device,
    model,
    windows: 0,
    shutdowns: 0,
    async transcribeWindow() { this.windows += 1; return []; },
    async shutdown() {
      this.shutdowns += 1;
      if (shutdownGate) await shutdownGate;
    },
  };
}

function managerWithLog(opts = {}) {
  const built = [];
  const mgr = createCapturePoolManager({
    create: (settings) => {
      const p = fakePool(settings, opts);
      built.push(p);
      return p;
    },
  });
  return { mgr, built };
}

test('the pool is built lazily, on the first pass that has work', async () => {
  const { mgr, built } = managerWithLog();
  assert.equal(built.length, 0, 'no pass, no Python and no 1.6 GB model load');
  assert.equal(mgr.current(), null);

  await mgr.runPass({ device: 'cpu', model: 'whisper-large-v3-turbo-q8' }, async (pool) => {
    await pool.transcribeWindow();
  });
  assert.equal(built.length, 1);
  assert.equal(mgr.current(), built[0]);
});

test('unchanged settings REUSE the live pool -- no respawn per pass', async () => {
  const { mgr, built } = managerWithLog();
  const s = { device: 'cpu', model: 'whisper-large-v3-turbo-q8' };
  await mgr.runPass(s, async () => {});
  await mgr.runPass({ ...s }, async () => {});
  await mgr.runPass({ ...s }, async () => {});
  assert.equal(built.length, 1, 'one pool for three passes');
  assert.equal(built[0].shutdowns, 0);
});

test('a changed MODEL rebuilds the pool, and the pass uses the new one', async () => {
  const { mgr, built } = managerWithLog();
  await mgr.runPass({ device: 'cpu', model: 'whisper-large-v3-turbo-q8' }, async () => {});

  let used = null;
  await mgr.runPass({ device: 'cpu', model: 'qwen3-asr-1.7b-q8' }, async (pool) => {
    used = pool;
  });

  assert.equal(built.length, 2, 'the picker actually reaches the model');
  assert.equal(built[0].shutdowns, 1, 'the old Python workers are told to stop');
  assert.equal(used, built[1]);
  assert.equal(used.model, 'qwen3-asr-1.7b-q8');
  assert.equal(mgr.current(), built[1]);
});

test('a changed DEVICE rebuilds the pool too', async () => {
  const { mgr, built } = managerWithLog();
  await mgr.runPass({ device: 'cpu', model: 'whisper-large-v3-turbo-q8' }, async () => {});
  await mgr.runPass({ device: 'both', model: 'whisper-large-v3-turbo-q8' }, async () => {});
  assert.equal(built.length, 2);
  assert.equal(built[1].device, 'both');
  assert.equal(built[0].shutdowns, 1);
});

test('the old pool is SHUT DOWN BEFORE the new one is built', async () => {
  // Ordering, not just counting: building the replacement first would put two
  // pools' worth of Python on the same silicon at once, and the iGPU/CPU pair is
  // sized for exactly one.
  let releaseShutdown;
  const gate = new Promise((r) => { releaseShutdown = r; });
  const { mgr, built } = managerWithLog({ shutdownGate: gate });

  await mgr.runPass({ device: 'cpu', model: 'whisper-large-v3-turbo-q8' }, async () => {});
  const second = mgr.runPass({ device: 'cpu', model: 'parakeet-tdt-0.6b-v3-q8' }, async () => {});

  await tick();
  await tick();
  assert.equal(built[0].shutdowns, 1, 'shutdown was started');
  assert.equal(built.length, 1, 'and it is AWAITED -- nothing is built until it returns');

  releaseShutdown();
  await second;
  assert.equal(built.length, 2);
});

test('a pass in flight is NEVER swapped out from under -- that is lost audio', async () => {
  // The pool owns Python children mid-decode. Shutting one down while it holds a
  // window loses that window, and the pass advances its watermark past failed
  // windows by design, so the span is never redone and retention eventually
  // deletes the audio behind it.
  const { mgr, built } = managerWithLog();
  let releaseFirst;
  const held = new Promise((r) => { releaseFirst = r; });

  const first = mgr.runPass({ device: 'cpu', model: 'whisper-large-v3-turbo-q8' },
    async (pool) => { await held; await pool.transcribeWindow(); });
  await tick();
  assert.equal(built.length, 1);

  // Settings change while that pass is decoding. A second pass on ANOTHER
  // capture starts -- the transcribe lock is per capture id, so this really can
  // happen (route + tick).
  let usedBySecond = null;
  const second = mgr.runPass({ device: 'cpu', model: 'canary-1b-v2-q8' },
    async (pool) => { usedBySecond = pool; });
  await tick();
  await tick();

  assert.equal(built[0].shutdowns, 0, 'the live pool survives while a pass holds it');
  assert.equal(built.length, 1, 'and no second pool is spawned beside it');
  assert.equal(usedBySecond, built[0], 'the overlapping pass runs on the pool that exists');

  releaseFirst();
  await Promise.all([first, second]);
  assert.equal(built[0].windows, 1, 'the in-flight window completed on its own pool');

  // Now that nothing is in flight, the next pass picks the change up.
  await mgr.runPass({ device: 'cpu', model: 'canary-1b-v2-q8' }, async () => {});
  assert.equal(built.length, 2);
  assert.equal(built[1].model, 'canary-1b-v2-q8');
  assert.equal(built[0].shutdowns, 1);
});

test('a pass that throws still releases its slot, so the next pass can rebuild', async () => {
  // The tick catches pass failures and keeps ticking (runTranscriptionTick), so a
  // failed pass that leaked its in-flight count would pin the pool forever and
  // the model picker would go dead after the first bad capture.
  const { mgr, built } = managerWithLog();
  await assert.rejects(
    () => mgr.runPass({ device: 'cpu', model: 'whisper-large-v3-turbo-q8' },
      async () => { throw new Error('disk on fire'); }),
    /disk on fire/);

  await mgr.runPass({ device: 'cpu', model: 'canary-1b-v2-q8' }, async () => {});
  assert.equal(built.length, 2, 'the rebuild is not blocked by the failed pass');
  assert.equal(built[0].shutdowns, 1);
});
