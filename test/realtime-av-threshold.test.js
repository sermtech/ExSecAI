/**
 * The end-of-turn threshold must come from the live voice config, not a constant.
 *
 * `endpoint.threshold` has been storable and servable since the voice config was
 * introduced, but the verdict in realtime-av.js compared against the hard
 * DEFAULT_TURN_THRESHOLD and no socket setup ever passed anything else -- so the
 * stored value was dead at runtime. It happened to equal the constant (0.6), so
 * nothing was visibly broken; a settings UI exposing it would have been a lie.
 *
 * It is read PER CHECK rather than captured at attach time, so changing the
 * setting applies at the next pause instead of requiring a reconnect.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachRealtimeAV } from '../scripts/dashboard/server/lib/realtime-av.js';

function fakeWs() {
  return { readyState: 1, sent: [], bufferedAmount: 0, send(raw) { this.sent.push(JSON.parse(raw)); } };
}

function fakeSttService() {
  const service = {
    isReady: true,
    lastStream: null,
    async start() {},
    createStreamingSession(id, opts) {
      const stream = { id, opts, feedAudio() {}, async flush() {} };
      service.lastStream = stream;
      return stream;
    },
    removeStreamingSession() {},
  };
  return service;
}

/** A turn service that always scores the same probability. */
function fakeTurnService(p) {
  return { isReady: true, async score() { return { p, featMs: 1, inferMs: 2 }; } };
}

async function scoreWith(p, extra) {
  const ws = fakeWs();
  const av = attachRealtimeAV(ws, {
    sttService: fakeSttService(),
    ttsService: null,
    turnService: fakeTurnService(p),
    sttConnectionId: 'threshold-test',
    ...extra,
  });
  await av.handleMessage({ type: 'stt_start', config: { turnId: 1 } });
  av.handleBinary(Buffer.alloc(320));
  await av.handleMessage({ type: 'check_turn', id: 7 });
  return ws.sent.find((m) => m.type === 'turn');
}

test('a stored threshold BELOW the score completes the turn', async () => {
  const verdict = await scoreWith(0.5, { getTurnThreshold: () => 0.45 });
  assert.equal(verdict.complete, true, 'p=0.5 >= threshold 0.45 must complete');
  assert.equal(verdict.p, 0.5, 'the raw score still travels for diagnostics');
});

test('a stored threshold ABOVE the score keeps the turn open', async () => {
  const verdict = await scoreWith(0.5, { getTurnThreshold: () => 0.6 });
  assert.equal(verdict.complete, false, 'p=0.5 < threshold 0.6 must keep going');
});

test('the threshold is read per check, so a settings change needs no reconnect', async () => {
  // One attached connection, one turn service, a threshold that moves between
  // checks: the second verdict must reflect the new value.
  const ws = fakeWs();
  let threshold = 0.9;
  const av = attachRealtimeAV(ws, {
    sttService: fakeSttService(),
    ttsService: null,
    turnService: fakeTurnService(0.5),
    sttConnectionId: 'threshold-live',
    getTurnThreshold: () => threshold,
  });
  await av.handleMessage({ type: 'stt_start', config: { turnId: 2 } });
  av.handleBinary(Buffer.alloc(320));

  await av.handleMessage({ type: 'check_turn', id: 1 });
  assert.equal(ws.sent.find((m) => m.type === 'turn' && m.id === 1).complete, false);

  threshold = 0.4;                       // the user drags the slider
  await av.handleMessage({ type: 'check_turn', id: 2 });
  assert.equal(
    ws.sent.find((m) => m.type === 'turn' && m.id === 2).complete,
    true,
    'the same connection must honour the new threshold without reattaching',
  );
});

test('without a getter the shipped default still applies', async () => {
  // Back-compat for every existing caller and test: no getter means 0.6.
  assert.equal((await scoreWith(0.7)).complete, true);
  assert.equal((await scoreWith(0.5)).complete, false);
});
