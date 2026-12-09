import test from 'node:test';
import assert from 'node:assert/strict';
import { STTService } from '../scripts/dashboard/server/lib/stt-service.js';

const tick = () => new Promise((r) => setImmediate(r));
const ticks = async (n) => { for (let i = 0; i < n; i++) await tick(); };

test('flush after mic stop does not lose tail audio when a transcription is in flight', async () => {
  const svc = new STTService();
  const calls = [];
  const releases = [];
  svc.transcribe = (buf, samples) => {
    calls.push(samples);
    return new Promise((resolve) => {
      releases.push(() => resolve({ text: 'chunk' + calls.length, duration_ms: 1 }));
    });
  };

  const results = [];
  const session = svc.createStreamingSession('s1', { onResult: (r) => results.push(r) });

  // ~16s of audio > 15s MAX_BUFFER_SAMPLES threshold -> feedAudio auto-flushes,
  // starting a transcription that we hold open (in-flight).
  const big = Buffer.alloc(16000 * 2 * 16);
  session.feedAudio(big);
  await ticks(2);
  assert.equal(calls.length, 1, 'first transcription should have started');

  // While the first transcription is still running, the user stops the mic
  // after speaking a bit more (the "tail" utterance) -- above the 0.5s min
  // threshold but well below the auto-flush ceiling.
  const tail = Buffer.alloc(16000 * 2 * 1);
  session.feedAudio(tail);
  await ticks(2);

  session.flush();
  await ticks(2);
  assert.equal(calls.length, 1, 'tail transcription must wait for the in-flight one, not fire concurrently');

  // The first (in-flight) transcription completes.
  releases[0]();
  await ticks(3);

  assert.equal(calls.length, 2, 'tail audio must be transcribed after the in-flight request settles, not discarded');
  assert.equal(calls[1], tail.length / 2, 'tail transcription should cover exactly the retained tail samples');

  releases[1]();
  await ticks(3);

  assert.equal(
    results.filter((r) => r.type === 'stt_final').length,
    2,
    'both the initial chunk and the tail chunk should reach onResult',
  );
});
