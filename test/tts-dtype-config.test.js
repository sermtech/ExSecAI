import test from 'node:test';
import assert from 'node:assert/strict';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';

// Run the body with TTS_DTYPE removed, restoring it afterward.
function withoutEnvDtype(fn) {
  const saved = process.env.TTS_DTYPE;
  delete process.env.TTS_DTYPE;
  try { return fn(); } finally {
    if (saved === undefined) delete process.env.TTS_DTYPE;
    else process.env.TTS_DTYPE = saved;
  }
}

test('_resolveDtype defaults to fp32 with no override or env', () => {
  const svc = new TTSService();
  withoutEnvDtype(() => assert.equal(svc._resolveDtype(undefined), 'fp32'));
});

test('_resolveDtype honors an explicit opts.dtype override', () => {
  const svc = new TTSService();
  withoutEnvDtype(() => assert.equal(svc._resolveDtype('fp16'), 'fp16'));
});

test('_resolveDtype honors the TTS_DTYPE env override', () => {
  const svc = new TTSService();
  const saved = process.env.TTS_DTYPE;
  process.env.TTS_DTYPE = 'q8';
  try { assert.equal(svc._resolveDtype(undefined), 'q8'); }
  finally { if (saved === undefined) delete process.env.TTS_DTYPE; else process.env.TTS_DTYPE = saved; }
});

test('_resolveDtype throws on an invalid opts.dtype value', () => {
  const svc = new TTSService();
  withoutEnvDtype(() => assert.throws(() => svc._resolveDtype('bogus'), /Invalid tts_dtype/));
});

test('_resolveDtype throws on an invalid TTS_DTYPE env value', () => {
  const svc = new TTSService();
  const saved = process.env.TTS_DTYPE;
  process.env.TTS_DTYPE = 'nope';
  try { assert.throws(() => svc._resolveDtype(undefined), /Invalid TTS_DTYPE/); }
  finally { if (saved === undefined) delete process.env.TTS_DTYPE; else process.env.TTS_DTYPE = saved; }
});

test('_doStart sends dtype and threads in the "start" IPC payload to every worker', async () => {
  const svc = new TTSService();
  const captured = [];
  // Avoid real child_process forks and IPC.
  svc._spawnWorker = () => ({ worker: { send() {}, kill() {} }, pending: new Map(), pendingCount: 0, started: false });
  svc._callOnce = async (entry, payload) => { captured.push(payload); return { voice: payload.voice || 'af_heart', voices: ['af_heart'] }; };
  await withoutEnvDtype(() => svc._doStart(undefined, { dtype: 'fp16', poolSize: 1 }));
  assert.ok(captured.length >= 1);
  assert.equal(captured[0].dtype, 'fp16');
  assert.ok(Number.isInteger(captured[0].threads) && captured[0].threads >= 1);
});
