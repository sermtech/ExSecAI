/**
 * RED phase: stopping a capture must stop its TRACKS.
 *
 * Observed on the owner's machine 2026-07-30. A capture stopped normally by the
 * user ended like this:
 *
 *   "status": "ended", "endReason": "user", "endedAtMs": 1785437505739,
 *   "tracks": [{ "status": "recording", "endedAtMs": null, ... }]
 *
 * `POST /:id/stop` moved the CAPTURE and left the track recording forever, and
 * the liveness sweep cannot clean it up because it skips captures that are not
 * live. Three things downstream then read that record and say something false:
 *
 *  - `summarizeCaptures` measures an ended capture's length from its tracks'
 *    `endedAtMs`, so the page shows a two-and-a-half-minute recording as 0s;
 *  - `CaptureAudio` labels the last segment of a `recording` track "live", so a
 *    finished capture claims to still be going;
 *  - `recordingLanes` counts a lane that is not recording.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import capturesRouter from '../scripts/dashboard/server/routes/content/captures.js';
import { readCapture, createCapture, updateTrack } from '../scripts/dashboard/server/lib/capture-store.js';
import { adoptOnBoot } from '../scripts/dashboard/server/lib/capture-sweeper.js';
import { summarizeCaptures } from '../scripts/dashboard/server/lib/capture-summary.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

const organizerAgent = { run: async () => { throw new Error('not expected here'); } };

function harness() {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-stop-'));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-stop-cfg-'));
  const app = express();
  app.use(express.json());
  app.use('/api/captures', capturesRouter({ capturesDir, configDir, organizerAgent }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (method, p, body) => fetch(`${base}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { capturesDir, req, base };
}

/** A capture with real chunks on one track, as a recording device leaves it. */
async function recorded(h, { sources = 'mic' } = {}) {
  const capture = await (await h.req('POST', '/api/captures',
    { deviceId: 'dev-1', deviceName: 'PC-srv', sources })).json();
  for (const track of capture.tracks) {
    const { segId } = await (await h.req(
      'POST', `/api/captures/${capture.id}/tracks/${track.trackId}/segments`)).json();
    await fetch(`${h.base}/api/captures/${capture.id}/tracks/${track.trackId}` +
      `/segments/${segId}/chunks/0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.alloc(2048, 1),
    });
  }
  return capture;
}

test('POST /stop stops every recording track, not just the capture', async () => {
  const h = harness();
  const capture = await recorded(h, { sources: 'both' });

  await h.req('POST', `/api/captures/${capture.id}/stop`);

  const after = readCapture(h.capturesDir, capture.id);
  assert.equal(after.status, 'ended');
  assert.deepEqual(after.tracks.map(t => t.status), ['stopped', 'stopped']);
  for (const track of after.tracks) {
    assert.ok(track.endedAtMs > 0, 'each lane records how far its audio reached');
    assert.ok(track.terminalAtMs > 0);
  }
});

test('and the summary then reports the real length, not 0s', async () => {
  const h = harness();
  const capture = await recorded(h);
  await h.req('POST', `/api/captures/${capture.id}/stop`);

  const [row] = summarizeCaptures(h.capturesDir);
  assert.ok(row.durationMs > 0,
    'an ended capture is measured from its audio; a track left recording measures 0');
  assert.equal(row.recordingLanes, 0);
  assert.equal(row.interrupted, false, 'a normal stop is not an interruption');
});

test('a track that already ended is left exactly as it was', async () => {
  // Terminal statuses are terminal. A track the sweeper already interrupted must
  // not be rewritten to `stopped` by a later stop -- that would erase the record
  // that its audio has a hole in it.
  const h = harness();
  const capture = await recorded(h);
  const trackId = capture.tracks[0].trackId;

  const file = path.join(h.capturesDir, capture.id, 'capture.json');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  rec.tracks[0].status = 'interrupted';
  rec.tracks[0].terminalAtMs = 111;
  rec.tracks[0].endedAtMs = 222;
  fs.writeFileSync(file, JSON.stringify(rec));

  await h.req('POST', `/api/captures/${capture.id}/stop`);

  const after = readCapture(h.capturesDir, capture.id);
  const track = after.tracks.find(t => t.trackId === trackId);
  assert.equal(track.status, 'interrupted');
  assert.equal(track.terminalAtMs, 111);
  assert.equal(track.endedAtMs, 222);
});

test('stopping an already-ended capture does not throw', async () => {
  const h = harness();
  const capture = await recorded(h);
  await h.req('POST', `/api/captures/${capture.id}/stop`);
  const second = await h.req('POST', `/api/captures/${capture.id}/stop`);
  assert.equal(second.status, 200, 'the transition table treats ended -> ended as a no-op');
});

test('stop on an already-ended capture is IDEMPOTENT: endReason is not rewritten', async () => {
  // A deferred stop (offline spec D6) can land after the window closed and the
  // sweep ended the capture as `interrupted`. Overwriting that with 'user'
  // would rewrite the record's history of a hole in the audio.
  const h = harness();
  const capture = await recorded(h);
  const file = path.join(h.capturesDir, capture.id, 'capture.json');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  rec.status = 'ended';
  rec.endReason = 'interrupted';
  rec.endedAt = new Date(123_456).toISOString();
  rec.endedAtMs = 123_456;
  rec.tracks[0].status = 'interrupted';
  rec.tracks[0].terminalAtMs = 111;
  fs.writeFileSync(file, JSON.stringify(rec, null, 2));
  const before = fs.readFileSync(file, 'utf8');

  const res = await h.req('POST', `/api/captures/${capture.id}/stop`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.endReason, 'interrupted');
  assert.equal(body.endedAtMs, 123_456);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the record on disk is untouched');
});

test('stop moves STALLED tracks to stopped too', async () => {
  const h = harness();
  const capture = await recorded(h, { sources: 'both' });
  const [mic, sys] = capture.tracks;
  updateTrack(h.capturesDir, capture.id, mic.trackId, { status: 'stalled' });

  const res = await h.req('POST', `/api/captures/${capture.id}/stop`);
  assert.equal(res.status, 200);
  const after = readCapture(h.capturesDir, capture.id);
  assert.equal(after.status, 'ended');
  assert.equal(after.endReason, 'user');
  assert.equal(after.tracks.find(t => t.trackId === mic.trackId).status, 'stopped');
  assert.equal(after.tracks.find(t => t.trackId === sys.trackId).status, 'stopped');
  assert.ok(after.tracks.every(t => t.terminalAtMs != null && t.endedAtMs != null));
});

/**
 * Boot reconciles records that already carry the broken shape.
 *
 * The route no longer creates an ended capture with a recording track, but the
 * owner's disk has one from before the fix -- 2.4 MB of audio, `status: ended`,
 * `tracks[0].status: recording`, `endedAtMs: null` -- and the liveness sweep
 * cannot touch it because it skips captures that are not live. Boot is where a
 * record is reconciled against its own invariants, so it is fixed there rather
 * than by hand-editing a user's data.
 */
test('adoptOnBoot repairs an ended capture whose track is still recording', async () => {
  const h = harness();
  const capture = await recorded(h);

  // The exact shape found on disk: the capture ended, the track did not.
  const file = path.join(h.capturesDir, capture.id, 'capture.json');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  rec.status = 'ended';
  rec.endReason = 'user';
  rec.endedAtMs = rec.startedAtMs + 150_000;
  fs.writeFileSync(file, JSON.stringify(rec));

  const result = adoptOnBoot(h.capturesDir);
  assert.equal(result.reconciled, 1);

  const after = readCapture(h.capturesDir, capture.id);
  assert.equal(after.tracks[0].status, 'stopped');
  assert.ok(after.tracks[0].endedAtMs > 0);
  assert.ok(summarizeCaptures(h.capturesDir)[0].durationMs > 0,
    'and the page stops reporting it as 0s long');
});

test('a capture that ended by INTERRUPTION reconciles its lanes as interrupted', () => {
  // The status mirrors the capture's own endReason: that is the only evidence
  // about how the lane really ended. Assigning `stopped` here would hide a gap
  // that genuinely happened.
  const h = harness();
  const dir = h.capturesDir;
  const capture = createCapture(dir, {
    deviceId: 'dev-x', deviceName: 'Phone', sources: 'mic', now: Date.now() - 60_000,
  });
  const file = path.join(dir, capture.id, 'capture.json');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  rec.status = 'ended';
  rec.endReason = 'interrupted';
  fs.writeFileSync(file, JSON.stringify(rec));

  adoptOnBoot(dir);
  assert.equal(readCapture(dir, capture.id).tracks[0].status, 'interrupted');
});
