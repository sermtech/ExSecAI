/**
 * The per-connection screen-frame ring.
 *
 * SYNCHRONOUS ON PURPOSE, and that is a constraint on the implementation rather
 * than an observation about it: `ws.on('message')` does not await its handler
 * (see the comment at realtime-av.js:115), so two frames arriving back to back
 * run concurrently. Anything with an await between reading and writing the ring
 * can interleave and drop or duplicate a frame.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFrameBuffer, MAX_FRAME_BYTES } from '../scripts/dashboard/server/lib/frame-buffer.js';

const frame = (id, mimeType = 'image/jpeg') => ({
  data: Buffer.from(`frame-${id}`).toString('base64'),
  mimeType,
  source: 'screen',
  capturedAt: 1000 + id,
});

test('keeps the newest N, oldest first', () => {
  const buf = createFrameBuffer({ size: 3 });
  for (let i = 1; i <= 5; i++) buf.push(frame(i));
  assert.equal(buf.take().length, 3);
  // take() yields image blocks only; the metadata that identifies WHICH frames
  // survived lives on describe().
  assert.deepEqual(buf.describe().map((f) => f.capturedAt), [1003, 1004, 1005]);
});

test('take() returns Pi ImageContent blocks, ready to attach', () => {
  const buf = createFrameBuffer({ size: 2 });
  buf.push(frame(1));
  const [img] = buf.take();
  // The exact shape PromptOptions.images and the claude backend both expect.
  assert.equal(img.type, 'image');
  assert.equal(img.mimeType, 'image/jpeg');
  assert.equal(typeof img.data, 'string');
});

test('take() does not drain -- the same frames answer a follow-up question', () => {
  const buf = createFrameBuffer({ size: 2 });
  buf.push(frame(1));
  assert.equal(buf.take().length, 1);
  assert.equal(buf.take().length, 1);
});

test('clear() empties it, for a share that has stopped', () => {
  const buf = createFrameBuffer({ size: 2 });
  buf.push(frame(1));
  buf.clear();
  assert.deepEqual(buf.take(), []);
});

test('an empty buffer is empty, not undefined', () => {
  assert.deepEqual(createFrameBuffer({ size: 3 }).take(), []);
});

// --- refusals --------------------------------------------------------------
// Every one of these returns a REASON rather than throwing: a bad frame must
// cost that frame and be reportable to the sharer, never the socket.

test('refuses a frame above the size cap', () => {
  const buf = createFrameBuffer({ size: 3 });
  const huge = { ...frame(1), data: 'A'.repeat(MAX_FRAME_BYTES + 10) };
  const res = buf.push(huge);
  assert.equal(res.ok, false);
  assert.match(res.error, /too large/i);
  assert.deepEqual(buf.take(), [], 'and it is not buffered');
});

test('refuses a mime type that is not an image', () => {
  const buf = createFrameBuffer({ size: 3 });
  const res = buf.push({ ...frame(1), mimeType: 'application/pdf' });
  assert.equal(res.ok, false);
  assert.match(res.error, /mime/i);
});

test('refuses a frame with no data', () => {
  const buf = createFrameBuffer({ size: 3 });
  assert.equal(buf.push({ ...frame(1), data: '' }).ok, false);
  assert.equal(buf.push({ mimeType: 'image/jpeg' }).ok, false);
});

test('a refused frame does not evict a good one', () => {
  const buf = createFrameBuffer({ size: 2 });
  buf.push(frame(1));
  buf.push(frame(2));
  buf.push({ ...frame(3), mimeType: 'text/plain' });
  assert.deepEqual(buf.describe().map((f) => f.capturedAt), [1001, 1002]);
});

test('a good push reports ok', () => {
  assert.equal(createFrameBuffer({ size: 2 }).push(frame(1)).ok, true);
});
