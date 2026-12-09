/**
 * The live-STT compute device setting (input.sttDevice, 2026-08-27).
 *
 * One setting: 'cpu' | 'gpu', default 'cpu' (owner decision -- parakeet ran on
 * the 1080 Ti via Vulkan by default, sharing 94%-full VRAM with an external
 * llama-server). The value is an INTENT, never a Vulkan device index: the index
 * is not stable across boots (two enumerations in one session ordered the
 * 1080 Ti and the Intel UHD 770 oppositely), so 'gpu' resolves to the worker's
 * own 'auto' backend (Vulkan if present, else CPU) and the worker picks the
 * device. resolveSttBackend is the ONE mapping site; STTService takes an
 * injected getBackend (the isAllowed/getTurnThreshold pattern) and applies it
 * as STT_BACKEND at spawn -- the same env contract capture-worker-pool.js
 * already uses for its own workers.
 *
 * There is deliberately NO TTS twin: kokoro on the DML execution provider
 * fails at ConvTranspose for fp32/fp16/q8 (measured 2026-08-27,
 * test/manual/tts-device-probe.mjs), so a TTS device control would be a
 * control with no capability behind it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import {
  readVoiceConfig, writeVoiceConfig, resolveSttBackend, STT_DEVICES,
} from '../scripts/core/voice-config.js';
import { STTService } from '../scripts/dashboard/server/lib/stt-service.js';

function tmpConfig() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'voice-sttdev-'));
}

// --- the config half -------------------------------------------------------

test('input.sttDevice defaults to cpu (owner decision: the GPU is shared and nearly full)', () => {
  const cfg = readVoiceConfig(tmpConfig());
  assert.equal(cfg.input.sttDevice, 'cpu');
});

test('input.sttDevice accepts gpu and round-trips', () => {
  const dir = tmpConfig();
  const saved = writeVoiceConfig(dir, { input: { sttDevice: 'gpu' } });
  assert.equal(saved.input.sttDevice, 'gpu');
  assert.equal(readVoiceConfig(dir).input.sttDevice, 'gpu');
});

test('input.sttDevice refuses anything outside cpu|gpu -- a stored index like vulkan1 must never persist', () => {
  const dir = tmpConfig();
  assert.throws(() => writeVoiceConfig(dir, { input: { sttDevice: 'vulkan1' } }), /sttDevice/);
  assert.throws(() => writeVoiceConfig(dir, { input: { sttDevice: 'auto' } }), /sttDevice/);
});

test('STT_DEVICES is exactly [cpu, gpu], cpu first (the shipped default)', () => {
  assert.deepEqual([...STT_DEVICES], ['cpu', 'gpu']);
});

test('resolveSttBackend maps intent to the worker backend vocabulary', () => {
  // 'gpu' -> 'auto' (STT_BACKEND's "Vulkan if present, else CPU"): the intent
  // is stored, the worker resolves the device, no index ever persists.
  assert.equal(resolveSttBackend('gpu'), 'auto');
  assert.equal(resolveSttBackend('cpu'), 'cpu');
});

test('resolveSttBackend fails CLOSED on garbage -- a hand-edited voice.json must not select the GPU', () => {
  // readVoiceConfig does not validate, so this is the read-side gate (the
  // resolveSystemPasteMode posture).
  assert.equal(resolveSttBackend('vulkan1'), 'cpu');
  assert.equal(resolveSttBackend(undefined), 'cpu');
  assert.equal(resolveSttBackend(null), 'cpu');
  assert.equal(resolveSttBackend(''), 'cpu');
});

// --- the service half ------------------------------------------------------

/**
 * A fake worker process that speaks the stt-worker.py stdout protocol:
 * 'started' on spawn, 'ready' on init. Captures the spawn env.
 */
function makeFakeWorker() {
  const proc = new EventEmitter();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  const stdin = new EventEmitter();
  stdin.writable = true;
  stdin.write = (line) => {
    const msg = JSON.parse(line);
    if (msg.cmd === 'init') {
      setImmediate(() => proc.stdout.write(JSON.stringify({
        status: 'ready', model: msg.model, device: 'FakeDevice', streaming: true,
      }) + '\n'));
    }
    return true;
  };
  proc.stdin = stdin;
  proc.kill = () => { proc.killed = true; };
  setImmediate(() => proc.stdout.write(JSON.stringify({ status: 'started' }) + '\n'));
  return proc;
}

/** An STTService whose spawn is captured; returns { svc, spawns }. */
function makeService(getBackend) {
  const svc = new STTService(getBackend === undefined ? {} : { getBackend });
  const spawns = [];
  svc._resolvePythonBin = async () => 'python';
  svc._spawnFn = (bin, args, opts) => {
    const proc = makeFakeWorker();
    spawns.push({ bin, args, opts, proc });
    return proc;
  };
  return { svc, spawns };
}

test('start() spawns the worker with STT_BACKEND from the injected getter', async () => {
  const { svc, spawns } = makeService(() => 'cpu');
  await svc.start('parakeet-unified-en-0.6b');
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].opts.env.STT_BACKEND, 'cpu');
});

test('start() without a getter leaves STT_BACKEND alone -- byte-for-byte the old spawn', async () => {
  const { svc, spawns } = makeService(undefined);
  await svc.start('parakeet-unified-en-0.6b');
  assert.equal(spawns.length, 1);
  assert.equal('STT_BACKEND' in spawns[0].opts.env, false,
    'no getter means the env key is absent, so the worker keeps its own auto default');
});

test('a backend change RESTARTS the worker on the next start(); same backend is a no-op', async () => {
  let backend = 'cpu';
  const { svc, spawns } = makeService(() => backend);
  await svc.start('parakeet-unified-en-0.6b');
  assert.equal(spawns.length, 1);

  // Same model, same backend: the documented idempotent no-op.
  await svc.start('parakeet-unified-en-0.6b');
  assert.equal(spawns.length, 1, 'unchanged settings must not respawn');

  // The setting moved. The next start() must rebuild the worker -- the exact
  // semantics a model change already has -- or the control is a value every
  // turn re-reads and no worker ever uses (the endpoint.threshold shape).
  backend = 'auto';
  await svc.start('parakeet-unified-en-0.6b');
  assert.equal(spawns.length, 2, 'a changed backend must respawn the worker');
  assert.equal(spawns[1].opts.env.STT_BACKEND, 'auto');
});

test('the self-heal respawn re-resolves the backend through the getter', async () => {
  // _recoverFromHang/_ensureReady restart via start(this._model); the backend
  // must come from the LIVE getter, not a value captured at first spawn --
  // otherwise a settings change is silently reverted by the next hang.
  let backend = 'cpu';
  const { svc, spawns } = makeService(() => backend);
  await svc.start('parakeet-unified-en-0.6b');
  backend = 'auto';
  svc._ready = false; // the worker died
  await svc._ensureReady();
  assert.equal(spawns.length, 2);
  assert.equal(spawns[1].opts.env.STT_BACKEND, 'auto');
});
