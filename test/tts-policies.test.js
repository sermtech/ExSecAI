// L2 of the speech-engine architecture (docs/plans/2026-10-29-pocket-tts-rust-engine.md):
// the engine-agnostic policies, extracted ONCE from the kokoro TTSService so the
// pocket engine uses the same rules. The kokoro suites (test/tts-*.test.js) pin
// that the extraction changed nothing; these pin the modules on their own.
import { test, mock } from 'node:test';
import assert from 'node:assert';
import { PriorityLane } from '../scripts/dashboard/server/lib/tts/policies/priority-lane.js';
import { IdleRelease } from '../scripts/dashboard/server/lib/tts/policies/idle-release.js';
import { armLiveDeadline } from '../scripts/dashboard/server/lib/tts/policies/live-deadline.js';
import { trimEdgeSilence, DEFAULT_EDGE_TRIM } from '../scripts/dashboard/server/lib/tts/policies/edge-silence.js';
import * as sentenceStream from '../scripts/dashboard/server/lib/tts-sentence-stream.js';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const tick = () => new Promise((r) => setImmediate(r));

// ---- PriorityLane -------------------------------------------------------------

test('a background job waits while a live call is in flight, then runs', async () => {
  const ran = [];
  const live = deferred();
  const lane = new PriorityLane(async (text) => { ran.push(text); return text.toUpperCase(); });
  const liveCall = lane.runLive(() => live.promise);
  const bg = lane.enqueueBackground('cue', {});
  await tick();
  assert.deepEqual(ran, [], 'nothing background runs during a live call');
  live.resolve('done');
  assert.equal(await liveCall, 'done');
  assert.equal(await bg, 'CUE');
});

test('only one background job is on the engine at a time', async () => {
  let running = 0, peak = 0;
  const lane = new PriorityLane(async () => { running++; peak = Math.max(peak, running); await tick(); running--; });
  await Promise.all([lane.enqueueBackground('a', {}), lane.enqueueBackground('b', {}), lane.enqueueBackground('c', {})]);
  assert.equal(peak, 1);
});

test('a live stream holds the lane until the consumer is done', async () => {
  const ran = [];
  const lane = new PriorityLane(async (t) => { ran.push(t); });
  async function* gen() { yield 1; yield 2; }
  const it = lane.runLiveStream(() => gen());
  // A generator body starts on the first next(): the stream is live from then on
  // (TTSService.synthesizeStream behaved exactly so before the extraction).
  assert.deepEqual((await it.next()).value, 1);
  const bg = lane.enqueueBackground('cue', {});
  await tick();
  assert.deepEqual(ran, [], 'background waits between chunks of a live stream');
  await it.return();
  await bg;
  assert.deepEqual(ran, ['cue']);
});

test('a queued background job aborted before dispatch never runs', async () => {
  const ran = [];
  const live = deferred();
  const lane = new PriorityLane(async (t) => { ran.push(t); });
  const liveCall = lane.runLive(() => live.promise);
  const ac = new AbortController();
  const bg = lane.enqueueBackground('cue', {}, ac.signal);
  ac.abort();
  await assert.rejects(bg, (e) => e.name === 'AbortError');
  live.resolve();
  await liveCall;
  await tick();
  assert.deepEqual(ran, []);
});

test('drop() rejects every queued job with the reason', async () => {
  const live = deferred();
  const lane = new PriorityLane(async () => {});
  const liveCall = lane.runLive(() => live.promise);
  const bg = lane.enqueueBackground('cue', {});
  lane.drop('released');
  await assert.rejects(bg, /released/);
  live.resolve();
  await liveCall;
});

// ---- IdleRelease ----------------------------------------------------------------

test('IdleRelease fires once after the quiet period, and re-arming postpones it', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const fired = [];
    const idle = new IdleRelease(1000, (reason) => fired.push(reason));
    idle.arm();
    mock.timers.tick(900);
    idle.arm();
    mock.timers.tick(900);
    assert.deepEqual(fired, []);
    mock.timers.tick(100);
    assert.deepEqual(fired, ['idle 1000ms']);
  } finally {
    mock.timers.reset();
  }
});

test('IdleRelease with 0 ms never arms, and cancel() stops a pending release', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const fired = [];
    new IdleRelease(0, () => fired.push('x')).arm();
    const idle = new IdleRelease(500, () => fired.push('y'));
    idle.arm();
    idle.cancel();
    mock.timers.tick(10_000);
    assert.deepEqual(fired, []);
  } finally {
    mock.timers.reset();
  }
});

// ---- live deadline and edge silence -------------------------------------------

test('armLiveDeadline fires at the budget when the loop never stalls', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let fired = false;
    armLiveDeadline(1000, () => { fired = true; });
    mock.timers.tick(999);
    assert.equal(fired, false);
    mock.timers.tick(1);
    assert.equal(fired, true);
  } finally {
    mock.timers.reset();
  }
});

test('armLiveDeadline disarm prevents the call', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let fired = false;
    const disarm = armLiveDeadline(1000, () => { fired = true; });
    disarm();
    mock.timers.tick(5000);
    assert.equal(fired, false);
  } finally {
    mock.timers.reset();
  }
});

test('edge-silence is the ONE trim: the old module re-exports the same function', () => {
  assert.equal(sentenceStream.trimEdgeSilence, trimEdgeSilence);
  assert.equal(sentenceStream.DEFAULT_EDGE_TRIM, DEFAULT_EDGE_TRIM);
});
