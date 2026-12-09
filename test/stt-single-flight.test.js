import test from 'node:test';
import assert from 'node:assert/strict';
import { STTService } from '../scripts/dashboard/server/lib/stt-service.js';

const tick = () => new Promise((r) => setImmediate(r));

test('streaming session runs one transcription at a time', async () => {
  const svc = new STTService();
  let calls = 0;
  let release;
  svc.transcribe = () => {
    calls++;
    return new Promise((resolve) => { release = () => resolve({ text: '', duration_ms: 1 }); });
  };

  const session = svc.createStreamingSession('s1', { onResult: () => {} });
  const big = Buffer.alloc(16000 * 2 * 16); // ~16s > 15s auto-flush threshold

  session.feedAudio(big);        // flush #1 -> in-flight
  await tick();
  session.feedAudio(big);        // would flush #2, but in-flight -> skipped
  await tick();
  assert.equal(calls, 1);

  release();                     // first finishes
  await tick();
  assert.equal(calls, 1);
});

test('feedAudio caps retained audio at the hard ceiling while busy', async () => {
  const svc = new STTService();
  svc.transcribe = () => new Promise(() => {}); // never resolves -> stays in-flight
  const session = svc.createStreamingSession('s2', { onResult: () => {} });
  const big = Buffer.alloc(16000 * 2 * 16);
  for (let i = 0; i < 5; i++) { session.feedAudio(big); await tick(); }
  assert.ok(session._totalSamples <= 16000 * 30, `retained ${session._totalSamples} samples`);
});
