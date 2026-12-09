/**
 * Turn-scoped results (Phase 4b).
 *
 * A single WebSocket carries the voice of more than one client session once the
 * wake agent stops owning a private socket: the chat composer's microphone and
 * the hands-free agent both ride the visible chat connection. `stt_final` and the
 * end-of-turn verdict are broadcast on that one connection, so without a turn id
 * the WRONG session can consume a transcript -- and one of those sessions SENDS
 * what it receives. That is the auto-send class of bug this echo exists to
 * prevent.
 *
 * The server is the only place that can attribute a result: it is what owns the
 * single streaming session per connection.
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
    startedWith: null,
    lastStream: null,
    createdSessions: [],
    async start(model) { service.startedWith = model; },
    createStreamingSession(id, opts) {
      const stream = {
        id, opts, fedAudio: [],
        feedAudio(buf) { stream.fedAudio.push(buf); },
        async flush() {},
        /** Stand in for the worker returning a transcript. */
        emit(result) { opts.onResult(result); },
      };
      service.lastStream = stream;
      service.createdSessions.push(stream);
      return stream;
    },
    removeStreamingSession() {},
  };
  return service;
}

function makeAv(extra = {}) {
  const ws = fakeWs();
  const sttService = fakeSttService();
  const av = attachRealtimeAV(ws, {
    sttService,
    ttsService: { isReady: true },
    sttConnectionId: 'turn-scope-conn',
    ...extra,
  });
  return { ws, sttService, av };
}

const FINAL = { type: 'stt_final', text: 'hello', chunkId: 'c1', timestamp: 't1' };

test('a transcript carries the turn id the client opened the turn with', async () => {
  const { ws, sttService, av } = makeAv();
  await av.handleMessage({ type: 'stt_start', config: { turnId: 7 } });
  sttService.lastStream.emit(FINAL);

  const sent = ws.sent.find((m) => m.type === 'stt_final');
  assert.ok(sent, 'the transcript reached the client');
  assert.equal(sent.turnId, 7, 'and it says which turn it belongs to');
  assert.equal(sent.text, 'hello', 'without disturbing the payload');
});

test('a partial carries it too, so live captions cannot leak between sessions', async () => {
  const { ws, sttService, av } = makeAv();
  await av.handleMessage({ type: 'stt_start', config: { turnId: 11 } });
  sttService.lastStream.emit({ type: 'stt_partial', text: 'hel' });

  const sent = ws.sent.find((m) => m.type === 'stt_partial');
  assert.equal(sent.turnId, 11);
});

test('the next turn gets the NEW id, not the previous one', async () => {
  const { ws, sttService, av } = makeAv();
  await av.handleMessage({ type: 'stt_start', config: { turnId: 1 } });
  await av.handleMessage({ type: 'stt_stop' });
  await av.handleMessage({ type: 'stt_start', config: { turnId: 2 } });
  sttService.lastStream.emit(FINAL);

  const finals = ws.sent.filter((m) => m.type === 'stt_final');
  assert.equal(finals.at(-1).turnId, 2);
});

test('a REPEAT stt_start does NOT hand the live stream to the new requester', async () => {
  // I first wrote this the other way round, asserting that ownership moved. That
  // was wrong: the audio in this stream was sent by whoever OPENED it, so the
  // transcript is theirs. Handing it to a later requester delivers one session's
  // speech to another -- and one of those sinks sends what it receives. The late
  // requester gets no transcript and times out instead: silent, but safe.
  const { ws, sttService, av } = makeAv();
  await av.handleMessage({ type: 'stt_start', config: { turnId: 3 } });
  const created = sttService.createdSessions.length;

  await av.handleMessage({ type: 'stt_start', config: { turnId: 4 } });
  assert.equal(sttService.createdSessions.length, created, 'no second stream was built');

  sttService.lastStream.emit(FINAL);
  assert.equal(ws.sent.filter((m) => m.type === 'stt_final').at(-1).turnId, 3);
});

test('an end-of-turn verdict is attributed to the same turn', async () => {
  // Otherwise a verdict answers the wrong session's question and ends a turn the
  // user is still speaking into.
  const turnService = { isReady: true, async score() { return { p: 0.9, featMs: 1, inferMs: 2 }; } };
  const { ws, av } = makeAv({ turnService });
  await av.handleMessage({ type: 'stt_start', config: { turnId: 5 } });
  av.handleBinary(Buffer.alloc(320));
  await av.handleMessage({ type: 'check_turn', id: 42 });

  const verdict = ws.sent.find((m) => m.type === 'turn');
  assert.equal(verdict.id, 42, 'echoes the check id');
  assert.equal(verdict.turnId, 5, 'and the turn it was asked about');
});

test('a verdict refused for want of audio is still attributed', async () => {
  // Every check answers -- that is what stops the client waiting on its cap --
  // so every answer needs the attribution too.
  const { ws, av } = makeAv();   // no turnService
  await av.handleMessage({ type: 'stt_start', config: { turnId: 6 } });
  await av.handleMessage({ type: 'check_turn', id: 1 });

  const verdict = ws.sent.find((m) => m.type === 'turn');
  assert.equal(verdict.complete, false);
  assert.equal(verdict.turnId, 6);
});

test('a client that sends no turn id still works, unattributed', async () => {
  // Live Assist opens turns without one: its transcripts are consumed
  // server-side, so there is no client session to attribute them to.
  const { ws, sttService, av } = makeAv();
  await av.handleMessage({ type: 'stt_start' });
  sttService.lastStream.emit(FINAL);

  const sent = ws.sent.find((m) => m.type === 'stt_final');
  assert.equal(sent.turnId, null, 'explicitly unattributed rather than absent');
});
