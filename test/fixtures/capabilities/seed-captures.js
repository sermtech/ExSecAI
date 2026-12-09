/**
 * Fixture builders for the `recording` capability's tests.
 *
 * Built through the REAL `capture-store.js` functions (create -> roll ->
 * append -> transcribe -> stop), the same sequence the captures router and the
 * background transcriber drive, rather than hand-written `capture.json` files
 * that could drift from the real schema.
 */
import fs from 'fs';
import path from 'path';
import {
  createCapture, rollSegment, appendChunk, updateCapture, updateTrack,
} from '../../../scripts/dashboard/server/lib/capture-store.js';

function writeTranscript(capturesDir, captureId, trackId, lines) {
  const dir = path.join(capturesDir, captureId, 'transcript');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${trackId}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

/**
 * Still RECORDING, with a transcript partway written -- the "mid-recording"
 * case: audio exists past the transcription watermark (a positive lag), and
 * one transcript row is marked `failed` to exercise the feed's placeholder
 * text and a silent (empty, non-failed) row to exercise the feed's filter.
 */
export function seedRecordingCapture(capturesDir, { now = Date.now() } = {}) {
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-fixture-mic', deviceName: 'Fixture Mic', sources: 'mic', now,
  });
  const trackId = capture.tracks[0].trackId;
  const segId = rollSegment(capturesDir, capture.id, trackId);
  appendChunk(capturesDir, capture.id, trackId, segId, 0, Buffer.from('abc'), { now });

  writeTranscript(capturesDir, capture.id, trackId, [
    { t0: 0, t1: 4000, text: 'Testing one two three.' },
    { t0: 4000, t1: 4500, text: '' }, // silence: filtered out of the feed
    { t0: 5000, t1: 9000, text: '', failed: true, error: 'decode timed out' },
    { t0: 9000, t1: 13000, text: 'Recording is live.' },
  ]);
  updateCapture(capturesDir, capture.id, { transcribedThroughMs: 13000 }, now);

  return capture.id;
}

/** ENDED and FULLY transcribed, with notes -- the "completed" status case. */
export function seedEndedCapture(capturesDir, { now = Date.now() } = {}) {
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-fixture-desk', deviceName: 'Fixture Desk', sources: 'mic', now,
  });
  const trackId = capture.tracks[0].trackId;
  const segId = rollSegment(capturesDir, capture.id, trackId);
  appendChunk(capturesDir, capture.id, trackId, segId, 0, Buffer.from('abc'), { now });

  writeTranscript(capturesDir, capture.id, trackId, [
    { t0: 0, t1: 5000, text: 'A short finished recording.' },
  ]);

  updateTrack(capturesDir, capture.id, trackId, { status: 'stopped', endedAtMs: 5000 }, now + 5000);
  updateCapture(capturesDir, capture.id,
    { status: 'ended', endReason: 'user', transcribedThroughMs: 5000 }, now + 5000);

  fs.writeFileSync(path.join(capturesDir, capture.id, 'notes.md'),
    '# Notes\n\nA short finished recording.\n');

  return capture.id;
}

/**
 * ENDED but transcription has NOT caught up -- the "stopped with
 * transcription pending" case, which stays `working` per the capability's
 * status mapping.
 */
export function seedEndedPendingTranscriptionCapture(capturesDir, { now = Date.now() } = {}) {
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-fixture-pending', deviceName: 'Fixture Pending', sources: 'mic', now,
  });
  const trackId = capture.tracks[0].trackId;
  const segId = rollSegment(capturesDir, capture.id, trackId);
  appendChunk(capturesDir, capture.id, trackId, segId, 0, Buffer.from('abcdef'), { now });

  updateTrack(capturesDir, capture.id, trackId, { status: 'stopped', endedAtMs: 20000 }, now + 20000);
  updateCapture(capturesDir, capture.id,
    { status: 'ended', endReason: 'user', transcribedThroughMs: 4000 }, now + 20000);
  // No transcript file: transcription genuinely has not reached this capture.

  return capture.id;
}

/** A freshly-recording capture with no transcript at all, for the `stop` action. */
export function seedFreshRecordingCapture(capturesDir, { now = Date.now() } = {}) {
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-fixture-stop', deviceName: 'Fixture Stop Target', sources: 'mic', now,
  });
  return capture.id;
}
