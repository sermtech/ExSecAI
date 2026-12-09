import test from 'node:test';
import assert from 'node:assert/strict';
import { STTService } from '../scripts/dashboard/server/lib/stt-service.js';

test('_ensureReady restarts a dead worker using the last model', async () => {
  const svc = new STTService();
  svc._model = 'base';
  let startedWith = null;
  svc.start = async (m) => { startedWith = m; svc._ready = true; svc._proc = {}; };
  await svc._ensureReady();
  assert.equal(startedWith, 'base');
});

test('_ensureReady is a no-op when already ready', async () => {
  const svc = new STTService();
  svc._ready = true; svc._proc = {};
  let called = false;
  svc.start = async () => { called = true; };
  await svc._ensureReady();
  assert.equal(called, false);
});

test('_ensureReady throws if never initialized', async () => {
  const svc = new STTService();
  await assert.rejects(() => svc._ensureReady(), /not initialized/);
});
