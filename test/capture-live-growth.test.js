/**
 * The capture that is still RECORDING when a transcription tick measures it.
 *
 * This is the case every other test in this suite misses, and it is losing audio
 * today. Each of them records a capture, STOPS it, and only then transcribes --
 * so the segment never grows after its one measurement and the bug is invisible.
 * A real recording is transcribed WHILE it runs (nextCaptureForTranscription
 * deliberately prefers a recording capture), so its open segment is measured at
 * whatever length it has reached after five minutes, and everything recorded
 * afterwards is never planned.
 *
 * Two consequences, both silent:
 *   - captureNeedsTranscription goes false once those first windows are done, so
 *     the capture is never picked again -- an hour's recording keeps five
 *     minutes of transcript;
 *   - retention guard 3 computes the segment's end from that stale `durMs`, sees
 *     it covered by the watermark, and the sweep deletes the whole file at day 7
 *     with the untranscribed remainder in it.
 *
 * The fake pipeline here derives a duration from the segment's ACTUAL file size,
 * so "the recording grew" is expressed the way it happens: more bytes on disk.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import {
  readCapture, rollSegment, appendChunk, addTrack, updateTrack,
  segmentAwaitsTranscription,
} from '../scripts/dashboard/server/lib/capture-store.js';
import {
  anchorForSegment, planCaptureWork, transcribeCapture, captureNeedsTranscription,
} from '../scripts/dashboard/server/lib/capture-transcriber.js';
import { tmpDir, mkCapture as mk } from './helpers/capture-fixtures.js';

const CHUNK_MS = 10_000;
/** Bytes per fixture chunk, chosen so 1 chunk == 1 chunkMs of "audio". */
const CHUNK_BYTES = 1000;
const MS_PER_BYTE = CHUNK_MS / CHUNK_BYTES;

/** A pipeline whose probe reads the real file, so a grown segment measures longer. */
function growingPipeline() {
  const calls = { probe: 0, windows: [] };
  return {
    calls,
    probeDurationMs: async (file) => {
      calls.probe += 1;
      return fs.statSync(file).size * MS_PER_BYTE;
    },
    decodeWindow: async () => Buffer.alloc(16),
    transcribeWindow: async (pcm, { startMs }) => {
      calls.windows.push(startMs);
      return [{ text: `words at ${startMs}`, t0_ms: 0, t1_ms: 5000 }];
    },
  };
}

/** Upload `n` more chunks onto an open segment, as a live device would. */
function record(dir, capture, trackId, segId, n) {
  const seg = readCapture(dir, capture.id).tracks
    .find(t => t.trackId === trackId).segments.find(s => s.segId === segId);
  let seq = seg.lastSeq;
  for (let i = 0; i < n; i += 1) {
    seq += 1;
    appendChunk(dir, capture.id, trackId, segId, seq, Buffer.alloc(CHUNK_BYTES));
  }
}

const OPTS = { windowSec: 60, overlapSec: 5, maxWindows: 50, chunkMs: CHUNK_MS };

test('a capture that grows between ticks is transcribed to its NEW end', async () => {
  const dir = tmpDir('cap-growth-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);

  // Five minutes recorded, then the first tick lands while it is still running.
  record(dir, c, t, seg, 30);
  const p = growingPipeline();
  await transcribeCapture(dir, c.id, { ...p, ...OPTS });

  const afterFirst = readCapture(dir, c.id);
  assert.equal(afterFirst.tracks[0].segments[0].durMs, 300_000, 'measured at five minutes');
  const firstWatermark = afterFirst.tracks[0].transcribedThroughMs;
  assert.equal(firstWatermark, 300_000, 'and transcribed to there');

  // The user keeps talking for another five minutes.
  record(dir, c, t, seg, 30);

  const grown = readCapture(dir, c.id);
  assert.ok(captureNeedsTranscription(grown),
    'a segment that has grown since it was measured is WORK -- without this the ' +
    'capture is never picked again and the rest of the recording is never read');

  await transcribeCapture(dir, c.id, { ...p, ...OPTS });

  const afterSecond = readCapture(dir, c.id);
  assert.equal(afterSecond.tracks[0].segments[0].durMs, 600_000,
    're-measured against the audio that is actually on disk');
  assert.ok(afterSecond.tracks[0].transcribedThroughMs > firstWatermark,
    `the watermark advanced past the first measurement ` +
    `(${afterSecond.tracks[0].transcribedThroughMs} vs ${firstWatermark})`);
  assert.equal(afterSecond.tracks[0].transcribedThroughMs, 600_000,
    'all the way to the new end');
});

test('a closed segment is measured ONCE, not re-decoded on every tick', async () => {
  // The other half of the same rule. probeDurationMs is a FULL DECODE (a live
  // MediaRecorder webm reports N/A in its header), so re-probing a segment that
  // cannot have changed would spend real CPU on every tick, forever.
  const dir = tmpDir('cap-growth-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  record(dir, c, t, seg, 6);

  const p = growingPipeline();
  await transcribeCapture(dir, c.id, { ...p, ...OPTS });
  assert.equal(p.calls.probe, 1);

  await transcribeCapture(dir, c.id, { ...p, ...OPTS });
  assert.equal(p.calls.probe, 1, 'nothing was appended, so nothing was re-measured');
  assert.equal(captureNeedsTranscription(readCapture(dir, c.id)), false);
});

test('a re-measured segment does not re-transcribe what it already covered', async () => {
  const dir = tmpDir('cap-growth-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  record(dir, c, t, seg, 12);                       // two minutes

  const p = growingPipeline();
  await transcribeCapture(dir, c.id, { ...p, ...OPTS });
  const firstPass = [...p.calls.windows];

  record(dir, c, t, seg, 6);                        // one more minute
  await transcribeCapture(dir, c.id, { ...p, ...OPTS });

  const secondPass = p.calls.windows.slice(firstPass.length);
  for (const start of secondPass) {
    assert.ok(!firstPass.includes(start),
      `window at ${start}ms was decoded twice; the watermark should have skipped it`);
  }
  assert.ok(secondPass.length > 0, 'the new minute was read');
});

test('guard 3 protects audio recorded since the last measurement', () => {
  // The deletion half of the same defect. With a frozen `durMs` the segment's
  // computed end sits behind the watermark, so `sweepRetention` treats a file
  // that is still growing as fully transcribed and unlinks it at day 7 -- with
  // everything after the first tick still in it. fs.unlinkSync does not use the
  // Recycle Bin (2026-07-27, 662 MB).
  const measured = { anchorMs: 0, durMs: 300_000, bytes: 30_000, durBytes: 30_000 };
  assert.equal(segmentAwaitsTranscription(measured, 300_000), false,
    'nothing has arrived since it was measured, and the watermark covers it');

  const grown = { ...measured, bytes: 60_000 };
  assert.equal(segmentAwaitsTranscription(grown, 300_000), true,
    'audio has arrived since the measurement, so this segment\'s END is not known ' +
    'and no watermark can prove it has been transcribed');
});

test('appendChunk records how many bytes a segment holds', () => {
  // The record's own byte count, not a stat. That is what lets
  // captureNeedsTranscription and segmentAwaitsTranscription -- both pure,
  // neither holding a capturesDir -- see that a segment has grown.
  const dir = tmpDir('cap-growth-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);

  assert.equal(readCapture(dir, c.id).tracks[0].segments[0].bytes, 0,
    'a freshly rolled segment holds nothing');

  appendChunk(dir, c.id, t, seg, 0, Buffer.alloc(700));
  appendChunk(dir, c.id, t, seg, 1, Buffer.alloc(300));
  assert.equal(readCapture(dir, c.id).tracks[0].segments[0].bytes, 1000);

  // A replay writes nothing, so it must not be counted twice.
  appendChunk(dir, c.id, t, seg, 1, Buffer.alloc(300));
  assert.equal(readCapture(dir, c.id).tracks[0].segments[0].bytes, 1000,
    'a replayed chunk is a no-op on disk and must be a no-op here');
});

// --- healing a record written before any of this existed --------------------

/**
 * The shape of the owner's real 84-minute iPhone capture, verified against
 * `D:\ExSecAI-Data\CAPTURES\capture-2026-01-01_00-00-00-aaaaaa` on 2026-07-31:
 * 507 chunks on disk, `durMs` frozen at 220130 by the first tick, the watermark
 * exactly equal to it, and NO `bytes`/`durBytes` because the record predates
 * them. 80.8 of its 84.5 minutes had never been read.
 */
function preFixRecord(dir, { chunks = 30, frozenAtMs = 60_000 } = {}) {
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  record(dir, c, t, seg, chunks);

  const rec = readCapture(dir, c.id);
  const s = rec.tracks[0].segments[0];
  s.durMs = frozenAtMs;
  s.anchorMs = 0;
  // The whole point: a record from before the byte count existed.
  delete s.bytes;
  delete s.durBytes;
  rec.tracks[0].transcribedThroughMs = frozenAtMs;
  rec.transcribedThroughMs = frozenAtMs;
  rec.status = 'ended';
  rec.endReason = 'user';
  fs.writeFileSync(path.join(dir, c.id, 'capture.json'), JSON.stringify(rec, null, 2));
  return { capture: readCapture(dir, c.id), trackId: t, segId: seg, chunks };
}

test('a capture frozen by the OLD bug is picked up and read to its real end', async () => {
  // The fix alone did not heal these, and that was a defect in the fix rather
  // than a limitation: `bytes` and `durBytes` both absent read as `?? 0`, so a
  // damaged record looked "unchanged" forever. The records the bug damaged are
  // exactly the old ones -- so they stayed short AND stayed deletable, and
  // neither a tick nor the Re-transcribe button would ever have reached them.
  const dir = tmpDir('cap-heal-');
  const { capture } = preFixRecord(dir, { chunks: 30, frozenAtMs: 60_000 });

  const stale = readCapture(dir, capture.id);
  assert.equal(stale.tracks[0].segments[0].bytes, undefined, 'a pre-fix record');
  assert.ok(captureNeedsTranscription(stale),
    'a segment that cannot say what it holds must be measured, not assumed current');

  const p = growingPipeline();
  await transcribeCapture(dir, capture.id, { ...p, ...OPTS });

  const healed = readCapture(dir, capture.id);
  const seg = healed.tracks[0].segments[0];
  assert.equal(seg.durMs, 300_000, 're-measured against the audio actually on disk');
  assert.equal(seg.bytes, 30 * CHUNK_BYTES, 'and the byte count was backfilled from the file');
  assert.equal(seg.durBytes, seg.bytes, 'so the next tick re-measures nothing');
  assert.equal(healed.tracks[0].transcribedThroughMs, 300_000,
    'the audio nobody had read is now read');
  assert.equal(captureNeedsTranscription(healed), false, 'and it converges');
});

test('retention may not delete a pre-fix record before it has been re-read', () => {
  // The live consequence: the owner's 127 MB file computed as fully transcribed
  // and became eligible for the hourly sweep 7 days after its last chunk, with
  // 80.8 minutes in it that nothing had ever transcribed. fs.unlinkSync does
  // not use the Recycle Bin.
  const frozen = { anchorMs: 0, durMs: 220_130 };          // no bytes, no durBytes
  assert.equal(segmentAwaitsTranscription(frozen, 220_130), true,
    'a segment with no recorded byte count cannot prove it has been transcribed');
});

test('a re-measure that would SHORTEN a segment pauses the track, like a failed probe', async () => {
  // The real probe cannot answer short -- probeDurationMs seeks FROM the known
  // duration and adds what remains, so its floor is the number it was given.
  // This guard therefore only fires when a probe implementation is broken or
  // nondeterministic, and then it must fail the way a THROWN probe does:
  // stopping the track. Measuring PAST the refused segment computes the next
  // segment's anchor clamp from a stale end and COMMITS it (a measured segment
  // is skipped on every later tick), which is exactly the invariant-10 shape
  // the catch below it exists to prevent.
  const dir = tmpDir('cap-growth-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const s1 = rollSegment(dir, c.id, t);
  record(dir, c, t, s1, 6);                          // one minute

  const good = growingPipeline();
  await transcribeCapture(dir, c.id, { ...good, ...OPTS });
  assert.equal(readCapture(dir, c.id).tracks[0].segments[0].durMs, 60_000);

  record(dir, c, t, s1, 6);                          // it grows...
  const s2 = rollSegment(dir, c.id, t);              // ...then a gap rolls a successor
  record(dir, c, t, s2, 3);

  const short = {
    ...good,
    probeDurationMs: async () => 30_000,             // shorter than the 60s already known
  };
  await transcribeCapture(dir, c.id, { ...short, ...OPTS });

  const cap = readCapture(dir, c.id);
  assert.equal(cap.tracks[0].segments[0].durMs, 60_000,
    'the shortening answer was refused');
  assert.ok(!cap.tracks[0].segments[1].durMs,
    'and nothing measured past it -- the successor\'s anchor would clamp against a stale end');
});

// --- 1b: a track opened mid-capture -----------------------------------------

test('a track added mid-capture does not place its audio at time zero', async () => {
  // `resume()` and the interruption recovery both open a NEW track, and its
  // first segment is index 0 -- which anchored at 0 unconditionally. So a lane
  // that started forty minutes into a meeting had its rows interleaved at the
  // TOP of the merged transcript, on top of what was said at the beginning.
  // Phases 2 and 3 both make resume more common.
  const dir = tmpDir('cap-growth-');
  const c = mk(dir);
  const first = c.tracks[0].trackId;

  const s1 = rollSegment(dir, c.id, first);
  appendChunk(dir, c.id, first, s1, 0, Buffer.alloc(CHUNK_BYTES),
    { now: c.startedAtMs + CHUNK_MS });
  updateTrack(dir, c.id, first, { status: 'interrupted' }, c.startedAtMs + 600_000);

  // The device comes back ten minutes in.
  addTrack(dir, c.id, { lane: 'mic', now: c.startedAtMs + 600_000 });
  const withSecond = readCapture(dir, c.id);
  const second = withSecond.tracks[1].trackId;
  const s2 = rollSegment(dir, c.id, second);
  appendChunk(dir, c.id, second, s2, 0, Buffer.alloc(CHUNK_BYTES),
    { now: c.startedAtMs + 610_000 });

  const cap = readCapture(dir, c.id);
  const anchor = anchorForSegment(cap, cap.tracks[1], 0, { chunkMs: CHUNK_MS });
  assert.equal(anchor, 600_000,
    'the new track begins where it was opened, not at the top of the recording');

  // And the planned work carries that anchor onto the capture's timeline.
  cap.tracks[1].segments[0].durMs = 60_000;
  cap.tracks[1].segments[0].anchorMs = anchor;
  const work = planCaptureWork(cap, { windowSec: 60, overlapSec: 5 })
    .filter(w => w.trackId === second);
  assert.ok(work.length > 0);
  assert.equal(work[0].absStartMs, 600_000);
});

test('an ORIGINAL lane still anchors at zero, whatever its first chunk cost', async () => {
  // The lanes a capture opens at create time begin when the capture does. Their
  // first chunk can arrive late -- a slow upload, a device that started offline
  // -- and anchoring on it would push the start of the recording forward by
  // however long the network took. Only a track opened LATER is offset.
  const dir = tmpDir('cap-growth-');
  const c = mk(dir, { sources: 'both' });
  for (const track of c.tracks) {
    const seg = rollSegment(dir, c.id, track.trackId);
    // Both first chunks land four minutes late: the device was offline at the start.
    appendChunk(dir, c.id, track.trackId, seg, 0, Buffer.alloc(CHUNK_BYTES),
      { now: c.startedAtMs + 240_000 });
  }
  const cap = readCapture(dir, c.id);
  for (const track of cap.tracks) {
    assert.equal(anchorForSegment(cap, track, 0, { chunkMs: CHUNK_MS }), 0,
      `${track.trackId} opened with the capture and starts at its top`);
  }
});
