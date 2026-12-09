/**
 * STT streaming-mode acceptance (transcribe.cpp). Drives the REAL
 * StreamingSession + STTService streaming path (registerStream / streamFeed /
 * streamFinalize / _handleLine routing / _recoverFromHang) end to end; only the
 * Python worker's stdin/stdout line protocol (_send / _handleLine) is faked,
 * exactly like stt-soak.test.js. No real subprocess, no sleeps.
 *
 * Run: node --import tsx/esm --test test/stt-streaming.test.js
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { STTService } from '../scripts/dashboard/server/lib/stt-service.js';

const tick = () => new Promise((r) => setImmediate(r));
const SAMPLE_RATE = 16000;
const FEED_SAMPLES = SAMPLE_RATE * 0.25; // == STREAM_FEED_SAMPLES (one coalesced chunk)
const pcm = (n) => Buffer.alloc(n * 2);

function makeHarness({ requestTimeoutMs = 25 } = {}) {
  const svc = new STTService();
  svc._model = 'parakeet-unified-en-0.6b';
  svc._ready = true;
  svc._streaming = true;             // worker reported a streaming model
  svc._requestTimeoutMs = requestTimeoutMs;
  svc._proc = { kill() {} };

  let startCalls = 0;
  svc.start = async () => { startCalls++; svc._ready = true; svc._proc = { kill() {} }; };

  const sent = [];
  svc._send = (obj) => { sent.push(obj); };

  const deliver = (obj) => svc._handleLine(JSON.stringify(obj));
  return { svc, sent, deliver, startCalls: () => startCalls };
}

function makeSession(svc) {
  const events = [];
  const session = svc.createStreamingSession('conn-1', { onResult: (r) => events.push(r) });
  return { session, events };
}

test('streaming: feed emits stt_partial, finalize emits stt_final', async () => {
  const { svc, sent, deliver } = makeHarness();
  const { session, events } = makeSession(svc);

  session.feedAudio(pcm(FEED_SAMPLES));
  await tick();
  const feed = sent.find((s) => s.cmd === 'stream_feed');
  assert.ok(feed, 'a stream_feed must be sent');
  assert.equal(feed.id, 'conn-1');

  // worker streams an interim partial
  deliver({ id: 'conn-1', type: 'partial', committed: 'hello', tentative: ' wor' });
  const partial = events.find((e) => e.type === 'stt_partial');
  assert.ok(partial, 'stt_partial must reach the client');
  assert.equal(partial.text, 'hello wor');

  // turn end -> finalize
  const p = session.flush();
  await tick();
  assert.ok(sent.some((s) => s.cmd === 'stream_finalize' && s.id === 'conn-1'), 'stream_finalize sent');
  deliver({ id: 'conn-1', type: 'final', text: 'hello world' });
  await p;
  const final = events.find((e) => e.type === 'stt_final');
  assert.ok(final && final.text === 'hello world', 'stt_final carries the committed text');
});

test('streaming: a turn that produced NO text still emits a final', async () => {
  // The final is the turn's END, not just its text. The client holds the
  // connection's ONE capture stream until it arrives (a competing stt_start
  // would kill the finalize), so suppressing the empty one left the microphone
  // claimed for the client's whole 5s deferred-final timeout -- during which the
  // wake agent was refused with "the microphone is busy", naming a mic the user
  // could see was already idle.
  const { svc, sent, deliver } = makeHarness();
  const { session, events } = makeSession(svc);

  session.feedAudio(pcm(FEED_SAMPLES));
  await tick();
  const p = session.flush();
  await tick();
  assert.ok(sent.some((s) => s.cmd === 'stream_finalize'), 'stream_finalize sent');
  deliver({ id: 'conn-1', type: 'final', text: '' });   // the user said nothing
  await p;

  const final = events.find((e) => e.type === 'stt_final');
  assert.ok(final, 'an empty turn must still emit stt_final -- it ends the turn');
  assert.equal(final.text, '');
  assert.ok(final.chunkId, 'the final is a well-formed result, empty text and all');
});

test('streaming: a turn with nothing streamed at all still emits a final', async () => {
  // No audio ever reached the worker (the mic never opened, or the press was
  // instant), so there is no server-side stream to finalize -- but the turn
  // still ENDED and the client is still waiting to release the capture stream.
  const { svc } = makeHarness();
  const events = [];
  const session = svc.createStreamingSession('conn-1', { onResult: (r) => events.push(r) });

  await session.flush();   // never fed

  const final = events.find((e) => e.type === 'stt_final');
  assert.ok(final, 'an unstreamed turn must still emit stt_final');
  assert.equal(final.text, '');
});

test('streaming: a second turn re-begins (no leftover state)', async () => {
  const { svc, sent, deliver } = makeHarness();
  const { session, events } = makeSession(svc);

  session.feedAudio(pcm(FEED_SAMPLES)); await tick();
  let p = session.flush(); await tick();
  deliver({ id: 'conn-1', type: 'final', text: 'turn one' }); await p;

  session.feedAudio(pcm(FEED_SAMPLES)); await tick();
  deliver({ id: 'conn-1', type: 'partial', committed: 'turn', tentative: ' two' });
  p = session.flush(); await tick();
  deliver({ id: 'conn-1', type: 'final', text: 'turn two' }); await p;

  const finals = events.filter((e) => e.type === 'stt_final').map((e) => e.text);
  assert.deepEqual(finals, ['turn one', 'turn two']);
  assert.equal(sent.filter((s) => s.cmd === 'stream_feed').length, 2);
});

test('streaming: a wedged finalize recovers the worker (no silent hang)', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const h = makeHarness({ requestTimeoutMs: 25 });
    const { session, events } = makeSession(h.svc);
    session.feedAudio(pcm(FEED_SAMPLES)); await tick();
    const p = session.flush(); // finalize will hang; error surfaces as stt_error
    await tick();
    mock.timers.tick(30); // cross the finalize watchdog
    await p;
    assert.ok(h.startCalls() >= 1, 'a hung finalize must SIGKILL+respawn the worker');
    const err = events.find((e) => e.type === 'stt_error');
    assert.ok(err, 'client is told, out loud');
    assert.match(err.message, /finalize timeout/i);
    // And the turn still ENDS with a final: a degraded one, so the client can
    // keep what it showed instead of losing the turn on its own timer.
    const finals = events.filter((e) => e.type === 'stt_final');
    assert.equal(finals.length, 1, 'a wedged finalize still ends the turn with exactly one final');
    assert.equal(finals[0].reason, 'finalize_failed');
  } finally {
    mock.timers.reset();
  }
});

test('destroy resets the worker stream and unregisters (no cross-contamination)', async () => {
  const { svc, sent } = makeHarness();
  const { session } = makeSession(svc);
  session.feedAudio(pcm(FEED_SAMPLES)); await tick();
  session.destroy();
  assert.ok(sent.some((s) => s.cmd === 'stream_reset' && s.id === 'conn-1'),
    'destroy must reset the worker stream so the next turn begins clean');
  assert.ok(!svc._streamHandlers.has('conn-1'), 'partial handler unregistered');
});

test('removeStreamingSession(id, session) ignores a stale caller', async () => {
  const { svc } = makeHarness();
  const s1 = svc.createStreamingSession('conn-1', { onResult() {} });
  const s2 = svc.createStreamingSession('conn-1', { onResult() {} }); // newer session, same id
  svc.removeStreamingSession('conn-1', s1); // a stale stt_stop for s1
  assert.equal(svc._streamingSessions.get('conn-1'), s2, 'the newer session survives a stale stop');
  assert.equal(s2._destroyed, false);
});

test('non-streaming model keeps the batch path (no stream_feed)', async () => {
  const { svc, sent } = makeHarness();
  svc._streaming = false; // whisper / onnx-asr / parakeet-v3
  svc.transcribe = async () => ({ text: 'batch result', duration_ms: 5 });
  const { session, events } = makeSession(svc);

  session.feedAudio(pcm(SAMPLE_RATE * 1)); // 1s, under auto-flush
  await session.flush();
  assert.ok(!sent.some((s) => s.cmd === 'stream_feed'), 'batch path must NOT stream_feed');
  assert.ok(events.some((e) => e.type === 'stt_final' && e.text === 'batch result'));
});

test('a DISCARDED turn is marked with a reason and logged loudly', async () => {
  // The defect this pins (2026-08-18): the worker answers an empty final when it
  // has no live stream or the session was preempted, and that used to arrive as a
  // bare empty string -- byte-identical to a quiet turn. The wake agent chirped,
  // the user spoke, the partials were correct, and the turn vanished with nothing
  // logged anywhere. `reason` is what makes the two distinguishable.
  const { svc, deliver } = makeHarness();
  const { session, events } = makeSession(svc);
  const errors = [];
  const restore = mock.method(console, 'error', (...args) => { errors.push(args.join(' ')); });

  session.feedAudio(pcm(FEED_SAMPLES));
  await tick();
  deliver({ id: 'conn-1', type: 'partial', committed: 'hello world', tentative: '' });

  const p = session.flush();
  await tick();
  deliver({ id: 'conn-1', type: 'final', text: '', reason: 'no_stream' });
  await p;
  restore.mock.restore();

  const final = events.find((e) => e.type === 'stt_final');
  assert.ok(final, 'the turn must still END -- the client holds the capture stream until it does');
  assert.equal(final.text, '');
  assert.equal(final.reason, 'no_stream', 'the discard reason must reach the client');
  assert.ok(errors.some((l) => l.includes('conn-1') && l.includes('no_stream')),
    'a discarded turn must leave one loud line naming the session and the reason');
});

test('a genuinely SILENT turn carries no reason and logs nothing', async () => {
  // Silence is a legitimate outcome. Marking it would put an error on every quiet
  // turn, which is how a guard becomes noise the user learns to ignore.
  const { svc, deliver } = makeHarness();
  const { session, events } = makeSession(svc);
  const errors = [];
  const restore = mock.method(console, 'error', (...args) => { errors.push(args.join(' ')); });

  session.feedAudio(pcm(FEED_SAMPLES));
  await tick();
  const p = session.flush();
  await tick();
  deliver({ id: 'conn-1', type: 'final', text: '' });
  await p;
  restore.mock.restore();

  const final = events.find((e) => e.type === 'stt_final');
  assert.ok(final, 'a silent turn still ends');
  assert.equal(final.text, '');
  assert.equal(final.reason, undefined, 'ordinary silence must NOT be marked as a fault');
  assert.equal(errors.length, 0, 'ordinary silence must not log an error');
});
