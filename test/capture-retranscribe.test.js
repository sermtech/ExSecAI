/**
 * RED phase: a capture whose windows all FAILED must be re-runnable.
 *
 * A failed window advances the watermark on purpose -- retrying it forever
 * wedges the capture, its organizing never starts and retention holds every byte
 * (invariant 9). That rule is right for ONE bad window and wrong for a bad
 * CONFIGURATION, and 2026-07-30 is what the difference costs: every window of
 * the owner's first two captures failed with "unsupported language", the
 * watermark reached the end regardless, and after the fix those recordings would
 * have stayed permanently blank with their audio sitting intact on disk.
 *
 * So the failures have to be COUNTED (or a user sees an empty transcript with no
 * explanation) and the work has to be REDOABLE (or a fixed bug does not help the
 * recordings it already spoiled).
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import capturesRouter from '../scripts/dashboard/server/routes/content/captures.js';
import {
  createCapture, rollSegment, appendChunk, readCapture,
} from '../scripts/dashboard/server/lib/capture-store.js';
import { transcribeCapture } from '../scripts/dashboard/server/lib/capture-transcriber.js';
import { summarizeCaptures } from '../scripts/dashboard/server/lib/capture-summary.js';
import { createCaptureLock } from '../scripts/dashboard/server/lib/capture-lock.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });
const organizerAgent = { run: async () => 'notes' };
const T0 = Date.UTC(2026, 6, 30, 9, 0, 0);

function harness(extraDeps = {}) {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-retry-'));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-retry-cfg-'));
  const app = express();
  app.use(express.json());
  app.use('/api/captures', capturesRouter({ capturesDir, configDir, organizerAgent, ...extraDeps }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (m, p, b) => fetch(`${base}${p}`, {
    method: m,
    headers: { 'Content-Type': 'application/json' },
    body: b === undefined ? undefined : JSON.stringify(b),
  });
  return { capturesDir, req };
}

function recorded(capturesDir) {
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'PC-srv', sources: 'mic', now: T0,
  });
  const trackId = capture.tracks[0].trackId;
  const segId = rollSegment(capturesDir, capture.id, trackId);
  for (let i = 0; i < 3; i++) {
    appendChunk(capturesDir, capture.id, trackId, segId, i, Buffer.alloc(512, i + 1),
      { now: T0 + (i + 1) * 10_000 });
  }
  return capture;
}

/** Deps that measure fine and then fail every window, as the language bug did. */
const failingDeps = {
  probeDurationMs: async () => 30_000,
  decodeWindow: async () => Buffer.alloc(16),
  transcribeWindow: async () => { throw new Error('unsupported language (status 10)'); },
};

const workingDeps = {
  probeDurationMs: async () => 30_000,
  decodeWindow: async () => Buffer.alloc(16),
  transcribeWindow: async () => ([{ t0_ms: 0, t1_ms: 4000, text: 'the real words' }]),
};

test('failed windows are COUNTED on the record, so a blank transcript can be explained', async () => {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-retry-c-'));
  const capture = recorded(capturesDir);

  const result = await transcribeCapture(capturesDir, capture.id, failingDeps);
  assert.ok(result.failed > 0);

  const after1 = readCapture(capturesDir, capture.id);
  assert.equal(after1.failedWindows, result.failed);
  assert.ok(after1.transcribedThroughMs > 0,
    'the watermark still advances -- one bad window may never wedge a capture');

  const [row] = summarizeCaptures(capturesDir);
  assert.equal(row.failedWindows, result.failed, 'and it reaches the page');
});

test('the count is cumulative across ticks, not overwritten', async () => {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-retry-c2-'));
  const capture = recorded(capturesDir);
  // Long enough to plan several windows, so a bounded tick leaves some for the
  // next one -- which is the case the counter has to survive.
  const longDeps = { ...failingDeps, probeDurationMs: async () => 150_000, maxWindows: 1 };
  await transcribeCapture(capturesDir, capture.id, longDeps);
  const first = readCapture(capturesDir, capture.id).failedWindows;
  await transcribeCapture(capturesDir, capture.id, longDeps);
  assert.ok(readCapture(capturesDir, capture.id).failedWindows > first,
    'a second tick adds to the tally rather than replacing it');
});

test('POST /retranscribe resets the watermarks and drops the failed rows', async () => {
  const h = harness();
  const capture = recorded(h.capturesDir);
  await transcribeCapture(h.capturesDir, capture.id, failingDeps);

  const res = await h.req('POST', `/api/captures/${capture.id}/retranscribe`);
  assert.equal(res.status, 200);

  const after1 = readCapture(h.capturesDir, capture.id);
  assert.equal(after1.transcribedThroughMs, 0);
  assert.equal(after1.tracks[0].transcribedThroughMs, 0);
  assert.equal(after1.failedWindows, 0);
  assert.equal(
    fs.existsSync(path.join(h.capturesDir, capture.id, 'transcript', 'mic-1.jsonl')), false,
    'the failed rows are gone rather than being appended to');

  // And the work really is redone, this time by deps that work.
  const redone = await transcribeCapture(h.capturesDir, capture.id, workingDeps);
  assert.ok(redone.windows > 0);
  const rows = fs.readFileSync(
    path.join(h.capturesDir, capture.id, 'transcript', 'mic-1.jsonl'), 'utf8');
  assert.match(rows, /the real words/);
});

test('re-transcribing does NOT touch notes, which the user may have edited', async () => {
  // Re-transcribing is about the machine's reading of the audio. Notes are the
  // thing a person actually keeps, and "Re-organize from scratch" is the
  // separate, deliberately-confirmed action that rebuilds those.
  const h = harness();
  const capture = recorded(h.capturesDir);
  await transcribeCapture(h.capturesDir, capture.id, failingDeps);
  const notes = path.join(h.capturesDir, capture.id, 'notes.md');
  fs.writeFileSync(notes, '## 09:00\n- something I wrote\n');

  await h.req('POST', `/api/captures/${capture.id}/retranscribe`);

  assert.match(fs.readFileSync(notes, 'utf8'), /something I wrote/);
});

test('re-transcribing a capture whose audio has expired is refused, not silently useless', async () => {
  const h = harness();
  const capture = recorded(h.capturesDir);
  await transcribeCapture(h.capturesDir, capture.id, failingDeps);

  const file = path.join(h.capturesDir, capture.id, 'capture.json');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  rec.tracks[0].segments[0].audioDeletedAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(rec));

  const res = await h.req('POST', `/api/captures/${capture.id}/retranscribe`);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'audio_expired');
  assert.ok(readCapture(h.capturesDir, capture.id).transcribedThroughMs > 0,
    'and the watermark is left alone, so retention still knows this audio is done with');
});

test('POST /retranscribe is refused while a transcription pass holds this capture', async () => {
  // A tick holds its capture across minutes of ffmpeg/model awaits while the
  // reset is synchronous. Reset mid-pass deletes the transcript and zeroes the
  // watermarks; the in-flight pass then finishes its windows, appends their rows
  // to the recreated file and RE-ADVANCES the watermark past spans whose rows
  // were just deleted. Those spans read as covered, are never redone, and at day
  // 7 retention deletes the audio that could have refilled them -- a silent hole
  // that becomes permanent. The shared transcribe lock already knows a pass is
  // in flight; the reset must respect it.
  const lock = createCaptureLock();
  const h = harness({ transcribeLock: lock });
  const capture = recorded(h.capturesDir);
  await transcribeCapture(h.capturesDir, capture.id, failingDeps);
  const before = readCapture(h.capturesDir, capture.id).transcribedThroughMs;

  let release;
  const held = lock.run(capture.id, () => new Promise((r) => { release = r; }));

  const res = await h.req('POST', `/api/captures/${capture.id}/retranscribe`);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'transcribe_running');
  assert.equal(readCapture(h.capturesDir, capture.id).transcribedThroughMs, before,
    'the watermark is untouched -- nothing was half-reset');

  release();
  await held;
});

test('a live capture can be re-transcribed -- the failure may be ongoing', async () => {
  const h = harness();
  const capture = recorded(h.capturesDir);
  await transcribeCapture(h.capturesDir, capture.id, failingDeps);

  const res = await h.req('POST', `/api/captures/${capture.id}/retranscribe`);
  assert.equal(res.status, 200, 'a recording capture is exactly the one you want to fix');
});
