/**
 * Screen frames arriving on the Live Assist socket.
 *
 * Frames travel as JSON, NOT as tagged binary. The binary channel on this
 * socket is untagged PCM16 today (live-assist-handler.js routes everything
 * binary to av.handleBinary), so introducing a discriminator byte means picking
 * a magic value that arbitrary audio could legitimately contain. Base64 costs
 * 33% on a lane carrying a handful of frames per turn; ambiguity costs a turn.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setupLiveAssistWebSocket } from '../scripts/dashboard/server/ws/live-assist-handler.js';

/** A socket that records what the server sent back. */
function fakeWs() {
  const ws = new EventEmitter();
  ws.sent = [];
  ws.readyState = 1;            // WebSocket.OPEN, which safeSend checks
  ws.send = (raw) => { ws.sent.push(JSON.parse(raw)); };
  return ws;
}

/** Boot the handler and hand back a connected socket. */
function connect(services = {}) {
  const { wss } = setupLiveAssistWebSocket(process.cwd(), services);
  const ws = fakeWs();
  wss.emit('connection', ws);
  return ws;
}

/**
 * The socket handler is async (it awaits av.handleMessage before its switch),
 * so a test that asserts straight after emit() is asserting on a turn that has
 * not happened yet.
 */
const send = async (ws, msg) => {
  ws.emit('message', Buffer.from(JSON.stringify(msg)), false);
  await new Promise((r) => setImmediate(r));
};
const b64 = (s) => Buffer.from(s).toString('base64');

const frameMsg = (extra = {}) => ({
  type: 'screen_frame',
  data: b64('pretend-jpeg'),
  mimeType: 'image/jpeg',
  source: 'screen',
  capturedAt: 1700000000000,
  ...extra,
});

test('a screen_frame is accepted and acknowledged', async () => {
  const ws = connect();
  await send(ws, frameMsg());
  const ack = ws.sent.find((m) => m.type === 'frame_ack');
  assert.ok(ack, 'the sharer needs to know frames are landing');
  assert.equal(ack.buffered, 1);
});

test('a screen_frame never reaches the audio path', async () => {
  // The failure this prevents is silent: a frame fed to feedAudio is not an
  // error anywhere, it just corrupts the utterance being transcribed.
  let audioBytes = 0;
  const ws = connect({
    sttService: {
      start: async () => {},
      createStreamingSession: () => ({
        feedAudio: (b) => { audioBytes += b.length; },
        flush: async () => {},
      }),
      removeStreamingSession: () => {},
    },
  });
  await send(ws, frameMsg());
  assert.equal(audioBytes, 0);
});

test('a malformed frame is refused with a reason, and the socket survives', async () => {
  const ws = connect();
  await send(ws, frameMsg({ mimeType: 'application/pdf' }));
  const err = ws.sent.find((m) => m.type === 'frame_rejected');
  assert.ok(err);
  assert.match(err.error, /mime/i);
  // Still usable afterwards.
  await send(ws, frameMsg());
  assert.ok(ws.sent.some((m) => m.type === 'frame_ack'));
});

test('the buffer keeps only the newest few', async () => {
  const ws = connect();
  for (let i = 0; i < 6; i++) await send(ws, frameMsg({ capturedAt: 1700000000000 + i }));
  const acks = ws.sent.filter((m) => m.type === 'frame_ack');
  assert.equal(acks.length, 6);
  assert.equal(acks[acks.length - 1].buffered, 3, 'default ring is 3 deep');
});

test('stop_share clears the buffer', async () => {
  const ws = connect();
  await send(ws, frameMsg());
  await send(ws, { type: 'stop_share' });
  await send(ws, frameMsg({ capturedAt: 1 }));
  const acks = ws.sent.filter((m) => m.type === 'frame_ack');
  assert.equal(acks[acks.length - 1].buffered, 1, 'the new frame is the only one left');
});

test('an unknown message type is still an error, not swallowed by the frame branch', async () => {
  const ws = connect();
  await send(ws, { type: 'not_a_thing' });
  assert.ok(ws.sent.some((m) => m.type === 'error' && /not_a_thing/.test(m.message)));
});

// ---------------------------------------------------------------------------
// FRAMES BELONG TO THE MOMENT THE UTTERANCE HAPPENED, not to the moment the
// queue gets around to it. The chunk queue is strictly serialized with a 90s
// per-chunk timeout, and a vision read alone was measured at 7-20s, so a chunk
// can easily sit behind another for tens of seconds. Taking the buffer at
// dequeue time answers it against a screen from later -- or, if the sharer
// stopped in the meantime, against no screen at all, with no error anywhere.
// ---------------------------------------------------------------------------

/** Boot the handler with a stub session so chunk timing is controllable. */
function connectWithStubSession() {
  const chunks = [];
  let releaseFirst;
  const firstBlocked = new Promise((r) => { releaseFirst = r; });
  const ws = connect({
    _makeSession: () => ({
      id: 'stub',
      status: 'active',
      async processChunk(chunkId, text, timestamp, emit, frames) {
        chunks.push({ chunkId, frames });
        if (chunks.length === 1) await firstBlocked;
      },
      async stop() {},
      getSessionMeta: () => ({}),
      _save() {},
    }),
  });
  return { ws, chunks, releaseFirst };
}

test('a queued chunk keeps the frames from when it was SPOKEN', async () => {
  const { ws, chunks, releaseFirst } = connectWithStubSession();
  await send(ws, { type: 'start_session', config: {} });

  await send(ws, frameMsg({ capturedAt: 111 }));
  await send(ws, { type: 'transcript_chunk', chunkId: 'a', text: 'first question' });

  // Chunk A is now blocked mid-flight. The screen moves on, and the sharer
  // stops sharing entirely before A finishes.
  await send(ws, frameMsg({ capturedAt: 222 }));
  await send(ws, { type: 'transcript_chunk', chunkId: 'b', text: 'second question' });
  await send(ws, { type: 'stop_share' });

  releaseFirst();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].frames.length, 1, 'A saw the screen as it was when A was asked');
  assert.equal(chunks[1].frames.length, 2, 'B must not be answered against an empty screen');
});

// ---------------------------------------------------------------------------
// The chunk ceiling is configuration, not a constant. 90s was a hosted-model
// number: on this box a local 9B took 139.8s for one turn and would have been
// killed mid-answer with the user watching.
// ---------------------------------------------------------------------------

test('the chunk timeout comes from settings, not a hardcoded 90s', async () => {
  let observed = null;
  const { wss } = setupLiveAssistWebSocket(process.cwd(), {
    _readSettings: () => ({ live_assist_chunk_timeout_ms: 250 }),
    _makeSession: () => ({
      id: 'stub', status: 'active',
      async processChunk() { await new Promise((r) => setTimeout(r, 5000)); },
      async stop() {}, getSessionMeta: () => ({}), _save() {},
    }),
  });
  const ws = fakeWs();
  wss.emit('connection', ws);
  await send(ws, { type: 'start_session', config: {} });
  await send(ws, { type: 'transcript_chunk', chunkId: 'a', text: 'hello' });
  await new Promise((r) => setTimeout(r, 500));

  const err = ws.sent.find((m) => m.type === 'error' && /timed out/.test(m.message || ''));
  assert.ok(err, 'the configured 250ms must be what expires');
  assert.match(err.message, /250ms/);
  observed = err.message;
  assert.doesNotMatch(observed, /90000/);
});
