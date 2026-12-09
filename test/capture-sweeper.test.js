/**
 * RED phase for Captures -- liveness, auto-finalize, boot adoption, retention.
 * Covers AC6, AC7 (boot), AC9 and AC15 from
 * docs/plans/2026-07-30-captures-acceptance.md.
 *
 * Retention gets a scenario PER GUARD because this is the code path that
 * destroyed 662 MB of user downloads on 2026-07-27. fs.unlinkSync does not use
 * the Recycle Bin, and a running server's sweep is live at all times.
 *
 * The clock is injected everywhere -- no test may depend on wall time.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import {
  readCapture, updateCapture, updateTrack, CAPTURE_OFFLINE_WINDOW_MS,
} from '../scripts/dashboard/server/lib/capture-store.js';
import {
  sweepLiveness, sweepRetention, adoptOnBoot, captureDiskUsageBytes,
} from '../scripts/dashboard/server/lib/capture-sweeper.js';
import { tmpDir, mkCapture as mk } from './helpers/capture-fixtures.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/** Write an audio file for a track and register it, with a controlled mtime. */
function seedSegment(dir, id, trackId, { segId = 'seg-0001', bytes = 1024, endedAt }) {
  const audioDir = path.join(dir, id, 'audio', trackId);
  fs.mkdirSync(audioDir, { recursive: true });
  const file = `${segId}.webm`;
  const full = path.join(audioDir, file);
  fs.writeFileSync(full, Buffer.alloc(bytes));
  if (endedAt) fs.utimesSync(full, new Date(endedAt), new Date(endedAt));
  const cap = JSON.parse(fs.readFileSync(path.join(dir, id, 'capture.json'), 'utf8'));
  const track = cap.tracks.find(t => t.trackId === trackId);
  // MEASURED means measured against a known byte count. `bytes === durBytes`
  // says the probe covered everything this segment holds; without them the
  // segment reads as a pre-`bytes` record whose end nothing can prove, and
  // retention is then forbidden to touch it -- which is the point of that rule
  // and would make every deletion case below untestable.
  track.segments.push({
    segId, file, anchorMs: 0, durMs: 60000, lastSeq: 0, audioDeletedAt: null,
    bytes, durBytes: bytes,
  });
  fs.writeFileSync(path.join(dir, id, 'capture.json'), JSON.stringify(cap, null, 2));
  return full;
}

// --- AC6: liveness and auto-finalize ---------------------------------------
//
// SILENT IS NOT DEAD (offline spec D1). A track silent past 60 s is `stalled`:
// alive, waiting for a device that may be holding audio through an outage. Only
// silence past CAPTURE_OFFLINE_WINDOW_MS, measured from the same `lastChunkAt`,
// makes it `interrupted`.

const SWEEP = { trackSilenceMs: 60_000, finalizeAfterMs: 300_000 };
const WINDOW = CAPTURE_OFFLINE_WINDOW_MS;

test('the offline window is 75 minutes, defined once in capture-store', () => {
  assert.equal(CAPTURE_OFFLINE_WINDOW_MS, 75 * 60 * 1000);
});

test('AC6 a track silent past 60 s is STALLED, not interrupted, and not terminal', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  updateTrack(dir, c.id, t, { lastChunkAt: 1000 });

  sweepLiveness(dir, { now: 1000 + 30_000, ...SWEEP });
  assert.equal(readCapture(dir, c.id).tracks[0].status, 'recording', '30s is not silent enough');

  const report = sweepLiveness(dir, { now: 1000 + 61_000, ...SWEEP });
  const track = readCapture(dir, c.id).tracks[0];
  assert.equal(track.status, 'stalled');
  assert.equal(report.stalled, 1);
  assert.equal(report.interrupted, 0);
  assert.equal(track.terminalAtMs, null, 'stalled is not terminal: no terminalAtMs');
  assert.equal(track.endedAtMs, null, 'and no endedAtMs');
});

test('AC6 a stalled track is interrupted only once silent past the offline window', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  updateTrack(dir, c.id, t, { lastChunkAt: 1000 });

  sweepLiveness(dir, { now: 1000 + 61_000, ...SWEEP });
  // No second clock: the window is measured from lastChunkAt, not from the
  // moment the track went stalled.
  sweepLiveness(dir, { now: 1000 + WINDOW, ...SWEEP });
  assert.equal(readCapture(dir, c.id).tracks[0].status, 'stalled', 'exactly the window is not past it');

  const report = sweepLiveness(dir, { now: 1000 + WINDOW + 1, ...SWEEP });
  const track = readCapture(dir, c.id).tracks[0];
  assert.equal(track.status, 'interrupted');
  assert.equal(report.interrupted, 1);
  assert.equal(track.terminalAtMs, 1000 + WINDOW + 1);
});

test('AC6 a recording track silent past the whole window goes straight to interrupted', () => {
  // A sweep that did not run for over an hour (a sleeping server) must not leave
  // a long-dead lane parked as stalled for another 75 minutes.
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir);
  updateTrack(dir, c.id, c.tracks[0].trackId, { lastChunkAt: 1000 });
  sweepLiveness(dir, { now: 1000 + WINDOW + 1, ...SWEEP });
  assert.equal(readCapture(dir, c.id).tracks[0].status, 'interrupted');
});

test('AC6 a capture whose tracks are all dead finalizes itself, with no client', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir, { sources: 'both' });
  for (const t of c.tracks) updateTrack(dir, c.id, t.trackId, { lastChunkAt: 1000 });

  sweepLiveness(dir, { now: 1000 + WINDOW + 1, ...SWEEP });
  assert.equal(readCapture(dir, c.id).status, 'recording', 'interrupted but not yet 5 minutes');

  sweepLiveness(dir, { now: 1000 + WINDOW + 1 + 301_000, ...SWEEP });
  const after = readCapture(dir, c.id);
  assert.equal(after.status, 'ended');
  assert.equal(after.endReason, 'interrupted');
});

test('AC6 finalize WAITS on a stalled track: a quiet device is not a dead one', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir, { sources: 'both' });
  const [mic, sys] = c.tracks;
  updateTrack(dir, c.id, mic.trackId, { lastChunkAt: 1000 });
  updateTrack(dir, c.id, sys.trackId, { status: 'stopped' }, 1000);

  // Long past the grace for the stopped lane, inside the window for the mic.
  sweepLiveness(dir, { now: 1000 + 30 * 60_000, ...SWEEP });
  const after = readCapture(dir, c.id);
  assert.equal(after.tracks[0].status, 'stalled');
  assert.equal(after.status, 'recording', 'one stalled lane keeps the capture live');
});

test('AC6 one live track keeps the capture alive', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir, { sources: 'both' });
  const [mic, sys] = c.tracks;
  updateTrack(dir, c.id, mic.trackId, { lastChunkAt: 1_000_000 });
  updateTrack(dir, c.id, sys.trackId, { lastChunkAt: 1000 });

  sweepLiveness(dir, { now: 1_000_000 + 10_000, ...SWEEP });
  const after = readCapture(dir, c.id);
  assert.equal(after.status, 'recording');
  assert.equal(after.tracks.find(t => t.trackId === sys.trackId).status, 'stalled');
  assert.equal(after.tracks.find(t => t.trackId === mic.trackId).status, 'recording');
});

// --- AC7: boot adoption ----------------------------------------------------

test('AC7 boot keeps a quiet lane STALLED inside the window, and reaps one past it', () => {
  const dir = tmpDir('cap-sweep-');
  const fresh = mk(dir, { deviceId: 'd1' });
  const quiet = mk(dir, { deviceId: 'd2' });
  const gone = mk(dir, { deviceId: 'd3' });
  const now = 100_000_000;
  updateTrack(dir, fresh.id, fresh.tracks[0].trackId, { lastChunkAt: now - 5_000 });
  updateTrack(dir, quiet.id, quiet.tracks[0].trackId, { lastChunkAt: now - 40 * 60_000 });
  updateTrack(dir, gone.id, gone.tracks[0].trackId, { lastChunkAt: now - WINDOW - 60_000 });

  adoptOnBoot(dir, { now, trackSilenceMs: 60_000 });

  assert.equal(readCapture(dir, fresh.id).tracks[0].status, 'recording');
  const q = readCapture(dir, quiet.id);
  assert.equal(q.tracks[0].status, 'stalled', 'boot shares the sweep rule: silent < window is stalled');
  assert.equal(q.status, 'recording');

  const g = readCapture(dir, gone.id);
  assert.equal(g.tracks[0].status, 'interrupted', 'past the window the lane is reaped at boot');
  // The CAPTURE is not ended at boot -- the ordinary liveness sweep ends it one
  // grace period later, which is what makes a restart survivable.
  assert.equal(g.status, 'recording');
  sweepLiveness(dir, { now: now + 300_000, trackSilenceMs: 60_000 });
  const ended = readCapture(dir, gone.id);
  assert.equal(ended.status, 'ended');
  assert.equal(ended.endReason, 'interrupted');
});

test('AC7 a restart longer than the silence window does not end the capture', () => {
  // A RESTART IS A STALL, and boot used to treat it as proof of death: it passed
  // graceMs 0 on the reasoning that "there was no server to stall". The client
  // is built to outlive one, so the lane is parked as `stalled` and the client's
  // next continuous chunk revives it on the SAME track.
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir, { deviceId: 'd1' });
  const now = 10_000_000;
  // The server was down for two minutes. Nothing could have uploaded.
  updateTrack(dir, c.id, c.tracks[0].trackId, { lastChunkAt: now - 120_000 });

  const report = adoptOnBoot(dir, { now, trackSilenceMs: 60_000 });

  const after = readCapture(dir, c.id);
  assert.equal(after.status, 'recording',
    'the capture survives boot, so the returning client can carry on');
  assert.equal(after.tracks[0].status, 'stalled',
    'the lane waits for its device instead of being declared dead');
  assert.equal(report.ended, 0);
  assert.equal(report.adopted, 1);
});

// --- AC9: retention, one scenario per guard --------------------------------

test('AC9 old, transcribed, unkept audio IS deleted -- and only the audio', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const now = 100 * DAY;
  const file = seedSegment(dir, c.id, t, { endedAt: now - 8 * DAY });
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user', transcribedThroughMs: 60000 });
  fs.writeFileSync(path.join(dir, c.id, 'notes.md'), '# notes');
  fs.writeFileSync(path.join(dir, c.id, 'events.jsonl'), '{}\n');

  const report = sweepRetention(dir, { now, retentionDays: 7 });

  assert.equal(fs.existsSync(file), false, 'audio is deleted');
  assert.equal(report.deleted, 1);
  assert.ok(fs.existsSync(path.join(dir, c.id, 'notes.md')), 'notes survive forever');
  assert.ok(fs.existsSync(path.join(dir, c.id, 'events.jsonl')), 'events survive forever');
  const seg = readCapture(dir, c.id).tracks[0].segments[0];
  assert.ok(seg.audioDeletedAt, 'the record says the audio expired');
});

test('AC9 GUARD 1 -- a recording capture is untouchable, however old its audio', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir);
  const now = 100 * DAY;
  const file = seedSegment(dir, c.id, c.tracks[0].trackId, { endedAt: now - 8 * DAY });
  updateCapture(dir, c.id, { transcribedThroughMs: 60000 });
  assert.equal(readCapture(dir, c.id).status, 'recording');

  sweepRetention(dir, { now, retentionDays: 7 });

  assert.ok(fs.existsSync(file), 'a live capture keeps every byte');
});

test('AC9 GUARD 2 -- kept audio is never deleted', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir);
  const now = 100 * DAY;
  const file = seedSegment(dir, c.id, c.tracks[0].trackId, { endedAt: now - 30 * DAY });
  updateCapture(dir, c.id, {
    status: 'ended', endReason: 'user', keep: true, transcribedThroughMs: 60000,
  });

  sweepRetention(dir, { now, retentionDays: 7 });

  assert.ok(fs.existsSync(file), 'keep:true exempts audio forever');
});

test('AC9 GUARD 3 -- untranscribed audio is never deleted, and is counted', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir);
  const now = 100 * DAY;
  const file = seedSegment(dir, c.id, c.tracks[0].trackId, { endedAt: now - 20 * DAY });
  // Ended long ago, not kept, but transcription never reached it.
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user', transcribedThroughMs: 0 });

  const report = sweepRetention(dir, { now, retentionDays: 7 });

  assert.ok(fs.existsSync(file), 'retention may NOT outrun transcription');
  assert.equal(report.deleted, 0);
  assert.equal(report.waitingOnTranscription, 1, 'the user is told why it is still here');
});

test('AC9 GUARD 4 -- age is measured from segment end, so a young segment survives', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const now = 100 * DAY;
  const old = seedSegment(dir, c.id, t, { segId: 'seg-0001', endedAt: now - 9 * DAY });
  const recent = seedSegment(dir, c.id, t, { segId: 'seg-0002', endedAt: now - 1 * DAY });
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user', transcribedThroughMs: 999999999 });

  sweepRetention(dir, { now, retentionDays: 7 });

  assert.equal(fs.existsSync(old), false);
  assert.ok(fs.existsSync(recent), 'a segment younger than the window survives its older sibling');
});

test('AC9 the sweep is idempotent and never throws on an already-deleted segment', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir);
  const now = 100 * DAY;
  seedSegment(dir, c.id, c.tracks[0].trackId, { endedAt: now - 8 * DAY });
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user', transcribedThroughMs: 60000 });

  assert.equal(sweepRetention(dir, { now, retentionDays: 7 }).deleted, 1);
  assert.equal(sweepRetention(dir, { now, retentionDays: 7 }).deleted, 0, 'second pass is a no-op');
});

// --- the sweep must survive a malformed tree -------------------------------
//
// None of these was covered until a review pointed at them, and they are the
// 2026-07-27 shape: the sweep runs on an hourly interval in a live server, an
// uncaught exception in this process is FATAL by design (lib/crash-log.js), and
// a throw partway through means every capture after it silently keeps its audio
// forever -- or, worse, that the loop is later "fixed" by someone who removes
// the guard rather than the cause.

test('a corrupt capture.json does not stop the sweep, and is never deleted from', () => {
  const dir = tmpDir('cap-sweep-');
  const now = 100 * DAY;

  const bad = mk(dir, { deviceId: 'd-bad' });
  const badFile = seedSegment(dir, bad.id, bad.tracks[0].trackId, { endedAt: now - 9 * DAY });
  fs.writeFileSync(path.join(dir, bad.id, 'capture.json'), '{ truncated mid-writ');

  const good = mk(dir, { deviceId: 'd-good' });
  const goodFile = seedSegment(dir, good.id, good.tracks[0].trackId, { endedAt: now - 9 * DAY });
  updateCapture(dir, good.id, {
    status: 'ended', endReason: 'user', transcribedThroughMs: 60000,
  });

  const report = sweepRetention(dir, { now, retentionDays: 7 });

  assert.equal(fs.existsSync(goodFile), false, 'the healthy capture is still swept');
  assert.equal(report.deleted, 1);
  assert.ok(fs.existsSync(badFile),
    'never delete on the basis of a record that could not be parsed');
});

test('a capture directory with no capture.json is ignored, not crashed on', () => {
  const dir = tmpDir('cap-sweep-');
  const now = 100 * DAY;
  // An aborted create, or a directory left by an older bug.
  fs.mkdirSync(path.join(dir, 'capture-2026-07-30_09-00-00-aaaaaa', 'audio'), { recursive: true });

  const c = mk(dir, { deviceId: 'd1' });
  const file = seedSegment(dir, c.id, c.tracks[0].trackId, { endedAt: now - 9 * DAY });
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user', transcribedThroughMs: 60000 });

  assert.doesNotThrow(() => sweepRetention(dir, { now, retentionDays: 7 }));
  assert.equal(fs.existsSync(file), false);
  assert.doesNotThrow(() => sweepLiveness(dir, { now, trackSilenceMs: 60_000, finalizeAfterMs: 1 }));
});

test('a segment the record claims exists, whose file is gone, reconciles quietly', () => {
  const dir = tmpDir('cap-sweep-');
  const now = 100 * DAY;
  const c = mk(dir, { deviceId: 'd1' });
  const file = seedSegment(dir, c.id, c.tracks[0].trackId, { endedAt: now - 9 * DAY });
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user', transcribedThroughMs: 60000 });

  // The shape a prior sweep leaves behind if it unlinks and then dies before
  // persisting audioDeletedAt -- or a manual deletion, or a botched migration.
  fs.unlinkSync(file);

  const report = sweepRetention(dir, { now, retentionDays: 7 });

  assert.equal(report.deleted, 0, 'nothing was deleted here -- the bookkeeping was wrong');
  assert.ok(readCapture(dir, c.id).tracks[0].segments[0].audioDeletedAt,
    'the record is reconciled so the UI stops offering a player for missing bytes');
});

test('GUARD 3 also covers a segment whose duration was never measured', () => {
  const dir = tmpDir('cap-sweep-');
  const now = 100 * DAY;
  const c = mk(dir, { deviceId: 'd1' });
  const t = c.tracks[0].trackId;
  const audioDir = path.join(dir, c.id, 'audio', t);
  fs.mkdirSync(audioDir, { recursive: true });
  const file = path.join(audioDir, 'seg-0001.webm');
  fs.writeFileSync(file, Buffer.alloc(1024));
  fs.utimesSync(file, new Date(now - 30 * DAY), new Date(now - 30 * DAY));

  // durMs 0: the transcriber stamps it after ffmpeg decodes the segment, so an
  // unmeasured segment has by definition never been through it. Computing its
  // end as anchor + 0 would make it look like it ended at time zero and was
  // therefore covered by ANY watermark -- deletable while untranscribed.
  const cap = JSON.parse(fs.readFileSync(path.join(dir, c.id, 'capture.json'), 'utf8'));
  cap.tracks[0].segments.push({
    segId: 'seg-0001', file: 'seg-0001.webm', anchorMs: 0, durMs: 0, lastSeq: 0,
    audioDeletedAt: null,
  });
  fs.writeFileSync(path.join(dir, c.id, 'capture.json'), JSON.stringify(cap, null, 2));
  updateCapture(dir, c.id, {
    status: 'ended', endReason: 'user', transcribedThroughMs: 999999999,
  });

  const report = sweepRetention(dir, { now, retentionDays: 7 });

  assert.ok(fs.existsSync(file), 'an unmeasured segment is untranscribed, not covered');
  assert.equal(report.deleted, 0);
  assert.equal(report.waitingOnTranscription, 1);
});

test('AC15 the ceiling deletes nothing that retention would not have deleted anyway', () => {
  const dir = tmpDir('cap-sweep-');
  const now = 100 * DAY;
  const c = mk(dir, { deviceId: 'd1' });
  const file = seedSegment(dir, c.id, c.tracks[0].trackId, { endedAt: now - 1 * DAY });
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user', transcribedThroughMs: 60000 });

  // Way over any plausible ceiling. The ceiling refuses new captures; it is not
  // a second, hungrier deletion path.
  const report = sweepRetention(dir, { now, retentionDays: 7 });

  assert.ok(fs.existsSync(file), 'a 1-day-old segment survives regardless of disk pressure');
  assert.equal(report.deleted, 0);
});

// --- AC15: disk accounting -------------------------------------------------

test('a segment.file containing a traversal is REFUSED, not unlinked', () => {
  // capture.json is a file on disk. Nothing in the running system writes a bad
  // `file` or `trackId` today -- both are server-computed -- but this sweep runs
  // unattended, hourly, forever, over every capture the server has ever made. A
  // hand edit, a restored backup, a future code path or plain corruption would
  // otherwise be enough for path.join to normalize a `..` and for unlinkSync to
  // delete whatever it resolved to, with no operator action at all.
  const dir = tmpDir('cap-sweep-');
  const now = 100 * DAY;
  const c = mk(dir, { deviceId: 'd1' });

  const bystander = path.join(dir, 'DO-NOT-DELETE.txt');
  fs.writeFileSync(bystander, 'evidence');
  fs.utimesSync(bystander, new Date(now - 30 * DAY), new Date(now - 30 * DAY));

  const cap = JSON.parse(fs.readFileSync(path.join(dir, c.id, 'capture.json'), 'utf8'));
  cap.tracks[0].segments.push({
    segId: 'seg-0001', file: '../../../DO-NOT-DELETE.txt',
    anchorMs: 0, durMs: 1000, lastSeq: 0, audioDeletedAt: null,
  });
  fs.writeFileSync(path.join(dir, c.id, 'capture.json'), JSON.stringify(cap, null, 2));
  updateCapture(dir, c.id, {
    status: 'ended', endReason: 'user', transcribedThroughMs: 999999999,
  });

  const report = sweepRetention(dir, { now, retentionDays: 7 });

  assert.ok(fs.existsSync(bystander), 'the sweep did not follow the traversal');
  assert.equal(report.deleted, 0);
});

test('a trackId containing a traversal is REFUSED too', () => {
  const dir = tmpDir('cap-sweep-');
  const now = 100 * DAY;
  const c = mk(dir, { deviceId: 'd1' });

  const bystander = path.join(dir, 'ALSO-KEEP.txt');
  fs.writeFileSync(bystander, 'evidence');
  fs.utimesSync(bystander, new Date(now - 30 * DAY), new Date(now - 30 * DAY));

  const cap = JSON.parse(fs.readFileSync(path.join(dir, c.id, 'capture.json'), 'utf8'));
  // Exactly two levels up from <dir>/<id>/audio/ lands back in <dir>, where the
  // bystander is. A deeper traversal would escape past it and pass by accident.
  cap.tracks[0].trackId = '../..';
  cap.tracks[0].segments.push({
    segId: 'seg-0001', file: 'ALSO-KEEP.txt',
    anchorMs: 0, durMs: 1000, lastSeq: 0, audioDeletedAt: null,
  });
  fs.writeFileSync(path.join(dir, c.id, 'capture.json'), JSON.stringify(cap, null, 2));
  updateCapture(dir, c.id, {
    status: 'ended', endReason: 'user', transcribedThroughMs: 999999999,
  });

  sweepRetention(dir, { now, retentionDays: 7 });
  assert.ok(fs.existsSync(bystander));
});

test('an EMPTY segment is not "waiting on transcription" forever', () => {
  // A segment that was rolled and never received a chunk holds no audio and can
  // never be transcribed, so counting it as waiting would keep a capture in the
  // "waiting on transcription before cleanup" tally permanently -- and that
  // tally is what the disk-ceiling message shows the user as the reason their
  // disk is not clearing. A standing lie about why they cannot record.
  const dir = tmpDir('cap-sweep-');
  const now = 100 * DAY;
  const c = mk(dir, { deviceId: 'd1' });
  const t = c.tracks[0].trackId;
  const audioDir = path.join(dir, c.id, 'audio', t);
  fs.mkdirSync(audioDir, { recursive: true });
  const file = path.join(audioDir, 'seg-0001.webm');
  fs.writeFileSync(file, Buffer.alloc(0));
  fs.utimesSync(file, new Date(now - 30 * DAY), new Date(now - 30 * DAY));

  const cap = JSON.parse(fs.readFileSync(path.join(dir, c.id, 'capture.json'), 'utf8'));
  cap.tracks[0].segments.push({
    segId: 'seg-0001', file: 'seg-0001.webm', anchorMs: null, durMs: 0,
    lastSeq: -1, audioDeletedAt: null,
  });
  fs.writeFileSync(path.join(dir, c.id, 'capture.json'), JSON.stringify(cap, null, 2));
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user' });

  const report = sweepRetention(dir, { now, retentionDays: 7 });
  assert.equal(report.waitingOnTranscription, 0, 'nothing is waiting on an empty segment');
});

test('AC15 captureDiskUsageBytes sums audio only', () => {
  const dir = tmpDir('cap-sweep-');
  const c = mk(dir);
  seedSegment(dir, c.id, c.tracks[0].trackId, { bytes: 2048 });
  fs.writeFileSync(path.join(dir, c.id, 'notes.md'), 'x'.repeat(500));
  assert.equal(captureDiskUsageBytes(dir), 2048, 'notes and transcripts are not audio');
});
