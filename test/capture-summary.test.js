/**
 * RED phase: the capture SUMMARY -- the payload behind the `captures` stream
 * topic and the inbox list.
 *
 * What is pinned here is that the summary is BOUNDED and DERIVED. Bounded,
 * because it rides the one multiplexed SSE connection and is recomputed on every
 * chunk heartbeat: shipping each capture's full `tracks` array would put every
 * segment of every capture on the wire every ten seconds. Derived, because every
 * field a surface needs -- is it live, how far behind is transcription, has the
 * audio expired, is a lane interrupted -- has to come out of the record rather
 * than being asked for separately, or the REC pill costs one request per capture.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';

import {
  createCapture, updateCapture, updateTrack, rollSegment, appendChunk,
} from '../scripts/dashboard/server/lib/capture-store.js';
import { summarizeCaptures } from '../scripts/dashboard/server/lib/capture-summary.js';

function dir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cap-summary-'));
}

const T0 = Date.UTC(2026, 6, 30, 9, 0, 0);

test('a live capture reports its lanes, elapsed time and transcription lag', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'Desk PC', sources: 'both', now: T0,
  });
  updateCapture(capturesDir, capture.id, { transcribedThroughMs: 60_000 }, T0);

  const [row] = summarizeCaptures(capturesDir, { now: T0 + 300_000 });

  assert.equal(row.id, capture.id);
  assert.equal(row.deviceName, 'Desk PC');
  assert.equal(row.live, true);
  assert.deepEqual(row.lanes, ['mic', 'system']);
  assert.equal(row.recordingLanes, 2);
  assert.equal(row.durationMs, 300_000, 'a live capture is as long as it has been running');
  assert.equal(row.lagMs, 240_000, '5 minutes of audio, 1 minute transcribed');
});

test('the summary carries no tracks or segments -- it rides the shared SSE stream', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'Desk PC', sources: 'mic', now: T0,
  });
  const trackId = capture.tracks[0].trackId;
  const segId = rollSegment(capturesDir, capture.id, trackId);
  appendChunk(capturesDir, capture.id, trackId, segId, 0, Buffer.from('x'), { now: T0 + 10_000 });

  const [row] = summarizeCaptures(capturesDir, { now: T0 + 20_000 });

  assert.equal(row.tracks, undefined);
  assert.equal(row.segments, undefined);
});

test('an ended capture measures its duration from the audio, not the clock', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'Phone', sources: 'mic', now: T0,
  });
  updateTrack(capturesDir, capture.id, capture.tracks[0].trackId,
    { status: 'stopped', endedAtMs: 120_000 }, T0 + 120_000);
  updateCapture(capturesDir, capture.id,
    { status: 'ended', endReason: 'user', transcribedThroughMs: 120_000 }, T0 + 120_000);

  // Hours later, the duration must not have grown.
  const [row] = summarizeCaptures(capturesDir, { now: T0 + 6 * 3600_000 });

  assert.equal(row.live, false);
  assert.equal(row.durationMs, 120_000);
  assert.equal(row.lagMs, 0);
});

test('an interrupted lane is flagged, because it means a hole in the audio', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'Phone', sources: 'both', now: T0,
  });
  updateTrack(capturesDir, capture.id, capture.tracks[1].trackId,
    { status: 'interrupted' }, T0 + 60_000);

  const [row] = summarizeCaptures(capturesDir, { now: T0 + 90_000 });

  assert.equal(row.interrupted, true);
  assert.equal(row.recordingLanes, 1, 'the surviving lane is still counted');
  assert.equal(row.live, true, 'one dead lane does not end the capture');
});

test('a stalled lane is counted apart: live, not recording, not interrupted', () => {
  // "This device has gone quiet and the server is still waiting for it."
  const capturesDir = dir();
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'Phone', sources: 'both', now: T0,
  });
  for (const t of capture.tracks) {
    updateTrack(capturesDir, capture.id, t.trackId, { status: 'stalled' }, T0 + 90_000);
  }

  const [row] = summarizeCaptures(capturesDir, { now: T0 + 120_000 });

  assert.equal(row.live, true);
  assert.equal(row.recordingLanes, 0);
  assert.equal(row.stalledLanes, 2);
  assert.equal(row.interrupted, false, 'stalled is not a hole in the audio');
});

test('audio reads as expired only once every segment has actually been swept', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'Desk PC', sources: 'mic', now: T0,
  });
  const trackId = capture.tracks[0].trackId;
  const a = rollSegment(capturesDir, capture.id, trackId);
  appendChunk(capturesDir, capture.id, trackId, a, 0, Buffer.from('x'), { now: T0 + 10_000 });
  const b = rollSegment(capturesDir, capture.id, trackId);
  appendChunk(capturesDir, capture.id, trackId, b, 0, Buffer.from('y'), { now: T0 + 20_000 });

  const stamp = (segIndex) => {
    const file = path.join(capturesDir, capture.id, 'capture.json');
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    rec.tracks[0].segments[segIndex].audioDeletedAt = new Date(T0).toISOString();
    fs.writeFileSync(file, JSON.stringify(rec));
  };

  stamp(0);
  assert.equal(summarizeCaptures(capturesDir, { now: T0 })[0].audioExpired, false,
    'one expired segment is not an expired capture -- the rest still plays');

  stamp(1);
  assert.equal(summarizeCaptures(capturesDir, { now: T0 })[0].audioExpired, true);
});

test('a capture with no audio at all is not reported as expired', () => {
  const capturesDir = dir();
  createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'Desk PC', sources: 'mic', now: T0,
  });

  // Nothing was ever recorded, so there is nothing to have expired. Saying
  // "audio expired" here would tell the user their recording was deleted.
  assert.equal(summarizeCaptures(capturesDir, { now: T0 })[0].audioExpired, false);
});

test('hasNotes reflects notes.md on disk, and the organize ceiling is reported', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'Desk PC', sources: 'mic', now: T0,
  });
  updateTrack(capturesDir, capture.id, capture.tracks[0].trackId,
    { transcribedThroughMs: 90_000 }, T0);

  let [row] = summarizeCaptures(capturesDir, { now: T0 + 120_000 });
  assert.equal(row.hasNotes, false);
  assert.equal(row.organizeCeilingMs, 90_000, 'organizing may not outrun transcription');

  fs.writeFileSync(path.join(capturesDir, capture.id, 'notes.md'), '## 09:00-09:30\n- an idea\n');
  [row] = summarizeCaptures(capturesDir, { now: T0 + 120_000 });
  assert.equal(row.hasNotes, true);
});

test('captures are newest first, and a corrupt one does not blank the list', () => {
  const capturesDir = dir();
  createCapture(capturesDir, { deviceId: 'd1', deviceName: 'A', sources: 'mic', now: T0 });
  const second = createCapture(capturesDir, {
    deviceId: 'd2', deviceName: 'B', sources: 'mic', now: T0 + 1000,
  });
  const broken = createCapture(capturesDir, {
    deviceId: 'd3', deviceName: 'C', sources: 'mic', now: T0 + 2000,
  });
  fs.writeFileSync(path.join(capturesDir, broken.id, 'capture.json'), '{ not json');

  const rows = summarizeCaptures(capturesDir, { now: T0 + 3000 });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, second.id, 'newest first');
});
