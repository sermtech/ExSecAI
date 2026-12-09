/**
 * RED phase: the transcription queue -- what work exists, where a segment sits
 * on the capture's timeline, and how the watermarks advance.
 *
 * ffprobe, ffmpeg and the Python worker are INJECTED. Nothing here runs a model
 * or touches a real media file: what is being pinned is the bookkeeping, which
 * is where the silent failures live. A wrong watermark either loses audio to the
 * retention sweep or strands a capture that can never finish transcribing.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import {
  readCapture, updateCapture, updateTrack, rollSegment, appendChunk,
} from '../scripts/dashboard/server/lib/capture-store.js';
import {
  anchorForSegment, planCaptureWork, transcribeCapture, nextCaptureForTranscription,
} from '../scripts/dashboard/server/lib/capture-transcriber.js';
import { tmpDir, mkCapture as mk } from './helpers/capture-fixtures.js';

const CHUNK_MS = 10_000;

/** A capture with one track holding one segment of `durMs`, already measured. */
function withSegment(dir, { durMs = 120_000, firstChunkOffsetMs = CHUNK_MS, over = {} } = {}) {
  const c = mk(dir, over);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, seg, 0, Buffer.alloc(64),
    { now: c.startedAtMs + firstChunkOffsetMs });
  const cap = readCapture(dir, c.id);
  cap.tracks[0].segments[0].durMs = durMs;
  // A measurement is stamped WITH the byte count it was taken from. Without
  // that, the record says audio has arrived since the probe and the segment is
  // correctly re-measured -- the live-growth rule, which these fixtures are not
  // exercising.
  cap.tracks[0].segments[0].durBytes = cap.tracks[0].segments[0].bytes;
  cap.tracks[0].segments[0].anchorMs = anchorForSegment(cap, cap.tracks[0], 0, { chunkMs: CHUNK_MS });
  fs.writeFileSync(path.join(dir, c.id, 'capture.json'), JSON.stringify(cap, null, 2));
  return { capture: readCapture(dir, c.id), trackId: t, segId: seg };
}

// --- where a segment sits on the timeline ----------------------------------

test('the FIRST segment of a track anchors at zero', () => {
  const dir = tmpDir('cap-tx-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, seg, 0, Buffer.alloc(8), { now: c.startedAtMs + CHUNK_MS });

  const cap = readCapture(dir, c.id);
  assert.equal(anchorForSegment(cap, cap.tracks[0], 0, { chunkMs: CHUNK_MS }), 0);
});

test('a rolled segment anchors by SERVER receive time, minus the chunk it carried', () => {
  // The server clock is the authoritative timeline (client wall clocks are not
  // trusted across devices), and a chunk arriving at T represents the audio of
  // roughly [T - chunkMs, T].
  const dir = tmpDir('cap-tx-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const s1 = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, s1, 0, Buffer.alloc(8), { now: c.startedAtMs + CHUNK_MS });

  const s2 = rollSegment(dir, c.id, t);
  // The device slept; its next chunk lands 5 minutes in.
  appendChunk(dir, c.id, t, s2, 0, Buffer.alloc(8), { now: c.startedAtMs + 300_000 });

  const cap = readCapture(dir, c.id);
  cap.tracks[0].segments[0].durMs = 60_000;
  assert.equal(anchorForSegment(cap, cap.tracks[0], 1, { chunkMs: CHUNK_MS }), 290_000);
});

test('an anchor never runs backwards over its predecessor', () => {
  // A late-arriving first chunk could otherwise place a segment before the one
  // it follows, and the merged transcript would interleave nonsense.
  const dir = tmpDir('cap-tx-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const s1 = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, s1, 0, Buffer.alloc(8), { now: c.startedAtMs + CHUNK_MS });
  const s2 = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, s2, 0, Buffer.alloc(8), { now: c.startedAtMs + 15_000 });

  const cap = readCapture(dir, c.id);
  cap.tracks[0].segments[0].durMs = 60_000;      // ends at 60s
  assert.equal(anchorForSegment(cap, cap.tracks[0], 1, { chunkMs: CHUNK_MS }), 60_000,
    'clamped to the end of the previous segment');
});

/** A track with a measured first segment [0, 60s) and a second one shaped by `seg2`. */
function twoSegments(seg2) {
  const startedAtMs = 1_000_000;
  const capture = { startedAtMs };
  const track = {
    addedAtMs: null,
    segments: [
      { segId: 'seg-0001', anchorMs: 0, durMs: 60_000, firstChunkAt: startedAtMs + CHUNK_MS },
      { segId: 'seg-0002', anchorMs: null, durMs: 0, firstChunkAt: null, ...seg2 },
    ],
  };
  return { capture, track, startedAtMs };
}

test('a DEVICE-placed segment anchors at the minute it was recorded, not uploaded', () => {
  // Offline spec D4 / AC4: audio recorded at minute 40 of an outage and
  // uploaded at minute 70 must appear at minute 40.
  const T = 1_000_000;
  const { capture, track } = twoSegments({
    anchorSource: 'device',
    deviceStartAtMs: T + 40 * 60_000 + CHUNK_MS,   // the first chunk ENDED here
    firstChunkAt: T + 70 * 60_000,                 // and was uploaded half an hour later
  });
  assert.equal(anchorForSegment(capture, track, 1, { chunkMs: CHUNK_MS }), 40 * 60_000);
});

test('a device-placed segment with no on-time chunk at all is still placed', () => {
  const T = 1_000_000;
  const { capture, track } = twoSegments({
    anchorSource: 'device', deviceStartAtMs: T + 12 * 60_000 + CHUNK_MS,
  });
  assert.equal(anchorForSegment(capture, track, 1, { chunkMs: CHUNK_MS }), 12 * 60_000);
});

test('a device-placed anchor is clamped to the previous segment end, like any other', () => {
  const T = 1_000_000;
  const { capture, track } = twoSegments({
    anchorSource: 'device', deviceStartAtMs: T + 30_000,
  });
  assert.equal(anchorForSegment(capture, track, 1, { chunkMs: CHUNK_MS }), 60_000);
});

test('an OLD record (no anchorSource) places exactly as before', () => {
  const T = 1_000_000;
  // A stray deviceStartAtMs without the discriminator is not a device placement.
  const arrival = twoSegments({ firstChunkAt: T + 300_000, deviceStartAtMs: T + 5 });
  assert.equal(anchorForSegment(arrival.capture, arrival.track, 1, { chunkMs: CHUNK_MS }), 290_000);
  const empty = twoSegments({});
  assert.equal(anchorForSegment(empty.capture, empty.track, 1, { chunkMs: CHUNK_MS }), 60_000,
    'no chunk and no device placement: the previous end, as before');
});

// --- what work exists ------------------------------------------------------

test('planCaptureWork returns windows only for MEASURED segments', () => {
  const dir = tmpDir('cap-tx-');
  const { capture } = withSegment(dir, { durMs: 120_000 });
  const work = planCaptureWork(capture, { windowSec: 60, overlapSec: 5 });
  assert.ok(work.length >= 2, 'a 120s segment is more than one 60s window');
  assert.equal(work[0].trackId, capture.tracks[0].trackId);
  assert.equal(work[0].startMs, 0);

  const unmeasured = readCapture(dir, capture.id);
  unmeasured.tracks[0].segments[0].durMs = 0;
  assert.deepEqual(planCaptureWork(unmeasured, { windowSec: 60, overlapSec: 5 }), [],
    'an unmeasured segment is measured first, not guessed at');
});

test('planCaptureWork skips what a track has already transcribed', () => {
  const dir = tmpDir('cap-tx-');
  const { capture, trackId } = withSegment(dir, { durMs: 300_000 });
  updateTrack(dir, capture.id, trackId, { transcribedThroughMs: 110_000 });

  const work = planCaptureWork(readCapture(dir, capture.id), { windowSec: 60, overlapSec: 5 });
  assert.ok(work.length > 0);
  assert.ok(work.every(w => w.endMs > 110_000), 'no window is entirely behind the watermark');
});

test('planCaptureWork skips a segment whose audio has expired', () => {
  const dir = tmpDir('cap-tx-');
  const { capture } = withSegment(dir, { durMs: 120_000 });
  const cap = readCapture(dir, capture.id);
  cap.tracks[0].segments[0].audioDeletedAt = new Date().toISOString();
  fs.writeFileSync(path.join(dir, capture.id, 'capture.json'), JSON.stringify(cap, null, 2));
  assert.deepEqual(planCaptureWork(cap, { windowSec: 60, overlapSec: 5 }), []);
});

// --- doing the work --------------------------------------------------------

/** A fake pipeline: measures every segment as `durMs`, decodes nothing, and
 *  returns one segment of text per window. */
function fakePipeline({ durMs = 120_000, segmentsFor } = {}) {
  const calls = { probe: 0, decode: 0, transcribe: [] };
  return {
    calls,
    probeDurationMs: async () => { calls.probe += 1; return durMs; },
    decodeWindow: async () => { calls.decode += 1; return Buffer.alloc(16); },
    transcribeWindow: async (pcm, { startMs }) => {
      calls.transcribe.push(startMs);
      return segmentsFor
        ? segmentsFor(startMs)
        : [{ text: `words at ${startMs}`, t0_ms: 0, t1_ms: 5000 }];
    },
  };
}

test('transcribeCapture measures an unmeasured segment and persists durMs', async () => {
  const dir = tmpDir('cap-tx-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, seg, 0, Buffer.alloc(64), { now: c.startedAtMs + CHUNK_MS });

  const p = fakePipeline({ durMs: 90_000 });
  await transcribeCapture(dir, c.id, { ...p, windowSec: 60, overlapSec: 5, maxWindows: 10 });

  const after = readCapture(dir, c.id);
  assert.equal(after.tracks[0].segments[0].durMs, 90_000);
  assert.equal(after.tracks[0].segments[0].anchorMs, 0);
  assert.equal(p.calls.probe, 1, 'measured once, then remembered');
});

test('transcribeCapture writes rows and advances BOTH watermarks', async () => {
  const dir = tmpDir('cap-tx-');
  const { capture, trackId } = withSegment(dir, { durMs: 120_000 });
  const p = fakePipeline({ durMs: 120_000 });

  await transcribeCapture(dir, capture.id, { ...p, windowSec: 60, overlapSec: 5, maxWindows: 10 });

  const rows = fs.readFileSync(
    path.join(dir, capture.id, 'transcript', `${trackId}.jsonl`), 'utf8')
    .trim().split('\n').map(l => JSON.parse(l));
  assert.ok(rows.length > 0);
  assert.ok(rows.every(r => typeof r.t0 === 'number' && typeof r.text === 'string'));

  const after = readCapture(dir, capture.id);
  assert.equal(after.tracks[0].transcribedThroughMs, 120_000);
  assert.equal(after.transcribedThroughMs, 120_000,
    'the capture-level watermark is the MINIMUM across lanes, and there is one lane');
});

test('the capture watermark is the MINIMUM across lanes, never the maximum', async () => {
  // Retention guard 3 keys on the capture-level watermark. If it ran ahead of
  // the slowest lane, audio that lane had not been transcribed from would become
  // eligible for deletion -- unrecoverable, since audio is the only source.
  const dir = tmpDir('cap-tx-');
  const c = mk(dir, { sources: 'both' });
  const [mic, sys] = c.tracks;
  for (const tr of [mic, sys]) {
    const seg = rollSegment(dir, c.id, tr.trackId);
    appendChunk(dir, c.id, tr.trackId, seg, 0, Buffer.alloc(64),
      { now: c.startedAtMs + CHUNK_MS });
  }
  const cap = readCapture(dir, c.id);
  for (const [i, durMs] of [120_000, 30_000].entries()) {
    cap.tracks[i].segments[0].durMs = durMs;
    cap.tracks[i].segments[0].anchorMs = 0;
    // Stamped with the bytes it covers -- see withSegment. The system lane is
    // deliberately SHORTER than the mic lane here, and without this it would be
    // re-measured to the mic lane's length and the test would stop testing the
    // minimum-across-lanes rule at all.
    cap.tracks[i].segments[0].durBytes = cap.tracks[i].segments[0].bytes;
  }
  fs.writeFileSync(path.join(dir, c.id, 'capture.json'), JSON.stringify(cap, null, 2));

  const p = fakePipeline({ durMs: 120_000 });
  await transcribeCapture(dir, c.id, { ...p, windowSec: 60, overlapSec: 5, maxWindows: 20 });

  const after = readCapture(dir, c.id);
  assert.equal(after.tracks[0].transcribedThroughMs, 120_000);
  assert.equal(after.tracks[1].transcribedThroughMs, 30_000);
  assert.equal(after.transcribedThroughMs, 30_000, 'the SLOWEST lane governs');
});

test('overlapping windows do not duplicate a phrase in the stored rows', async () => {
  const dir = tmpDir('cap-tx-');
  const { capture, trackId } = withSegment(dir, { durMs: 120_000 });
  // Every window claims to have heard the same phrase near its start, which is
  // exactly what an overlap produces.
  const p = fakePipeline({
    durMs: 120_000,
    segmentsFor: () => [
      { text: 'overlapping phrase', t0_ms: 1000, t1_ms: 3000 },
      { text: 'unique', t0_ms: 30_000, t1_ms: 32_000 },
    ],
  });

  await transcribeCapture(dir, capture.id, { ...p, windowSec: 60, overlapSec: 5, maxWindows: 10 });

  const rows = fs.readFileSync(
    path.join(dir, capture.id, 'transcript', `${trackId}.jsonl`), 'utf8')
    .trim().split('\n').map(l => JSON.parse(l));
  const overlapping = rows.filter(r => r.text === 'overlapping phrase');
  assert.equal(overlapping.length, 1,
    'only the first window keeps a segment sitting inside the overlap');
});

test('transcribeCapture is bounded per call, and resumes where it stopped', async () => {
  const dir = tmpDir('cap-tx-');
  const { capture } = withSegment(dir, { durMs: 600_000 });
  const p = fakePipeline({ durMs: 600_000 });

  const first = await transcribeCapture(dir, capture.id,
    { ...p, windowSec: 60, overlapSec: 5, maxWindows: 2 });
  assert.equal(first.windows, 2, 'a tick does bounded work');
  const mid = readCapture(dir, capture.id).tracks[0].transcribedThroughMs;
  assert.ok(mid > 0 && mid < 600_000);

  await transcribeCapture(dir, capture.id, { ...p, windowSec: 60, overlapSec: 5, maxWindows: 2 });
  assert.ok(readCapture(dir, capture.id).tracks[0].transcribedThroughMs > mid);
});

test('a window that fails twice is marked and SKIPPED, never retried forever', async () => {
  const dir = tmpDir('cap-tx-');
  const { capture, trackId } = withSegment(dir, { durMs: 120_000 });
  const p = fakePipeline({ durMs: 120_000 });
  p.transcribeWindow = async () => { throw new Error('worker died'); };

  const out = await transcribeCapture(dir, capture.id,
    { ...p, windowSec: 60, overlapSec: 5, maxWindows: 4 });

  assert.ok(out.failed > 0, 'the failure is reported, not swallowed');
  const rows = fs.readFileSync(
    path.join(dir, capture.id, 'transcript', `${trackId}.jsonl`), 'utf8')
    .trim().split('\n').map(l => JSON.parse(l));
  assert.ok(rows.some(r => r.failed), 'the gap is VISIBLE in the transcript');
  assert.ok(readCapture(dir, capture.id).tracks[0].transcribedThroughMs > 0,
    'and the watermark moves past it, or the capture is stuck forever');
});

// --- the two ways a tick can destroy audio ---------------------------------

test('measuring STOPS at the first failure, so no anchor is built on a hole', async () => {
  // A later segment's anchor is clamped against the previous segment's END, so
  // measuring past an unmeasured one computes that clamp from `prevEnd = 0` --
  // indistinguishable from a genuinely zero-length predecessor. The bad anchor
  // is then committed and NEVER recomputed (a measured segment is skipped
  // forever), the later segment's watermark advances past where the earlier one
  // really sits, and when the earlier one is finally measured its windows are
  // dropped as "already covered". Never transcribed, then no longer protected by
  // retention guard 3, then deleted. A transient probe failure is all it takes.
  const dir = tmpDir('cap-tx-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const s1 = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, s1, 0, Buffer.alloc(8), { now: c.startedAtMs + CHUNK_MS });
  const s2 = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, s2, 0, Buffer.alloc(8), { now: c.startedAtMs + 300_000 });

  let probes = 0;
  const p = fakePipeline();
  p.probeDurationMs = async () => {
    probes += 1;
    if (probes === 1) throw new Error('transient disk hiccup');
    return 5_000;
  };

  await transcribeCapture(dir, c.id, { ...p, windowSec: 60, overlapSec: 5, maxWindows: 10 });

  const after = readCapture(dir, c.id);
  assert.equal(after.tracks[0].segments[0].durMs, 0, 'the failed one is still unmeasured');
  assert.equal(after.tracks[0].segments[1].durMs, 0,
    'and the one AFTER it was not measured either -- its anchor would be wrong');
  assert.equal(after.tracks[0].transcribedThroughMs, 0, 'so nothing advanced past the hole');
  assert.equal(probes, 1, 'the loop stopped rather than skipping ahead');
});

test('a segment rolled DURING a tick is not clobbered by the watermark write', async () => {
  // The tick reads the capture once and then spends minutes in ffmpeg and a
  // model. nextCaptureForTranscription deliberately prefers a RECORDING capture,
  // so the one being transcribed is usually the one still receiving uploads --
  // this is the common case, not a rare race. Writing back the stale `tracks`
  // array would erase a segment rolled meanwhile: its .webm stays on disk,
  // counted against the disk ceiling, referenced by nothing, never transcribed
  // and unreachable by the retention sweep.
  const dir = tmpDir('cap-tx-');
  const { capture, trackId } = withSegment(dir, { durMs: 120_000 });

  const p = fakePipeline({ durMs: 120_000 });
  let rolledDuring = null;
  const realTranscribe = p.transcribeWindow;
  p.transcribeWindow = async (pcm, ctx) => {
    if (!rolledDuring) {
      // The device uploads while the window is being decoded.
      rolledDuring = rollSegment(dir, capture.id, trackId);
      appendChunk(dir, capture.id, trackId, rolledDuring, 0, Buffer.alloc(16));
    }
    return realTranscribe(pcm, ctx);
  };

  await transcribeCapture(dir, capture.id, { ...p, windowSec: 60, overlapSec: 5, maxWindows: 4 });

  const after = readCapture(dir, capture.id);
  const ids = after.tracks[0].segments.map(s => s.segId);
  assert.ok(ids.includes(rolledDuring),
    `the concurrently rolled segment survived (have ${JSON.stringify(ids)})`);
  assert.ok(after.tracks[0].transcribedThroughMs > 0, 'and the watermark still advanced');
});

test('a chunk appended DURING a tick keeps its lastSeq', async () => {
  // The other half of the same clobber: a reverted lastSeq makes the device's
  // next real chunk look like a gap, forcing a 409 and a segment split nobody
  // asked for.
  const dir = tmpDir('cap-tx-');
  const { capture, trackId, segId } = withSegment(dir, { durMs: 120_000 });

  const p = fakePipeline({ durMs: 120_000 });
  const realTranscribe = p.transcribeWindow;
  let appended = false;
  p.transcribeWindow = async (pcm, ctx) => {
    if (!appended) {
      appended = true;
      appendChunk(dir, capture.id, trackId, segId, 1, Buffer.alloc(16));
    }
    return realTranscribe(pcm, ctx);
  };

  await transcribeCapture(dir, capture.id, { ...p, windowSec: 60, overlapSec: 5, maxWindows: 4 });

  const seg = readCapture(dir, capture.id).tracks[0].segments[0];
  assert.equal(seg.lastSeq, 1, 'the upload that landed mid-tick was not reverted');
});

// --- choosing what to work on ----------------------------------------------

test('a RECORDING capture is transcribed before an ended one', async () => {
  const dir = tmpDir('cap-tx-');
  const old = withSegment(dir, { durMs: 120_000, over: { deviceId: 'd-old' } });
  updateCapture(dir, old.capture.id, { status: 'ended', endReason: 'user' });
  await new Promise(r => setTimeout(r, 5));
  const live = withSegment(dir, { durMs: 120_000, over: { deviceId: 'd-live' } });

  assert.equal(nextCaptureForTranscription(dir), live.capture.id,
    'a live capture trails by one period; a finished one can wait');
});

test('with nothing recording, the OLDEST backlog is drained first', async () => {
  const dir = tmpDir('cap-tx-');
  const first = withSegment(dir, { durMs: 120_000, over: { deviceId: 'd1' } });
  await new Promise(r => setTimeout(r, 5));
  const second = withSegment(dir, { durMs: 120_000, over: { deviceId: 'd2' } });
  for (const c of [first, second]) {
    updateCapture(dir, c.capture.id, { status: 'ended', endReason: 'user' });
  }
  assert.equal(nextCaptureForTranscription(dir), first.capture.id);
});

test('a fully transcribed capture is not chosen', () => {
  const dir = tmpDir('cap-tx-');
  const { capture, trackId } = withSegment(dir, { durMs: 120_000 });
  updateCapture(dir, capture.id, { status: 'ended', endReason: 'user' });
  updateTrack(dir, capture.id, trackId, { transcribedThroughMs: 120_000 });
  assert.equal(nextCaptureForTranscription(dir), null);
});
