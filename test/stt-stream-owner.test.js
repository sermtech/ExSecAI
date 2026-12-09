/**
 * Who holds the worker's ONE live stream (STTService#liveStreamOwner).
 *
 * The worker's stream_feed preempts: the last session to feed wins and the
 * previous owner's utterance is discarded. Desk dictation's live preview
 * (docs/plans/2026-10-29-live-preview-everywhere.md, option R1) may only take
 * the stream when nobody holds it, so the service mirrors the worker's owner.
 * Only the worker's line protocol is faked, as in stt-streaming.test.js.
 *
 * Run: npx tsx --test test/stt-stream-owner.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { STTService, STREAM_OWNER_IDLE_MS } from '../scripts/dashboard/server/lib/stt-service.js';

const pcm = (n) => Buffer.alloc(n * 2);

function makeHarness() {
  const svc = new STTService();
  svc._model = 'parakeet-unified-en-0.6b';
  svc._ready = true;
  svc._streaming = true;
  svc._requestTimeoutMs = 25;
  svc._proc = { kill() {} };
  svc.start = async () => { svc._ready = true; svc._proc = { kill() {} }; };
  let now = 1_000_000;
  svc._now = () => now;
  const sent = [];
  svc._send = (obj) => { sent.push(obj); };
  const deliver = (obj) => svc._handleLine(JSON.stringify(obj));
  return { svc, sent, deliver, advance: (ms) => { now += ms; } };
}

test('nobody holds the stream until a session feeds; the last feeder holds it', async () => {
  const { svc } = makeHarness();
  assert.equal(svc.liveStreamOwner(), null);
  await svc.streamFeed('conn-1', pcm(160), 160);
  assert.equal(svc.liveStreamOwner(), 'conn-1');
  await svc.streamFeed('desk-1', pcm(160), 160);
  assert.equal(svc.liveStreamOwner(), 'desk-1', 'the worker preempts: last feeder wins');
});

test('the owner is set synchronously when the worker is ready (no await before the check matters)', () => {
  const { svc } = makeHarness();
  void svc.streamFeed('conn-1', pcm(160), 160);
  assert.equal(svc.liveStreamOwner(), 'conn-1');
});

test("a reset releases the owner's stream; someone else's reset does not", async () => {
  const { svc } = makeHarness();
  await svc.streamFeed('conn-1', pcm(160), 160);
  svc.streamReset('desk-1');
  assert.equal(svc.liveStreamOwner(), 'conn-1', 'the worker ignores a non-owner reset, so must we');
  svc.streamReset('conn-1');
  assert.equal(svc.liveStreamOwner(), null);
});

test('the owner stays busy while its finalize is in flight, and is free once the final arrives', async () => {
  const { svc, deliver } = makeHarness();
  svc.registerStream('conn-1', { onPartial() {}, onError() {} });
  await svc.streamFeed('conn-1', pcm(160), 160);
  const p = svc.streamFinalize('conn-1');
  assert.equal(svc.liveStreamOwner(), 'conn-1');
  deliver({ id: 'conn-1', type: 'final', text: 'hello' });
  await p;
  assert.equal(svc.liveStreamOwner(), null);
});

test('a worker stream error for the owner frees it (the worker reset its stream)', async () => {
  const { svc, deliver } = makeHarness();
  svc.registerStream('conn-1', { onPartial() {}, onError() {} });
  await svc.streamFeed('conn-1', pcm(160), 160);
  deliver({ id: 'conn-1', error: 'stream_feed failed: boom' });
  assert.equal(svc.liveStreamOwner(), null);
});

test('unregistering the owner frees it; unregistering another id does not', async () => {
  const { svc } = makeHarness();
  await svc.streamFeed('conn-1', pcm(160), 160);
  svc.unregisterStream('desk-1');
  assert.equal(svc.liveStreamOwner(), 'conn-1');
  svc.unregisterStream('conn-1');
  assert.equal(svc.liveStreamOwner(), null);
});

test('a worker kill or shutdown frees it (a new worker has no stream)', async () => {
  const hung = makeHarness();
  await hung.svc.streamFeed('conn-1', pcm(160), 160);
  hung.svc._ensureReady = async () => {};
  hung.svc._recoverFromHang();
  assert.equal(hung.svc.liveStreamOwner(), null);

  const down = makeHarness();
  await down.svc.streamFeed('conn-1', pcm(160), 160);
  down.svc.shutdown();
  assert.equal(down.svc.liveStreamOwner(), null);
});

test('an owner that stopped feeding for the idle window is abandoned, unless its finalize is pending', async () => {
  const { svc, advance } = makeHarness();
  await svc.streamFeed('conn-1', pcm(160), 160);
  advance(STREAM_OWNER_IDLE_MS);
  assert.equal(svc.liveStreamOwner(), 'conn-1', 'exactly the window is still busy');
  advance(1);
  assert.equal(svc.liveStreamOwner(), null);

  const f = makeHarness();
  f.svc.registerStream('conn-1', { onPartial() {}, onError() {} });
  await f.svc.streamFeed('conn-1', pcm(160), 160);
  void f.svc.streamFinalize('conn-1').catch(() => {});
  f.advance(STREAM_OWNER_IDLE_MS + 1);
  assert.equal(f.svc.liveStreamOwner(), 'conn-1', 'a pending finalize is not abandonment');
  f.svc.unregisterStream('conn-1');
});

test('canStream: only a ready worker with a streaming model', () => {
  const { svc } = makeHarness();
  assert.equal(svc.canStream, true);
  svc._streaming = false;
  assert.equal(svc.canStream, false);
  svc._streaming = true;
  svc._ready = false;
  assert.equal(svc.canStream, false);
});
