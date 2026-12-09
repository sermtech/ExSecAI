/**
 * stt_accepted: the server acknowledges stt_start IMMEDIATELY (before the model
 * load) and echoes the turnId; stt_ready carries the turnId too. TTS is
 * pre-warmed fire-and-forget when allowed and not ready.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { attachRealtimeAV } from '../scripts/dashboard/server/lib/realtime-av.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

function fakeWs() {
  const sent = [];
  return {
    readyState: 1, OPEN: 1, sent,
    send(payload) {
      if (typeof payload === 'string') sent.push(JSON.parse(payload));
      else sent.push({ __binary: true, payload });
    },
  };
}

function slowStt() {
  let release;
  const loaded = new Promise((r) => { release = r; });
  const stream = { feedAudio() {}, async flush() { return { text: '' }; } };
  return {
    release, isReady: false,
    async start() { await loaded; },
    createStreamingSession() { return stream; },
    removeStreamingSession() {},
  };
}

test('stt_accepted is sent before a slow start finishes, then stt_ready, both with turnId', async () => {
  const ws = fakeWs();
  const svc = slowStt();
  const av = attachRealtimeAV(ws, { sttService: svc, sttConnectionId: 'c1' });
  const started = av.handleMessage({ type: 'stt_start', config: { turnId: 7 } });
  await tick();
  assert.deepEqual(ws.sent, [{ type: 'stt_accepted', turnId: 7 }]);
  svc.release();
  await started;
  assert.deepEqual(ws.sent.map((m) => m.type), ['stt_accepted', 'stt_ready']);
  assert.equal(ws.sent[1].turnId, 7);

  // Idempotent repeat is acknowledged again.
  await av.handleMessage({ type: 'stt_start', config: { turnId: 7 } });
  assert.deepEqual(ws.sent.slice(2).map((m) => m.type), ['stt_accepted', 'stt_ready']);
  assert.equal(ws.sent[3].turnId, 7);
});

test('stt_start pre-warms TTS once when allowed and not ready; never when disabled', async () => {
  for (const [allowed, expected] of [[true, 1], [false, 0]]) {
    const ws = fakeWs();
    const svc = slowStt();
    svc.release();
    let starts = 0;
    const tts = {
      isReady: false, get isAllowed() { return allowed; },
      start() { starts++; return Promise.reject(new Error('boom')); },
    };
    const av = attachRealtimeAV(ws, { sttService: svc, ttsService: tts, sttConnectionId: 'c2' });
    await av.handleMessage({ type: 'stt_start', config: { turnId: 1 } });
    assert.equal(starts, expected, `allowed=${allowed}`);
    assert.equal(ws.sent.at(-1).type, 'stt_ready', 'a failing pre-warm never reaches the STT path');
  }
});
