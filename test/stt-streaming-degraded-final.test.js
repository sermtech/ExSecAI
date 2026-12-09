/**
 * A FAILED FINALIZE STILL ENDS THE TURN -- WITH THE WORDS THE USER SAW.
 *
 * Design: docs/plans/2026-10-08-voice-turn-limbo-design.md, sections 1.4 and 3.4.
 * When the worker's finalize fails (the 30 s watchdog -> _recoverFromHang path,
 * or a worker stream error while the finalize is pending), the client used to
 * receive `stt_error` ONLY and no `stt_final`, so the turn settled on the
 * client's timer and the dictation vanished. Measured 2026-10-08: a finalize
 * took 18.7 s and its 179 chars landed after the client had given up. The
 * session now remembers the turn's last partial and emits it as a DEGRADED final
 * (`reason: 'finalize_failed'`), which the client preserves and never delivers.
 *
 * Drives the REAL StreamingSession + STTService; only the worker's line
 * protocol is faked, as in stt-streaming.test.js.
 *
 * Run: node --import tsx/esm --test test/stt-streaming-degraded-final.test.js
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { STTService } from '../scripts/dashboard/server/lib/stt-service.js';
import { attachRealtimeAV } from '../scripts/dashboard/server/lib/realtime-av.js';
import { configureVoiceTrace } from '../scripts/dashboard/server/lib/voice-trace.js';

const tick = () => new Promise((r) => setImmediate(r));
const FEED_SAMPLES = 16000 * 0.25; // == STREAM_FEED_SAMPLES (one coalesced chunk)
const pcm = (n) => Buffer.alloc(n * 2);

function makeHarness({ requestTimeoutMs = 25 } = {}) {
  const svc = new STTService();
  svc._model = 'parakeet-unified-en-0.6b';
  svc._ready = true;
  svc._streaming = true;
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

/** Feed, show a partial, flush, then let the finalize watchdog fire. */
async function wedgedTurn(h, session, partial) {
  session.feedAudio(pcm(FEED_SAMPLES)); await tick();
  if (partial) h.deliver({ id: 'conn-1', type: 'partial', ...partial });
  const p = session.flush();
  await tick();
  mock.timers.tick(30); // cross the 25 ms finalize watchdog
  await p;
}

const finals = (events) => events.filter((e) => e.type === 'stt_final');

test('(a) a wedged finalize emits ONE degraded final carrying the last partial, plus stt_error', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const quiet = mock.method(console, 'error', () => {});
  try {
    const h = makeHarness();
    const { session, events } = makeSession(h.svc);
    await wedgedTurn(h, session, { committed: 'please book the', tentative: ' room' });

    const f = finals(events);
    assert.equal(f.length, 1, 'exactly one final per turn end');
    assert.equal(f[0].text, 'please book the room', 'the last partial the user saw is the text');
    assert.equal(f[0].reason, 'finalize_failed');
    assert.ok(events.some((e) => e.type === 'stt_error' && /finalize timeout/i.test(e.message)),
      'the error report is kept beside the final');
    assert.ok(h.startCalls() >= 1, 'the worker is still recovered');
  } finally {
    quiet.mock.restore();
    mock.timers.reset();
  }
});

test('(a) a late worker answer after the watchdog does NOT produce a second final', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const quiet = mock.method(console, 'error', () => {});
  try {
    const h = makeHarness();
    const { session, events } = makeSession(h.svc);
    await wedgedTurn(h, session, { committed: 'hello', tentative: '' });
    h.deliver({ id: 'conn-1', type: 'final', text: 'hello there' }); // the 18.7 s answer
    await tick();
    assert.equal(finals(events).length, 1);
  } finally {
    quiet.mock.restore();
    mock.timers.reset();
  }
});

test('(a) a worker stream error during the finalize is a degraded final too', async () => {
  const quiet = mock.method(console, 'error', () => {});
  try {
    const h = makeHarness();
    const { session, events } = makeSession(h.svc);
    session.feedAudio(pcm(FEED_SAMPLES)); await tick();
    h.deliver({ id: 'conn-1', type: 'partial', committed: 'send the report', tentative: '' });
    const p = session.flush();
    await tick();
    h.deliver({ id: 'conn-1', error: 'stream_finalize failed: boom' });
    await p;
    const f = finals(events);
    assert.equal(f.length, 1);
    assert.equal(f[0].text, 'send the report');
    assert.equal(f[0].reason, 'finalize_failed');
    assert.ok(events.some((e) => e.type === 'stt_error'));
  } finally {
    quiet.mock.restore();
  }
});

test('(b) a normal finalize emits one final with NO reason', async () => {
  const h = makeHarness();
  const { session, events } = makeSession(h.svc);
  session.feedAudio(pcm(FEED_SAMPLES)); await tick();
  h.deliver({ id: 'conn-1', type: 'partial', committed: 'hello wor', tentative: '' });
  const p = session.flush(); await tick();
  h.deliver({ id: 'conn-1', type: 'final', text: 'hello world' });
  await p;
  const f = finals(events);
  assert.equal(f.length, 1);
  assert.equal(f[0].text, 'hello world', 'the decode wins over the partial');
  assert.equal(f[0].reason, undefined);
  assert.ok(!events.some((e) => e.type === 'stt_error'));
});

test('(c) a failure in the NEXT turn emits empty text, not the previous turn\'s partial', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const quiet = mock.method(console, 'error', () => {});
  try {
    const h = makeHarness();
    const { session, events } = makeSession(h.svc);
    // Turn 1 ends normally after a partial.
    session.feedAudio(pcm(FEED_SAMPLES)); await tick();
    h.deliver({ id: 'conn-1', type: 'partial', committed: 'turn one words', tentative: '' });
    const p1 = session.flush(); await tick();
    h.deliver({ id: 'conn-1', type: 'final', text: 'turn one words' });
    await p1;
    // Turn 2 shows no partial and wedges.
    await wedgedTurn(h, session, null);
    const f = finals(events);
    assert.equal(f.length, 2);
    assert.equal(f[1].text, '', 'a previous turn\'s words must never be attributed to this one');
    assert.equal(f[1].reason, 'finalize_failed');
  } finally {
    quiet.mock.restore();
    mock.timers.reset();
  }
});

test('(c) a failure after a failed turn does not repeat that turn\'s partial', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const quiet = mock.method(console, 'error', () => {});
  try {
    const h = makeHarness();
    const { session, events } = makeSession(h.svc);
    await wedgedTurn(h, session, { committed: 'first', tentative: '' });
    await tick();
    await wedgedTurn(h, session, null);
    const f = finals(events);
    assert.deepEqual(f.map((e) => [e.text, e.reason]), [['first', 'finalize_failed'], ['', 'finalize_failed']]);
  } finally {
    quiet.mock.restore();
    mock.timers.reset();
  }
});

test('the degraded final reaches the voice trace as final_emitted with its reason', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-degraded-'));
  configureVoiceTrace(dir);
  mock.timers.enable({ apis: ['setTimeout'] });
  const quiet = mock.method(console, 'error', () => {});
  const quietLog = mock.method(console, 'log', () => {});
  try {
    const h = makeHarness();
    const sentToClient = [];
    const ws = { readyState: 1, OPEN: 1, bufferedAmount: 0, send(raw) { sentToClient.push(JSON.parse(raw)); } };
    const av = attachRealtimeAV(ws, {
      sttService: h.svc, ttsService: { isReady: true }, sttConnectionId: 'conn-1',
    });
    await av.handleMessage({ type: 'stt_start', config: { turnId: 7 } });
    av.handleBinary(pcm(FEED_SAMPLES)); await tick();
    h.deliver({ id: 'conn-1', type: 'partial', committed: 'kept words', tentative: '' });
    const stop = av.handleMessage({ type: 'stt_stop' });
    await tick(); await tick();
    mock.timers.tick(30);
    await stop;

    const wireFinals = sentToClient.filter((m) => m.type === 'stt_final');
    assert.equal(wireFinals.length, 1);
    assert.equal(wireFinals[0].turnId, 7);
    assert.equal(wireFinals[0].text, 'kept words');
    assert.equal(wireFinals[0].reason, 'finalize_failed');

    const lines = fs.readFileSync(path.join(dir, 'voice-trace.log'), 'utf8')
      .trim().split('\n').map((l) => JSON.parse(l));
    const emitted = lines.filter((l) => l.stage === 'final_emitted');
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].reason, 'finalize_failed');
    assert.equal(emitted[0].turnId, 7);
    assert.equal(emitted[0].chars, 'kept words'.length);
  } finally {
    quiet.mock.restore();
    quietLog.mock.restore();
    mock.timers.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
