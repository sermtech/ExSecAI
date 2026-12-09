/**
 * An stt_stop for a turn whose stream no longer exists is ANSWERED.
 *
 * Design: docs/plans/2026-10-08-voice-turn-limbo-design.md, section 3.3. When a
 * socket dies while the client is `stopping`, the server destroys the old stream
 * on close and the stop (and its final) are lost. The client re-sends `stt_stop`
 * for the turn it still owns after the reconnect; the new connection has no
 * stream, and before this it answered NOTHING, so the client could only wait out
 * a timer. It now answers one empty `stt_final` with `reason: 'no_stream'` for
 * the echoed turnId -- a classified loss instead of silence.
 *
 * Run: node --import tsx/esm --test test/realtime-av-stop-no-stream.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { attachRealtimeAV } from '../scripts/dashboard/server/lib/realtime-av.js';
import { configureVoiceTrace } from '../scripts/dashboard/server/lib/voice-trace.js';

function fakeWs() {
  return { readyState: 1, OPEN: 1, bufferedAmount: 0, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } };
}

function fakeSttService() {
  const service = {
    isReady: true,
    lastStream: null,
    async start() {},
    createStreamingSession(id, opts) {
      const stream = {
        flushed: 0,
        feedAudio() {},
        // A live stream's flush emits its own final through onResult.
        async flush() { stream.flushed++; opts.onResult({ type: 'stt_final', text: 'live words', chunkId: 'c1', timestamp: 't' }); },
      };
      service.lastStream = stream;
      return stream;
    },
    removeStreamingSession() {},
  };
  return service;
}

function makeAv() {
  const ws = fakeWs();
  const sttService = fakeSttService();
  const av = attachRealtimeAV(ws, { sttService, ttsService: { isReady: true }, sttConnectionId: 'nostream-conn' });
  return { ws, sttService, av };
}

const finals = (ws) => ws.sent.filter((m) => m.type === 'stt_final');

test('(d) stt_stop with no stream answers ONE empty final, reason no_stream, echoing the turnId', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'av-nostream-'));
  configureVoiceTrace(dir);
  try {
    const { ws, av } = makeAv();
    await av.handleMessage({ type: 'stt_stop', turnId: 42 });
    const f = finals(ws);
    assert.equal(f.length, 1);
    assert.equal(f[0].text, '');
    assert.equal(f[0].reason, 'no_stream');
    assert.equal(f[0].turnId, 42);
    assert.equal(typeof f[0].chunkId, 'string');
    assert.equal(typeof f[0].timestamp, 'string');

    const lines = fs.readFileSync(path.join(dir, 'voice-trace.log'), 'utf8')
      .trim().split('\n').map((l) => JSON.parse(l));
    const stop = lines.find((l) => l.stage === 'stt_stop');
    assert.ok(stop && stop.hadStream === false && stop.turnId === 42, 'the stop is traced against the echoed turn');
    const emitted = lines.filter((l) => l.stage === 'final_emitted');
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].reason, 'no_stream');
    assert.equal(emitted[0].turnId, 42);
    assert.equal(emitted[0].chars, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('(d) a stop after the live stream was already stopped is answered with no_stream for that turn', async () => {
  const { ws, av } = makeAv();
  await av.handleMessage({ type: 'stt_start', config: { turnId: 5 } });
  await av.handleMessage({ type: 'stt_stop' });
  await av.handleMessage({ type: 'stt_stop', turnId: 5 });
  assert.deepEqual(finals(ws).map((m) => [m.text, m.reason ?? null, m.turnId]),
    [['live words', null, 5], ['', 'no_stream', 5]]);
});

test('(d) a bare stt_stop with no stream and no turn id falls back to the last turn id', async () => {
  const { ws, av } = makeAv();
  await av.handleMessage({ type: 'stt_stop' });
  const f = finals(ws);
  assert.equal(f.length, 1);
  assert.equal(f[0].reason, 'no_stream');
  assert.equal(f[0].turnId, null);
});

test('a LIVE stream stop is unchanged: one final from the stream, no reason, the stream\'s turnId', async () => {
  const { ws, sttService, av } = makeAv();
  await av.handleMessage({ type: 'stt_start', config: { turnId: 9 } });
  // A stop carrying a DIFFERENT id must not re-attribute the live stream's final.
  await av.handleMessage({ type: 'stt_stop', turnId: 999 });
  assert.equal(sttService.lastStream.flushed, 1);
  assert.deepEqual(finals(ws).map((m) => [m.text, m.reason ?? null, m.turnId]), [['live words', null, 9]]);
});
