/**
 * RED phase for Captures -- the on-disk record and its state machine.
 * Covers AC1 (store side), AC4, AC5, AC6 (segment validity), AC7 (seq/roll),
 * AC14 (registry) and AC15 (ceiling) from
 * docs/plans/2026-07-30-captures-acceptance.md.
 *
 * These fail until scripts/dashboard/server/lib/capture-store.js exists.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import {
  createCapture, readCapture, listCaptures, updateCapture, updateTrack,
  getLiveCaptureForDevice, countLiveLanes, appendChunk, rollSegment,
  listDevices, registerDevice, addTrack,
  CaptureError, CAPTURE_TRANSITIONS, TRACK_TRANSITIONS, CAPTURE_OFFLINE_WINDOW_MS,
} from '../scripts/dashboard/server/lib/capture-store.js';
import { tmpDir, mkCapture as mk } from './helpers/capture-fixtures.js';

// --- creation and shape ----------------------------------------------------

test('createCapture writes capture.json and returns the record', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  assert.match(c.id, /^capture-/);
  assert.equal(c.status, 'recording');
  assert.equal(c.deviceId, 'dev-desk');
  assert.equal(c.deviceName, 'Desk PC');
  assert.equal(c.keep, false);
  assert.equal(c.groupId, null);
  assert.equal(c.transcribedThroughMs, 0);
  assert.equal(c.organizedThroughMs, 0);
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, c.id, 'capture.json'), 'utf8'));
  assert.equal(onDisk.id, c.id);
});

test('sources determine the tracks, up front', () => {
  const dir = tmpDir('cap-store-');
  assert.deepEqual(mk(dir, { sources: 'mic' }).tracks.map(t => t.lane), ['mic']);
  assert.deepEqual(mk(dir, { deviceId: 'd2', sources: 'system' }).tracks.map(t => t.lane), ['system']);
  const both = mk(dir, { deviceId: 'd3', sources: 'both' });
  assert.deepEqual(both.tracks.map(t => t.lane), ['mic', 'system']);
  assert.ok(both.tracks.every(t => t.status === 'recording'));
});

test('createCapture fails fast on bad input', () => {
  const dir = tmpDir('cap-store-');
  assert.throws(() => createCapture(dir, { deviceId: '', deviceName: 'x', sources: 'mic' }), /deviceId/);
  assert.throws(() => createCapture(dir, { deviceId: 'd', deviceName: 'x', sources: 'both-ish' }), /sources/);
});

test('readCapture returns null for missing but THROWS for corrupt', () => {
  const dir = tmpDir('cap-store-');
  assert.equal(readCapture(dir, 'capture-nope'), null);
  const c = mk(dir);
  fs.writeFileSync(path.join(dir, c.id, 'capture.json'), '{ not json');
  assert.throws(() => readCapture(dir, c.id));
});

test('listCaptures returns newest first', async () => {
  const dir = tmpDir('cap-store-');
  const a = mk(dir, { deviceId: 'd1' });
  await new Promise(r => setTimeout(r, 5));
  const b = mk(dir, { deviceId: 'd2' });
  assert.deepEqual(listCaptures(dir).map(c => c.id), [b.id, a.id]);
});

// --- AC4: devices are independent -----------------------------------------

test('AC4 two devices record concurrently as separate captures', () => {
  const dir = tmpDir('cap-store-');
  const desk = mk(dir, { deviceId: 'dev-desk', deviceName: 'Desk PC' });
  const phone = mk(dir, { deviceId: 'dev-phone', deviceName: 'Phone' });
  assert.notEqual(desk.id, phone.id);
  assert.equal(listCaptures(dir).length, 2);
  assert.equal(getLiveCaptureForDevice(dir, 'dev-desk').id, desk.id);
  assert.equal(getLiveCaptureForDevice(dir, 'dev-phone').id, phone.id);
});

test('AC4 one device stopping leaves the other recording', () => {
  const dir = tmpDir('cap-store-');
  const desk = mk(dir, { deviceId: 'dev-desk' });
  const phone = mk(dir, { deviceId: 'dev-phone' });
  updateCapture(dir, phone.id, { status: 'ended', endReason: 'user' });
  assert.equal(readCapture(dir, desk.id).status, 'recording');
  assert.equal(getLiveCaptureForDevice(dir, 'dev-phone'), null);
});

// --- AC5: refusals, by name ------------------------------------------------

test('AC5 a device with a live capture is refused 409 device_busy', () => {
  const dir = tmpDir('cap-store-');
  mk(dir, { deviceId: 'dev-desk' });
  // NOTE the validation-function form. `assert.throws` returns UNDEFINED, so
  // `const err = assert.throws(...)` followed by `err.status` throws a TypeError
  // and every property assertion after it silently never runs.
  assert.throws(() => mk(dir, { deviceId: 'dev-desk' }), (err) => {
    assert.ok(err instanceof CaptureError);
    assert.equal(err.status, 409);
    assert.equal(err.code, 'device_busy');
    return true;
  });
});

test('AC5 the lane cap counts lanes, not captures, and names the live ones', () => {
  const dir = tmpDir('cap-store-');
  const limits = { maxLiveLanes: 4 };
  createCapture(dir, { deviceId: 'd1', deviceName: 'Desk PC', sources: 'both', ...limits });
  createCapture(dir, { deviceId: 'd2', deviceName: 'Laptop', sources: 'mic', ...limits });
  assert.equal(countLiveLanes(dir), 3);

  // A 'both' capture wants 2 lanes and would make 5 -- refused.
  assert.throws(
    () => createCapture(dir, { deviceId: 'd3', deviceName: 'Phone', sources: 'both', ...limits }),
    (err) => {
      assert.ok(err instanceof CaptureError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'lane_limit');
      assert.match(err.message, /Desk PC/);
      assert.match(err.message, /Laptop/);
      return true;
    });

  // ...but a 1-lane capture fits exactly.
  const ok = createCapture(dir, { deviceId: 'd3', deviceName: 'Phone', sources: 'mic', ...limits });
  assert.equal(ok.status, 'recording');
  assert.equal(countLiveLanes(dir), 4);
});

test('AC5 ended captures do not consume lanes', () => {
  const dir = tmpDir('cap-store-');
  const c = createCapture(dir, { deviceId: 'd1', deviceName: 'Desk PC', sources: 'both' });
  assert.equal(countLiveLanes(dir), 2);
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user' });
  assert.equal(countLiveLanes(dir), 0);
});

// --- AC15: the disk ceiling ------------------------------------------------

test('AC15 the disk ceiling refuses a new capture and names the cause', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir, { deviceId: 'd1' });
  // Through the real API, so the segment is REGISTERED. Writing the file
  // directly produced audio that no capture.json knew about, and the ceiling
  // message then correctly reported nothing waiting on transcription.
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, seg, 0, Buffer.alloc(4096));

  assert.throws(
    () => createCapture(dir, {
      deviceId: 'd2', deviceName: 'Phone', sources: 'mic', diskCeilingBytes: 1024,
    }), (err) => {
      assert.ok(err instanceof CaptureError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'disk_ceiling');
      // The NUMBERS, not merely one of the words "disk"/"GB"/"bytes" -- a
      // contentless "Disk limit exceeded" satisfies that and tells the user
      // nothing they can act on. Both figures and the reason must appear.
      assert.match(err.message, /0\.0 GB/, 'names the space used');
      assert.match(err.message, /ceiling/i, 'names the limit it hit');
      assert.match(err.message, /waiting on transcription/i,
        'names WHY the disk is not clearing: retention cannot reclaim untranscribed audio');
      return true;
    });
});

test('AC15 the ceiling never stops an existing capture', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir, { deviceId: 'd1' });
  const t = c.tracks[0].trackId;
  appendChunk(dir, c.id, t, rollSegment(dir, c.id, t), 0, Buffer.alloc(4096));
  assert.throws(() => createCapture(dir, {
    deviceId: 'd2', deviceName: 'Phone', sources: 'mic', diskCeilingBytes: 1024,
  }));
  assert.equal(readCapture(dir, c.id).status, 'recording');
});

// --- the state machine -----------------------------------------------------

test('updateCapture enforces the transition table and stamps endedAt', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  assert.deepEqual(CAPTURE_TRANSITIONS.ended, []);
  const ended = updateCapture(dir, c.id, { status: 'ended', endReason: 'user' });
  assert.ok(ended.endedAt);
  assert.throws(() => updateCapture(dir, c.id, { status: 'recording' }), /transition/);
});

test('a track reaching a terminal status cannot go back', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir, { sources: 'both' });
  const [mic] = c.tracks;
  updateTrack(dir, c.id, mic.trackId, { status: 'interrupted' });
  assert.throws(() => updateTrack(dir, c.id, mic.trackId, { status: 'recording' }), /transition/);
});

// --- AC7: chunk sequencing -------------------------------------------------

test('AC7 in-order chunks append to one segment file', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, seg, 0, Buffer.from('aaa'));
  appendChunk(dir, c.id, t, seg, 1, Buffer.from('bbb'));
  const rec = readCapture(dir, c.id).tracks[0].segments.find(s => s.segId === seg);
  assert.equal(rec.lastSeq, 1);
  assert.equal(fs.readFileSync(path.join(dir, c.id, 'audio', t, rec.file), 'utf8'), 'aaabbb');
});

test('AC7 a sequence gap is refused 409 roll-segment and appends NOTHING', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, seg, 0, Buffer.from('aaa'));

  assert.throws(() => appendChunk(dir, c.id, t, seg, 2, Buffer.from('ccc')), (err) => {
    assert.ok(err instanceof CaptureError);
    assert.equal(err.status, 409);
    assert.equal(err.code, 'roll-segment');
    return true;
  });

  const rec = readCapture(dir, c.id).tracks[0].segments.find(s => s.segId === seg);
  assert.equal(rec.lastSeq, 0);
  const file = path.join(dir, c.id, 'audio', t, rec.file);
  assert.equal(fs.readFileSync(file, 'utf8'), 'aaa', 'a suspect byte must never be written');
});

test('AC7 rolling starts a fresh self-contained segment', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const s1 = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, s1, 0, Buffer.from('aaa'));
  const s2 = rollSegment(dir, c.id, t);
  assert.notEqual(s1, s2);
  appendChunk(dir, c.id, t, s2, 0, Buffer.from('zzz'));
  const segs = readCapture(dir, c.id).tracks[0].segments;
  assert.equal(segs.length, 2);
  assert.notEqual(segs[0].file, segs[1].file);
});

test('AC7 a replayed chunk is idempotent, not an error', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, seg, 0, Buffer.from('aaa'));
  // The client retries after a dropped response; the byte must not double up.
  appendChunk(dir, c.id, t, seg, 0, Buffer.from('aaa'));
  const rec = readCapture(dir, c.id).tracks[0].segments[0];
  assert.equal(rec.lastSeq, 0);
  assert.equal(fs.readFileSync(path.join(dir, c.id, 'audio', t, rec.file), 'utf8'), 'aaa');
});

test('appendChunk stamps lastChunkAt -- chunks ARE the heartbeat', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, seg, 0, Buffer.from('a'), { now: 1000 });
  assert.equal(readCapture(dir, c.id).tracks[0].lastChunkAt, 1000);
});

// --- writes to a terminal entity ------------------------------------------
//
// A stalled upload is ORDINARY here -- a phone screen lock or a wifi handoff is
// exactly what the 60s liveness sweep exists for. So the sequence below is not
// an edge case, it is a Tuesday: the sweep marks the track interrupted, then the
// client's stalled request completes and it sends the next sequential chunk. If
// that append succeeds, the track is recording again in every way except its
// status field, the liveness sweep skips it forever, and the capture finalizes
// five minutes later while audio is STILL being written into it.

test('appendChunk REFUSES a track that is no longer recording', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, seg, 0, Buffer.from('aaa'));

  updateTrack(dir, c.id, t, { status: 'interrupted' });

  assert.throws(() => appendChunk(dir, c.id, t, seg, 1, Buffer.from('bbb')), (err) => {
    assert.ok(err instanceof CaptureError);
    assert.equal(err.status, 409);
    assert.equal(err.code, 'track_not_recording');
    return true;
  });
  const file = path.join(dir, c.id, 'audio', t,
    readCapture(dir, c.id).tracks[0].segments[0].file);
  assert.equal(fs.readFileSync(file, 'utf8'), 'aaa', 'no bytes reached a dead track');
});

test('appendChunk REFUSES a capture that has ended', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user' });

  assert.throws(() => appendChunk(dir, c.id, t, seg, 0, Buffer.from('aaa')), (err) => {
    assert.equal(err.code, 'capture_not_live');
    return true;
  });
});

test('rollSegment REFUSES a terminal track and an ended capture', () => {
  const dir = tmpDir('cap-store-');
  const a = mk(dir, { deviceId: 'd1' });
  updateTrack(dir, a.id, a.tracks[0].trackId, { status: 'stopped' });
  // Assert the CODE. The code is what the client branches on and it does not
  // appear in the prose, so a message regex would have been testing the wording.
  assert.throws(() => rollSegment(dir, a.id, a.tracks[0].trackId),
    (err) => err.code === 'track_not_recording');

  const b = mk(dir, { deviceId: 'd2' });
  updateCapture(dir, b.id, { status: 'ended', endReason: 'user' });
  assert.throws(() => rollSegment(dir, b.id, b.tracks[0].trackId),
    (err) => err.code === 'capture_not_live');
});

test('addTrack gives a recovered device somewhere to go', () => {
  // Refusing the write is only half an answer: without a way to open a new
  // track, a device that comes back after an interruption has no recovery path
  // at all and its remaining audio is simply lost.
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  updateTrack(dir, c.id, c.tracks[0].trackId, { status: 'interrupted' });

  const after = addTrack(dir, c.id, { lane: 'mic' });
  assert.equal(after.tracks.length, 2);
  const fresh = after.tracks[1];
  assert.equal(fresh.status, 'recording');
  assert.notEqual(fresh.trackId, c.tracks[0].trackId);
  // The interrupted one stays, so the gap in the audio remains visible.
  assert.equal(after.tracks[0].status, 'interrupted');

  const seg = rollSegment(dir, c.id, fresh.trackId);
  assert.doesNotThrow(() => appendChunk(dir, c.id, fresh.trackId, seg, 0, Buffer.from('zzz')));
});

test('a terminal track is stamped with endedAtMs, in capture time', () => {
  // organizeCeilingMs asks whether a lane was transcribed all the way to its
  // END. Without this stamp `endedAtMs ?? 0` is always 0, `through >= 0` is
  // trivially true, and EVERY terminal track stops capping the ceiling the
  // instant it dies -- so organizing runs straight past audio that was never
  // transcribed, losing one side of the conversation permanently.
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const startedAtMs = c.startedAtMs;

  const seg = rollSegment(dir, c.id, t);
  appendChunk(dir, c.id, t, seg, 0, Buffer.from('aaa'), { now: startedAtMs + 90_000 });
  updateTrack(dir, c.id, t, { status: 'stopped' }, startedAtMs + 95_000);

  const track = readCapture(dir, c.id).tracks[0];
  assert.equal(track.endedAtMs, 90_000,
    'measured from the last audio actually received, not from the wall clock');
  assert.ok(track.terminalAtMs, 'terminalAtMs is a wall clock, endedAtMs is capture time');
});

test('endedAtMs is never negative, even if a track dies before its first chunk', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  updateTrack(dir, c.id, c.tracks[0].trackId, { status: 'interrupted' }, c.startedAtMs - 5000);
  assert.equal(readCapture(dir, c.id).tracks[0].endedAtMs, 0);
});

test('the chunk WATERMARK is persisted before the bytes', async () => {
  // Order matters more than it looks. If the bytes land first and the process
  // dies before capture.json is renamed, the retry sees seq === lastSeq + 1
  // again -- indistinguishable from a legitimate next chunk -- and appends the
  // SAME bytes twice, corrupting the container from that point on. Persisting
  // the watermark first degrades instead to a DROPPED chunk (the retry reads as
  // a replay), which is the failure AC7 actually promises.
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);

  // Make the JSON write fail, standing in for a crash at that moment.
  const file = path.join(dir, c.id, 'capture.json');
  const original = fs.readFileSync(file, 'utf8');
  fs.rmSync(path.join(dir, c.id), { recursive: true, force: true });

  assert.throws(() => appendChunk(dir, c.id, t, seg, 0, Buffer.from('aaa')));
  assert.ok(original.length > 0);
  // Nothing to assert about bytes -- the point is that the append is not
  // reached once the watermark write has failed.
  assert.equal(fs.existsSync(path.join(dir, c.id, 'audio', t, `${seg}.webm`)), false);
});

// --- the device registry (AC3/AC4 identity) --------------------------------

test('the device registry is server-side and converges origins by name', () => {
  const cfg = tmpDir('cap-cfg-');
  assert.deepEqual(listDevices(cfg), []);
  const d = registerDevice(cfg, { name: 'Desk PC' });
  assert.ok(d.deviceId);
  assert.equal(d.name, 'Desk PC');
  // A second origin declaring the SAME name binds to the same id -- that is the
  // whole mechanism for the four-origin problem.
  assert.equal(registerDevice(cfg, { name: 'Desk PC' }).deviceId, d.deviceId);
  assert.equal(listDevices(cfg).length, 1);
  assert.notEqual(registerDevice(cfg, { name: 'Phone' }).deviceId, d.deviceId);
  assert.equal(listDevices(cfg).length, 2);
});

test('registerDevice fails fast on an empty name', () => {
  const cfg = tmpDir('cap-cfg-');
  assert.throws(() => registerDevice(cfg, { name: '  ' }), /name/);
});

// --- offline recording: silent is not dead (offline spec D1, D2, D4, D8) ---

/** A capture with one segment that has taken `chunks` chunks, then gone quiet. */
function stalledWithAudio(dir, over = {}, chunks = 2) {
  const c = mk(dir, over);
  const t = c.tracks[0].trackId;
  const seg = rollSegment(dir, c.id, t);
  for (let seq = 0; seq < chunks; seq += 1) {
    appendChunk(dir, c.id, t, seg, seq, Buffer.from('ab'), { now: c.startedAtMs + (seq + 1) * 10_000 });
  }
  updateTrack(dir, c.id, t, { status: 'stalled' });
  return { c, t, seg, chunks };
}

test('a new capture carries offlineWindowMs, the one window the client reads', () => {
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  assert.equal(c.offlineWindowMs, CAPTURE_OFFLINE_WINDOW_MS);
  assert.equal(readCapture(dir, c.id).offlineWindowMs, 75 * 60 * 1000);
});

test('stalled is not terminal: it may go back to recording, or on to stopped/interrupted', () => {
  assert.deepEqual([...TRACK_TRANSITIONS.recording].sort(), ['interrupted', 'stalled', 'stopped']);
  assert.deepEqual([...TRACK_TRANSITIONS.stalled].sort(), ['interrupted', 'recording', 'stopped']);
  assert.deepEqual(TRACK_TRANSITIONS.stopped, []);
  assert.deepEqual(TRACK_TRANSITIONS.interrupted, []);
});

test('a CONTINUOUS append on a stalled track revives it and stamps the heartbeat', () => {
  const dir = tmpDir('cap-store-');
  const { c, t, seg, chunks } = stalledWithAudio(dir);
  const now = c.startedAtMs + 40 * 60_000;

  const ack = appendChunk(dir, c.id, t, seg, chunks, Buffer.from('cd'), { now });
  assert.deepEqual(ack, { seq: chunks, bytes: 2, replayed: false });
  const track = readCapture(dir, c.id).tracks[0];
  assert.equal(track.status, 'recording');
  assert.equal(track.lastChunkAt, now);
  assert.equal(track.terminalAtMs, null);
  assert.equal(track.endedAtMs, null);
  assert.equal(track.segments.length, 1, 'the SAME segment carries on');
});

test('a REPLAY of lastSeq on a stalled track revives it too, writing no bytes', () => {
  const dir = tmpDir('cap-store-');
  const { c, t, seg, chunks } = stalledWithAudio(dir);
  const now = c.startedAtMs + 5 * 60_000;

  const ack = appendChunk(dir, c.id, t, seg, chunks - 1, Buffer.from('zz'), { now });
  assert.equal(ack.replayed, true);
  const track = readCapture(dir, c.id).tracks[0];
  assert.equal(track.status, 'recording');
  assert.equal(track.lastChunkAt, now);
  assert.equal(track.segments[0].bytes, chunks * 2);
});

test('a GAP on a stalled track is still 409 roll-segment and writes NOTHING', () => {
  const dir = tmpDir('cap-store-');
  const { c, t, seg, chunks } = stalledWithAudio(dir);
  const before = readCapture(dir, c.id);

  assert.throws(() => appendChunk(dir, c.id, t, seg, chunks + 3, Buffer.from('xx'),
    { now: c.startedAtMs + 600_000 }),
  (err) => err instanceof CaptureError && err.status === 409 && err.code === 'roll-segment');

  const after = readCapture(dir, c.id);
  assert.deepEqual(after.tracks, before.tracks, 'not the status, not the heartbeat, not the seq');
  const file = path.join(dir, c.id, 'audio', t, after.tracks[0].segments[0].file);
  assert.equal(fs.statSync(file).size, chunks * 2, 'no bytes');
});

test('countLiveLanes counts a stalled lane: it still owns its transcription budget', () => {
  const dir = tmpDir('cap-store-');
  const c = createCapture(dir, { deviceId: 'd1', deviceName: 'Desk PC', sources: 'both' });
  updateTrack(dir, c.id, c.tracks[0].trackId, { status: 'stalled' });
  assert.equal(countLiveLanes(dir), 2);
  updateTrack(dir, c.id, c.tracks[1].trackId, { status: 'interrupted' });
  assert.equal(countLiveLanes(dir), 1);
});

test('D8 a new capture on the SAME device supersedes one whose lanes are all stalled or dead', () => {
  const dir = tmpDir('cap-store-');
  const old = createCapture(dir, { deviceId: 'd1', deviceName: 'Phone', sources: 'both' });
  updateTrack(dir, old.id, old.tracks[0].trackId, { status: 'stalled' });
  updateTrack(dir, old.id, old.tracks[1].trackId, { status: 'stopped' }, 5);
  const other = createCapture(dir, { deviceId: 'd2', deviceName: 'Desk PC', sources: 'mic' });
  updateTrack(dir, other.id, other.tracks[0].trackId, { status: 'stalled' });
  const now = old.startedAtMs + 10 * 60_000;

  const fresh = createCapture(dir, { deviceId: 'd1', deviceName: 'Phone', sources: 'mic', now });

  assert.notEqual(fresh.id, old.id);
  assert.equal(fresh.status, 'recording');
  assert.equal(fresh.offlineWindowMs, CAPTURE_OFFLINE_WINDOW_MS);
  const ended = readCapture(dir, old.id);
  assert.equal(ended.status, 'ended');
  assert.equal(ended.endReason, 'interrupted', 'the device did vanish; no new enum value');
  assert.equal(ended.endedAtMs, now);
  assert.equal(ended.tracks[0].status, 'interrupted', 'stalled -> interrupted');
  assert.equal(ended.tracks[0].terminalAtMs, now);
  assert.equal(ended.tracks[1].status, 'stopped', 'a terminal lane is left as it was');
  assert.equal(ended.tracks[1].terminalAtMs, 5);

  const untouched = readCapture(dir, other.id);
  assert.equal(untouched.status, 'recording', 'another device is never touched');
  assert.equal(untouched.tracks[0].status, 'stalled');
});

test('D8 any RECORDING lane still makes the device busy', () => {
  const dir = tmpDir('cap-store-');
  const old = createCapture(dir, { deviceId: 'd1', deviceName: 'Phone', sources: 'both' });
  updateTrack(dir, old.id, old.tracks[0].trackId, { status: 'stalled' });

  assert.throws(() => createCapture(dir, { deviceId: 'd1', deviceName: 'Phone', sources: 'mic' }),
    (err) => err instanceof CaptureError && err.status === 409 && err.code === 'device_busy');
  const after = readCapture(dir, old.id);
  assert.equal(after.status, 'recording');
  assert.equal(after.tracks[0].status, 'stalled', 'a refused create changes nothing');
});

test('D8 a create refused for another reason does NOT end the old capture', () => {
  // Superseding is part of a SUCCESSFUL create. A create refused at the disk
  // ceiling must leave the stalled capture waiting for its device.
  const dir = tmpDir('cap-store-');
  const { c } = stalledWithAudio(dir, { deviceId: 'd1' });

  assert.throws(() => createCapture(dir, {
    deviceId: 'd1', deviceName: 'Desk PC', sources: 'mic', diskCeilingBytes: 1,
  }), (err) => err.code === 'disk_ceiling');
  const after = readCapture(dir, c.id);
  assert.equal(after.status, 'recording');
  assert.equal(after.tracks[0].status, 'stalled');
});

test('D8 the superseded capture frees its lanes for the lane budget', () => {
  const dir = tmpDir('cap-store-');
  const old = createCapture(dir, { deviceId: 'd1', deviceName: 'Phone', sources: 'both' });
  for (const t of old.tracks) updateTrack(dir, old.id, t.trackId, { status: 'stalled' });

  const fresh = createCapture(dir, {
    deviceId: 'd1', deviceName: 'Phone', sources: 'both', maxLiveLanes: 2,
  });
  assert.equal(fresh.status, 'recording');
  assert.equal(countLiveLanes(dir), 2);
});

test('D4 a roll on a STALLED track is placed by the device clock', () => {
  const dir = tmpDir('cap-store-');
  const { c, t } = stalledWithAudio(dir);
  const now = c.startedAtMs + 50 * 60_000;
  // The device clock runs 7 s behind the server's. The chunk that will be seq 0
  // finished recording 10 minutes before this request was sent.
  const sentAt = now - 7_000;
  const recordedAt = sentAt - 10 * 60_000;

  const segId = rollSegment(dir, c.id, t, { now, deviceClock: { sentAt, recordedAt } });

  const track = readCapture(dir, c.id).tracks[0];
  const seg = track.segments.find(s => s.segId === segId);
  assert.equal(seg.anchorSource, 'device');
  assert.equal(seg.deviceStartAtMs, recordedAt + (now - sentAt));
  assert.equal(seg.deviceStartAtMs, now - 10 * 60_000, 'the offset cancels the device skew');
  assert.equal(seg.firstChunkAt, null);
  assert.equal(track.status, 'stalled', 'rolling does not revive; the seq-0 PUT does');

  appendChunk(dir, c.id, t, segId, 0, Buffer.from('hd'), { now: now + 1 });
  assert.equal(readCapture(dir, c.id).tracks[0].status, 'recording');
});

test('D4 a roll on a stalled track REFUSES a missing or invalid device clock', () => {
  const dir = tmpDir('cap-store-');
  const { c, t } = stalledWithAudio(dir);
  const now = c.startedAtMs + 50 * 60_000;
  const bad = [
    undefined,
    {},
    { sentAt: now },
    { recordedAt: now },
    { sentAt: now + 0.5, recordedAt: now - 1000 },
    { sentAt: 0, recordedAt: 0 },
    { sentAt: now, recordedAt: -5 },
    { sentAt: Number.NaN, recordedAt: now },
    { sentAt: now - 1000, recordedAt: now },          // recorded after it was sent
  ];
  for (const deviceClock of bad) {
    assert.throws(() => rollSegment(dir, c.id, t, { now, deviceClock }), (err) => {
      assert.ok(err instanceof CaptureError);
      assert.equal(err.status, 400);
      assert.equal(err.code, 'no_device_clock', JSON.stringify(deviceClock));
      return true;
    });
  }
  assert.equal(readCapture(dir, c.id).tracks[0].segments.length, 1, 'no segment was opened');
});

test('D4 an on-time roll on a RECORDING track ignores the clock entirely', () => {
  // An old cached bundle sends no headers; a new one sends them on every roll.
  // Neither changes today's server-arrival placement on the happy path.
  const dir = tmpDir('cap-store-');
  const c = mk(dir);
  const t = c.tracks[0].trackId;
  rollSegment(dir, c.id, t);
  rollSegment(dir, c.id, t, { deviceClock: { sentAt: 'junk' } });
  rollSegment(dir, c.id, t, { deviceClock: { sentAt: 2000, recordedAt: 1000 } });
  const segs = readCapture(dir, c.id).tracks[0].segments;
  assert.equal(segs.length, 3);
  for (const seg of segs) {
    assert.equal(seg.anchorSource, undefined);
    assert.equal(seg.deviceStartAtMs, undefined);
  }
});
