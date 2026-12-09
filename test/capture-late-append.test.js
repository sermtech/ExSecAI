/**
 * THE LATE DRAIN: delivering audio the device is still holding after the server
 * has already given up on the track.
 *
 * The client buffers thirty minutes and retries forever, so a tab-alive network
 * outage does not lose audio by itself -- what loses it is the server refusing
 * the backlog once the liveness sweep has reaped the track, at which point the
 * queue was DISCARDED. Nothing needs storing on the device; what was needed was
 * a way to deliver what is already held.
 *
 * The timeline works out for free and that is why this is safe: a segment's
 * anchor was stamped by its ON-TIME first chunk, and position within a segment
 * is sample count, so audio recorded at 14:00 and uploaded at 15:00 still lands
 * at 14:00. A late append that cannot rest on that -- a segment with no anchor,
 * a segment that is not the last of its track -- is refused rather than placed
 * at upload time.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import {
  readCapture, updateCapture, updateTrack, rollSegment, appendChunk,
  segmentAwaitsTranscription, CaptureError, readTranscriptRows, CAPTURE_OFFLINE_WINDOW_MS,
} from '../scripts/dashboard/server/lib/capture-store.js';
import { captureNeedsTranscription, transcribeCapture } from '../scripts/dashboard/server/lib/capture-transcriber.js';
import { sweepLiveness } from '../scripts/dashboard/server/lib/capture-sweeper.js';
import { tmpDir, mkCapture as mk } from './helpers/capture-fixtures.js';

const HOUR = 3600 * 1000;

/**
 * A capture that recorded for a while and was then reaped and finalized while
 * its device carried on holding audio -- the exact state a long outage leaves.
 */
function reaped(dir, { chunks = 3 } = {}) {
  const c = mk(dir);
  const trackId = c.tracks[0].trackId;
  const segId = rollSegment(dir, c.id, trackId);
  for (let seq = 0; seq < chunks; seq += 1) {
    appendChunk(dir, c.id, trackId, segId, seq, Buffer.alloc(1000),
      { now: c.startedAtMs + (seq + 1) * 10_000 });
  }
  const reapedAt = c.startedAtMs + 120_000;
  updateTrack(dir, c.id, trackId, { status: 'interrupted' }, reapedAt);
  updateCapture(dir, c.id, { status: 'ended', endReason: 'interrupted' }, reapedAt + 300_000);
  return { capture: readCapture(dir, c.id), trackId, segId, chunks };
}

const late = { late: true };

test('a late chunk is accepted by a track the server already reaped', () => {
  const dir = tmpDir('cap-late-');
  const { capture, trackId, segId, chunks } = reaped(dir);

  // Without the flag it is refused, and must stay refused: an ordinary chunk
  // arriving on a dead track is a client that noticed nothing, and accepting it
  // would make the track record again in every way except its status field.
  assert.throws(
    () => appendChunk(dir, capture.id, trackId, segId, chunks, Buffer.alloc(1000)),
    (err) => err instanceof CaptureError && err.code === 'capture_not_live');

  const ack = appendChunk(dir, capture.id, trackId, segId, chunks, Buffer.alloc(1000), late);
  assert.deepEqual(ack, { seq: chunks, bytes: 1000, replayed: false });

  const seg = readCapture(dir, capture.id).tracks[0].segments[0];
  assert.equal(seg.lastSeq, chunks);
  assert.equal(seg.bytes, (chunks + 1) * 1000);
  assert.equal(fs.statSync(path.join(dir, capture.id, 'audio', trackId, seg.file)).size,
    (chunks + 1) * 1000, 'the bytes really landed');
});

test('a late chunk does not make a dead track look alive', () => {
  // `lastChunkAt` IS the liveness heartbeat. Stamping it here would resurrect a
  // track the sweep has already finished with, and the capture would then be
  // finalized a second time -- or worse, kept open by a device that is only
  // flushing a backlog and is no longer recording anything.
  const dir = tmpDir('cap-late-');
  const { capture, trackId, segId, chunks } = reaped(dir);
  const before = readCapture(dir, capture.id).tracks[0].lastChunkAt;

  appendChunk(dir, capture.id, trackId, segId, chunks, Buffer.alloc(1000), late);

  const after = readCapture(dir, capture.id);
  assert.equal(after.tracks[0].lastChunkAt, before, 'the heartbeat did not move');
  assert.equal(after.tracks[0].status, 'interrupted', 'and the track is still dead');
  assert.equal(after.status, 'ended');
});

test('a late chunk obeys the seq contract exactly', () => {
  const dir = tmpDir('cap-late-');
  const { capture, trackId, segId, chunks } = reaped(dir);

  assert.throws(
    () => appendChunk(dir, capture.id, trackId, segId, chunks + 5, Buffer.alloc(10), late),
    (err) => err instanceof CaptureError && err.code === 'roll-segment',
    'a GAP writes nothing: a torn container decodes to the tear and then lies');

  appendChunk(dir, capture.id, trackId, segId, chunks, Buffer.alloc(1000), late);
  const replay = appendChunk(dir, capture.id, trackId, segId, chunks, Buffer.alloc(1000), late);
  assert.deepEqual(replay, { seq: chunks, bytes: 0, replayed: true });
  assert.equal(readCapture(dir, capture.id).tracks[0].segments[0].bytes, (chunks + 1) * 1000,
    'a replay is a no-op on disk and on the byte count');
});

test('a late chunk is refused on a segment that is not the last of its track', () => {
  // Appending to a closed segment would put audio recorded LATER inside a file
  // whose successor already occupies the timeline after it.
  const dir = tmpDir('cap-late-');
  const c = mk(dir);
  const trackId = c.tracks[0].trackId;
  const first = rollSegment(dir, c.id, trackId);
  appendChunk(dir, c.id, trackId, first, 0, Buffer.alloc(1000));
  const second = rollSegment(dir, c.id, trackId);
  appendChunk(dir, c.id, trackId, second, 0, Buffer.alloc(1000));
  updateTrack(dir, c.id, trackId, { status: 'stopped' });
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user' });

  assert.throws(
    () => appendChunk(dir, c.id, trackId, first, 1, Buffer.alloc(1000), late),
    (err) => err instanceof CaptureError && err.code === 'not_last_segment');
  // The last one still takes it.
  appendChunk(dir, c.id, trackId, second, 1, Buffer.alloc(1000), late);
});

test('a late chunk is refused once the audio has expired', () => {
  const dir = tmpDir('cap-late-');
  const { capture, trackId, segId, chunks } = reaped(dir);
  const rec = readCapture(dir, capture.id);
  rec.tracks[0].segments[0].audioDeletedAt = new Date().toISOString();
  fs.writeFileSync(path.join(dir, capture.id, 'capture.json'), JSON.stringify(rec, null, 2));

  assert.throws(
    () => appendChunk(dir, capture.id, trackId, segId, chunks, Buffer.alloc(1000), late),
    (err) => err instanceof CaptureError && err.code === 'audio_expired',
    'the file is gone; appending would rebuild it as a fragment with no header');
});

test('a late chunk is refused a day after the capture ended', () => {
  // The drain is for an outage, not an archive. A device that reappears next
  // week with a backlog is delivering audio into a recording the user has long
  // since read, organized and acted on.
  const dir = tmpDir('cap-late-');
  const { capture, trackId, segId, chunks } = reaped(dir);
  const endedAtMs = readCapture(dir, capture.id).endedAtMs;

  const within = appendChunk(dir, capture.id, trackId, segId, chunks, Buffer.alloc(1000),
    { late: true, now: endedAtMs + 23 * HOUR });
  assert.equal(within.replayed, false);

  assert.throws(
    () => appendChunk(dir, capture.id, trackId, segId, chunks + 1, Buffer.alloc(1000),
      { late: true, now: endedAtMs + 25 * HOUR }),
    (err) => err instanceof CaptureError && err.code === 'too_late');
});

test('a late chunk is refused on a segment with no anchor', () => {
  // A segment's anchor is stamped by its ON-TIME first chunk, and that is the
  // whole reason a late append is safe: position within a segment is sample
  // count, so audio recorded at 14:00 and uploaded at 15:00 still lands at
  // 14:00. A segment that was rolled and never written has no such stamp, so
  // this chunk would be placed at UPLOAD time -- an hour of a meeting appearing
  // after the meeting ended. Refused rather than misplaced.
  const dir = tmpDir('cap-late-');
  const c = mk(dir);
  const trackId = c.tracks[0].trackId;
  const segId = rollSegment(dir, c.id, trackId);
  updateTrack(dir, c.id, trackId, { status: 'interrupted' });
  updateCapture(dir, c.id, { status: 'ended', endReason: 'interrupted' });

  assert.throws(
    () => appendChunk(dir, c.id, trackId, segId, 0, Buffer.alloc(1000), late),
    (err) => err instanceof CaptureError && err.code === 'no_anchor');
});

// --- what happens to the drained audio afterwards ---------------------------

test('drained audio is transcribed, and protected until it is', async () => {
  const dir = tmpDir('cap-late-');
  const { capture, trackId, segId, chunks } = reaped(dir);

  // The tick got there first and transcribed everything that had arrived.
  const probe = { calls: 0 };
  const pipeline = {
    probeDurationMs: async (file) => { probe.calls += 1; return fs.statSync(file).size * 10; },
    decodeWindow: async () => Buffer.alloc(16),
    transcribeWindow: async (pcm, { startMs }) => [{ text: `at ${startMs}`, t0_ms: 0, t1_ms: 1000 }],
  };
  const opts = { windowSec: 60, overlapSec: 5, maxWindows: 50, chunkMs: 10_000 };
  await transcribeCapture(dir, capture.id, { ...pipeline, ...opts });

  const done = readCapture(dir, capture.id);
  assert.equal(captureNeedsTranscription(done), false, 'nothing left to do');
  assert.equal(segmentAwaitsTranscription(done.tracks[0].segments[0], done.transcribedThroughMs),
    false, 'and retention could reclaim it at day 7');
  const wasThrough = done.tracks[0].transcribedThroughMs;

  // The device reappears and drains four more chunks.
  for (let i = 0; i < 4; i += 1) {
    appendChunk(dir, capture.id, trackId, segId, chunks + i, Buffer.alloc(1000), late);
  }

  const drained = readCapture(dir, capture.id);
  assert.ok(captureNeedsTranscription(drained),
    'the drained tail is work -- no new scheduling, the byte count says so');
  assert.equal(segmentAwaitsTranscription(drained.tracks[0].segments[0],
    drained.transcribedThroughMs), true,
  'and retention may not touch the file while its end is unknown again');

  await transcribeCapture(dir, capture.id, { ...pipeline, ...opts });
  const after = readCapture(dir, capture.id);
  assert.ok(after.tracks[0].transcribedThroughMs > wasThrough, 'the tail was read');
  assert.equal(after.tracks[0].segments[0].durMs, (chunks + 4) * 1000 * 10,
    're-measured to the full drained length');
});

test('a drained tail extends the lane end that organizing stops at', async () => {
  // `endedAtMs` is derived from the last chunk that arrived BEFORE the track
  // died, and organizeCeilingMs treats a terminal track as finished only once
  // transcription reaches it. Left short, the notes stop where the outage
  // started and the drained tail is never organized.
  const dir = tmpDir('cap-late-');
  const { capture, trackId, segId, chunks } = reaped(dir);
  const endedBefore = readCapture(dir, capture.id).tracks[0].endedAtMs;
  assert.ok(endedBefore > 0);

  for (let i = 0; i < 30; i += 1) {
    appendChunk(dir, capture.id, trackId, segId, chunks + i, Buffer.alloc(1000), late);
  }
  await transcribeCapture(dir, capture.id, {
    probeDurationMs: async (file) => fs.statSync(file).size * 10,
    decodeWindow: async () => Buffer.alloc(16),
    transcribeWindow: async () => [{ text: 'x', t0_ms: 0, t1_ms: 500 }],
    windowSec: 60, overlapSec: 5, maxWindows: 50, chunkMs: 10_000,
  });

  const after = readCapture(dir, capture.id).tracks[0];
  const audioEnd = (after.segments[0].anchorMs ?? 0) + after.segments[0].durMs;
  assert.equal(after.endedAtMs, audioEnd,
    'the lane reaches as far as its audio does');
  assert.ok(after.endedAtMs > endedBefore);
});

test('a late chunk does not stop the liveness sweep finalizing other captures', () => {
  // Fault isolation, restated: nothing about the drain touches a liveness field,
  // so a sweep running alongside one behaves exactly as it did.
  const dir = tmpDir('cap-late-');
  const { capture, trackId, segId, chunks } = reaped(dir);
  const other = mk(dir, { deviceId: 'dev-other' });
  // Past the offline window: a merely quiet lane is stalled, not interrupted.
  const now = other.startedAtMs + CAPTURE_OFFLINE_WINDOW_MS + 60_000;

  appendChunk(dir, capture.id, trackId, segId, chunks, Buffer.alloc(1000), late);
  const report = sweepLiveness(dir, { now, trackSilenceMs: 60_000, finalizeAfterMs: 0 });

  assert.equal(report.interrupted, 1, 'only the other capture had a live track');
  assert.equal(readCapture(dir, other.id).status, 'ended');
});

// --- the LATE ROLL: a drain may open a segment (offline spec D4, Phase 2) ---
//
// A phone that rolled a segment while offline (a real sleep, a recorder
// restart) used to have everything after that boundary abandoned, because a
// late drain could not open a segment. `rollSegment({late:true})` opens one,
// placed by the DEVICE clock calibrated against the server on this request.

/** The device clock for a roll whose first chunk ended at server time `startAt`.
 *  The device runs `skewMs` behind the server; the request is sent at `now`. */
function clockFor(now, startAt, skewMs = 4_000) {
  const sentAt = now - skewMs;
  return { sentAt, recordedAt: sentAt - (now - startAt) };
}

test('a late roll on an ENDED capture opens a device-placed segment the drain can fill', () => {
  const dir = tmpDir('cap-late-');
  const { capture, trackId, segId } = reaped(dir);
  const endedAtMs = readCapture(dir, capture.id).endedAtMs;
  const now = endedAtMs + 2 * HOUR;
  const startAt = capture.startedAtMs + 40 * 60_000 + 10_000;

  const seg2 = rollSegment(dir, capture.id, trackId,
    { late: true, now, deviceClock: clockFor(now, startAt) });
  assert.notEqual(seg2, segId);

  let rec = readCapture(dir, capture.id);
  const opened = rec.tracks[0].segments.find(s => s.segId === seg2);
  assert.equal(opened.anchorSource, 'device');
  assert.equal(opened.deviceStartAtMs, startAt);
  assert.equal(rec.status, 'ended', 'the late roll revives nothing');
  assert.equal(rec.tracks[0].status, 'interrupted');

  // Late chunks go into it under the unchanged seq contract. `no_anchor` no
  // longer refuses it: it has a placement even though nothing arrived on time.
  const lastChunkAt = rec.tracks[0].lastChunkAt;
  appendChunk(dir, capture.id, trackId, seg2, 0, Buffer.alloc(1000), { late: true, now });
  appendChunk(dir, capture.id, trackId, seg2, 1, Buffer.alloc(1000), { late: true, now });
  assert.throws(
    () => appendChunk(dir, capture.id, trackId, seg2, 5, Buffer.alloc(1000), { late: true, now }),
    (err) => err.code === 'roll-segment');

  rec = readCapture(dir, capture.id);
  const filled = rec.tracks[0].segments.find(s => s.segId === seg2);
  assert.equal(filled.lastSeq, 1);
  assert.equal(filled.firstChunkAt, null, 'a late chunk never stamps firstChunkAt');
  assert.equal(rec.tracks[0].lastChunkAt, lastChunkAt, 'nor the heartbeat');
  assert.equal(rec.tracks[0].status, 'interrupted');
});

test('a late roll on a TERMINAL track of a LIVE capture is accepted too', () => {
  // The window closed on this lane (it is interrupted), the client re-opened a
  // new track automatically, and keeps late-draining the old queue.
  const dir = tmpDir('cap-late-');
  const c = mk(dir);
  const trackId = c.tracks[0].trackId;
  const s1 = rollSegment(dir, c.id, trackId);
  appendChunk(dir, c.id, trackId, s1, 0, Buffer.alloc(100), { now: c.startedAtMs + 10_000 });
  updateTrack(dir, c.id, trackId, { status: 'interrupted' });
  const now = c.startedAtMs + 80 * 60_000;

  const s2 = rollSegment(dir, c.id, trackId,
    { late: true, now, deviceClock: clockFor(now, c.startedAtMs + 20 * 60_000) });
  const rec = readCapture(dir, c.id);
  assert.equal(rec.tracks[0].segments.find(s => s.segId === s2).anchorSource, 'device');
  assert.equal(rec.tracks[0].status, 'interrupted');
  assert.equal(rec.status, 'recording');
});

test('a late roll on a still-ALIVE track behaves as a device-placed roll (race-safe)', () => {
  const dir = tmpDir('cap-late-');
  const c = mk(dir);
  const trackId = c.tracks[0].trackId;
  const now = c.startedAtMs + 5 * 60_000;
  const segId = rollSegment(dir, c.id, trackId,
    { late: true, now, deviceClock: clockFor(now, c.startedAtMs + 60_000) });
  const rec = readCapture(dir, c.id);
  const seg = rec.tracks[0].segments.find(s => s.segId === segId);
  assert.equal(seg.anchorSource, 'device');
  assert.equal(seg.deviceStartAtMs, c.startedAtMs + 60_000);
  assert.equal(rec.tracks[0].status, 'recording', 'and touches no status');
});

test('a late roll REQUIRES the device clock', () => {
  const dir = tmpDir('cap-late-');
  const { capture, trackId } = reaped(dir);
  const now = readCapture(dir, capture.id).endedAtMs + HOUR;
  for (const deviceClock of [undefined, { sentAt: now }, { sentAt: now - 10, recordedAt: now }]) {
    assert.throws(() => rollSegment(dir, capture.id, trackId, { late: true, now, deviceClock }),
      (err) => err instanceof CaptureError && err.status === 400 && err.code === 'no_device_clock');
  }
  assert.equal(readCapture(dir, capture.id).tracks[0].segments.length, 1, 'nothing was opened');
});

test('a late roll is refused 409 too_late more than 24 h after the capture ended', () => {
  const dir = tmpDir('cap-late-');
  const { capture, trackId } = reaped(dir);
  const endedAtMs = readCapture(dir, capture.id).endedAtMs;

  const late25 = endedAtMs + 25 * HOUR;
  assert.throws(() => rollSegment(dir, capture.id, trackId,
    { late: true, now: late25, deviceClock: clockFor(late25, endedAtMs) }),
  (err) => err instanceof CaptureError && err.status === 409 && err.code === 'too_late');

  const late23 = endedAtMs + 23 * HOUR;
  rollSegment(dir, capture.id, trackId,
    { late: true, now: late23, deviceClock: clockFor(late23, endedAtMs) });
  assert.equal(readCapture(dir, capture.id).tracks[0].segments.length, 2);
});

test('AC4/AC5 drained audio after an offline boundary lands at its RECORDED minute', async () => {
  // The whole of Phase 2 in one scenario: the outage outlasted the window, the
  // phone rolled a segment at minute 40 while offline, and the backlog was
  // delivered two hours after the capture ended. Both segments are delivered
  // and the second is read where it was spoken.
  const dir = tmpDir('cap-late-');
  const { capture, trackId } = reaped(dir);
  const now = readCapture(dir, capture.id).endedAtMs + 2 * HOUR;
  const startAt = capture.startedAtMs + 40 * 60_000 + 10_000;   // first chunk ENDED at 40:10

  const seg2 = rollSegment(dir, capture.id, trackId,
    { late: true, now, deviceClock: clockFor(now, startAt) });
  for (let seq = 0; seq < 6; seq += 1) {
    appendChunk(dir, capture.id, trackId, seg2, seq, Buffer.alloc(1000), { late: true, now });
  }

  await transcribeCapture(dir, capture.id, {
    probeDurationMs: async (file) => fs.statSync(file).size * 10,   // 1000 B = 10 s
    decodeWindow: async () => Buffer.alloc(16),
    transcribeWindow: async () => [{ text: 'spoken', t0_ms: 0, t1_ms: 1000 }],
    windowSec: 60, overlapSec: 5, maxWindows: 50, chunkMs: 10_000,
  });

  const rec = readCapture(dir, capture.id);
  assert.equal(rec.tracks[0].segments[1].anchorMs, 40 * 60_000, 'the segment sits at minute 40');
  const rows = readTranscriptRows(dir, rec);
  const late = rows.filter(r => r.t0 >= 30 * 60_000);
  assert.ok(late.length > 0, 'the drained segment was transcribed');
  assert.equal(late[0].t0, 40 * 60_000, 'its first words appear at minute 40, not at upload time');
  assert.ok(rows.some(r => r.t0 < 60_000), 'and the first segment is still at the top');
});
