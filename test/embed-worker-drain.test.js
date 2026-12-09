/**
 * embed-worker-client#terminateMemoryIndexWorker must not terminate the worker
 * thread MID-INFERENCE: measured 2026-09-29, doing so crashes the WHOLE process
 * (0xC0000409 on Windows). It drains in-flight embeds first, bounded.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  embedInWorker,
  embedsInFlight,
  terminateMemoryIndexWorker,
} from '../scripts/core/embed-worker-client.js';

after(async () => { try { await terminateMemoryIndexWorker(); } catch { /* */ } });

test('terminate waits for an in-flight embed, which completes instead of being killed', async () => {
  const pending = embedInWorker('the quick brown fox'); // cold start: the model load makes this take seconds
  assert.equal(embedsInFlight(), 1);
  await terminateMemoryIndexWorker();
  const vector = await pending; // rejected with 'Worker terminated' before the fix
  assert.ok(Array.isArray(vector) || ArrayBuffer.isView(vector), 'the embed must have produced a vector');
  assert.ok(vector.length > 100);
  assert.equal(embedsInFlight(), 0);
});

test('while draining, new embeds are refused instead of prolonging the drain', async () => {
  const pending = embedInWorker('first');
  const terminating = terminateMemoryIndexWorker();
  await assert.rejects(embedInWorker('late'), /shutting down/);
  await terminating;
  await pending;
  // The refusal ends with the shutdown: a later embed starts a fresh worker.
  const again = await embedInWorker('after shutdown');
  assert.ok(again.length > 100);
});

test('a drain that times out throws and leaves the worker running rather than crashing the process', async () => {
  await embedInWorker('warm the model up'); // so the batch below is queued work, not a model load
  const batch = Array.from({ length: 12 }, (_, i) => embedInWorker(`${i} ${'lorem ipsum dolor '.repeat(150)}`));
  // The timed-out drain unrefs the worker (by design), so hold the loop open ourselves.
  const keepAlive = setInterval(() => {}, 100);
  await assert.rejects(terminateMemoryIndexWorker({ drainTimeoutMs: 1 }), /still has \d+ embed\(s\) in flight/);
  const vectors = await Promise.all(batch); // the worker was NOT terminated, so these still answer
  clearInterval(keepAlive);
  assert.ok(vectors.every((v) => v.length > 100));
  await terminateMemoryIndexWorker(); // idle now: terminates cleanly
});
