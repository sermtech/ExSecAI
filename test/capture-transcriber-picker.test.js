/**
 * RED phase: the picker must select a capture that has never been MEASURED.
 *
 * This is a regression test for a deadlock that made the whole transcription
 * pipeline dead on arrival in production, while every unit test and the
 * end-to-end pipeline smoke stayed green:
 *
 *   planCaptureWork() skips a segment with no `durMs` ("not measured yet"), and
 *   ONLY transcribeCapture() measures. nextCaptureForTranscription() decided
 *   whether a capture had work by calling planCaptureWork(). So a freshly
 *   recorded capture -- every segment `durMs: 0` -- had no planned work, was
 *   never picked, was therefore never measured, and therefore never had planned
 *   work. Forever.
 *
 * Observed on the owner's machine 2026-07-30: 2.4 MB of audio, 15 chunks, no
 * gaps, `transcribedThroughMs: 0` and an empty transcript directory.
 *
 * The suites missed it because they set `durMs` in their fixtures, and
 * test/manual/capture-pipeline-smoke.mjs calls transcribeCapture DIRECTLY --
 * it proves the pipeline and never touches the picker that feeds it.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';

import {
  createCapture, rollSegment, appendChunk, updateCapture,
} from '../scripts/dashboard/server/lib/capture-store.js';
import {
  nextCaptureForTranscription, captureNeedsTranscription,
} from '../scripts/dashboard/server/lib/capture-transcriber.js';

const T0 = Date.UTC(2026, 6, 30, 9, 0, 0);

function dir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cap-pick-'));
}

/** Exactly what a real recording leaves behind before anything has run. */
function freshlyRecorded(capturesDir, deviceId, startedAtMs, chunks = 3) {
  const capture = createCapture(capturesDir, {
    deviceId, deviceName: deviceId, sources: 'mic', now: startedAtMs,
  });
  const trackId = capture.tracks[0].trackId;
  const segId = rollSegment(capturesDir, capture.id, trackId);
  for (let i = 0; i < chunks; i++) {
    appendChunk(capturesDir, capture.id, trackId, segId, i, Buffer.alloc(1024, i + 1),
      { now: startedAtMs + (i + 1) * 10_000 });
  }
  return capture;
}

test('a freshly recorded capture IS picked, though nothing has measured it', () => {
  const capturesDir = dir();
  const capture = freshlyRecorded(capturesDir, 'dev-1', T0);

  assert.equal(nextCaptureForTranscription(capturesDir), capture.id,
    'unmeasured audio is work; only transcribeCapture can measure it');
});

test('a capture that recorded nothing is NOT picked', () => {
  // A capture created and stopped without a byte arriving has nothing to do,
  // and picking it every tick would spin the pool forever on empty work.
  const capturesDir = dir();
  createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'Desk PC', sources: 'mic', now: T0,
  });
  assert.equal(nextCaptureForTranscription(capturesDir), null);
});

test('a rolled-but-empty segment is not mistaken for work', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'Desk PC', sources: 'mic', now: T0,
  });
  rollSegment(capturesDir, capture.id, capture.tracks[0].trackId);

  assert.equal(nextCaptureForTranscription(capturesDir), null,
    'no bytes arrived, so there is nothing to measure');
});

test('a segment whose audio has expired is not work', () => {
  const capturesDir = dir();
  const capture = freshlyRecorded(capturesDir, 'dev-1', T0);
  const file = path.join(capturesDir, capture.id, 'capture.json');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  rec.tracks[0].segments[0].audioDeletedAt = new Date(T0).toISOString();
  fs.writeFileSync(file, JSON.stringify(rec));

  assert.equal(nextCaptureForTranscription(capturesDir), null,
    'the bytes are gone; measuring them is not possible and not useful');
});

test('a LIVE capture is preferred over an ended one, both unmeasured', () => {
  // The priority rule survives the fix: a recording capture is what the user is
  // watching the watermark on, and an ended one is backfill.
  const capturesDir = dir();
  const ended = freshlyRecorded(capturesDir, 'dev-old', T0);
  updateCapture(capturesDir, ended.id, { status: 'ended', endReason: 'user' }, T0 + 60_000);
  const live = freshlyRecorded(capturesDir, 'dev-new', T0 + 100_000);

  assert.equal(nextCaptureForTranscription(capturesDir), live.id);
});

test('captureNeedsTranscription is the one predicate, and it is exported', () => {
  // Exported because the tick LOGS with it: a tick that picks nothing while
  // un-transcribed audio exists is the anomaly worth seeing, and it was
  // invisible for exactly as long as this predicate lived inside the picker.
  const capturesDir = dir();
  const capture = freshlyRecorded(capturesDir, 'dev-1', T0);
  const rec = JSON.parse(
    fs.readFileSync(path.join(capturesDir, capture.id, 'capture.json'), 'utf8'));

  assert.equal(captureNeedsTranscription(rec), true);
  rec.tracks[0].segments[0].durMs = 30_000;
  // MEASURED means "measured against the bytes it holds". Stamping a duration
  // without saying which bytes it covers describes a segment that has grown
  // since -- which is work, and correctly reads as such.
  rec.tracks[0].segments[0].durBytes = rec.tracks[0].segments[0].bytes;
  rec.tracks[0].transcribedThroughMs = 30_000;
  assert.equal(captureNeedsTranscription(rec), false, 'measured and fully transcribed');
});
