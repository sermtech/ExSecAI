import test from 'node:test';
import assert from 'node:assert/strict';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';

function withoutEnvPool(fn) {
  const saved = process.env.TTS_WORKER_POOL_SIZE;
  delete process.env.TTS_WORKER_POOL_SIZE;
  try { return fn(); } finally {
    if (saved === undefined) delete process.env.TTS_WORKER_POOL_SIZE;
    else process.env.TTS_WORKER_POOL_SIZE = saved;
  }
}

test('_resolvePoolSize defaults to 1 worker with no override and no env', () => {
  const svc = new TTSService();
  withoutEnvPool(() => assert.equal(svc._resolvePoolSize(undefined), 1));
});

test('_resolvePoolSize still honors an explicit override above 1', () => {
  const svc = new TTSService();
  withoutEnvPool(() => assert.equal(svc._resolvePoolSize(3), 3));
});

test('_resolvePoolSize still honors the TTS_WORKER_POOL_SIZE env above 1', () => {
  const svc = new TTSService();
  const saved = process.env.TTS_WORKER_POOL_SIZE;
  process.env.TTS_WORKER_POOL_SIZE = '2';
  try { assert.equal(svc._resolvePoolSize(undefined), 2); }
  finally { if (saved === undefined) delete process.env.TTS_WORKER_POOL_SIZE; else process.env.TTS_WORKER_POOL_SIZE = saved; }
});
