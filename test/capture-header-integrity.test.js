/**
 * EVERY SEGMENT THE UPLOADER PRODUCES MUST DECODE. Driven with real webm bytes
 * through real ffmpeg, in CI, with no browser.
 *
 * Invariant 5 is the one that costs the most when it breaks: a MediaRecorder
 * blob that is not the first of its session carries no container header, so a
 * segment begun with one is rejected outright ("EBML header parsing failed")
 * and nothing appended after a headerless start can be read either. The loss is
 * the WHOLE segment, not the chunk -- and every unit test around it passed
 * while three separate shipped paths violated it, because none of them ever put
 * bytes through a decoder.
 *
 * So this drives `createUploader` -- the real client module -- through the three
 * scripts that broke it (a backlog overflow, a device waking from sleep, and a
 * 409 mid-run), writes each accepted chunk into the segment file the uploader
 * assigned it to exactly as `appendChunk` would, and ffprobes the result. It
 * fails against the code as it shipped.
 *
 * THE FIXTURE IS REAL AUDIO, cut the way MediaRecorder delivers it. Each
 * "recorder session" is an independently encoded opus/webm stream sliced into
 * timeslice-sized pieces: the first piece carries the container header and the
 * rest do not. That is the only property of a MediaRecorder blob this rule
 * depends on, and it is reproducible without a browser.
 */
import { test, before } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawnSync } from 'child_process';
import { probeDurationMs } from '../scripts/dashboard/server/lib/capture-media.js';
import {
  createUploader, MAX_BACKLOG_CHUNKS,
} from '../scripts/dashboard/client/src/lib/captureUploader.ts';

const PARTS_PER_SESSION = 4;
const SESSION_SECONDS = 20;

let fixtureDir;
/** Independently encoded streams, each already sliced into pieces. */
let sessions;

/** Encode one opus/webm stream and slice it the way a timeslice would. */
function encodeAndSlice(dir, index) {
  const file = path.join(dir, `source-${index}.webm`);
  const res = spawnSync('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=${300 + index * 110}:duration=${SESSION_SECONDS}`,
    '-c:a', 'libopus', '-b:a', '32k', file,
  ], { windowsHide: true });
  if (res.status !== 0) {
    throw new Error(`ffmpeg fixture build failed: ${res.stderr?.toString().slice(-300)}`);
  }
  const bytes = fs.readFileSync(file);
  const size = Math.ceil(bytes.length / PARTS_PER_SESSION);
  const parts = [];
  for (let at = 0; at < bytes.length; at += size) {
    parts.push(bytes.subarray(at, Math.min(at + size, bytes.length)));
  }
  return parts;
}

before(() => {
  fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-header-'));
  sessions = [0, 1, 2].map(i => encodeAndSlice(fixtureDir, i));
});

/**
 * The server's half: the seq contract and the bytes on disk, nothing else.
 * Deliberately a re-statement of `appendChunk` rather than an import of it --
 * what is being proven here is that the CLIENT hands over a decodable sequence,
 * and routing that through the store's validation would only prove the store.
 */
function makeServer(dir) {
  const segments = [];
  let refuseNext = false;
  return {
    segments,
    refuseNextPut() { refuseNext = true; },
    roll() {
      const segId = `seg-${String(segments.length + 1).padStart(4, '0')}`;
      const file = path.join(dir, `${segId}.webm`);
      fs.writeFileSync(file, Buffer.alloc(0));
      segments.push({ segId, file, lastSeq: -1 });
      return segId;
    },
    async put(segId, seq, blob) {
      const seg = segments.find(s => s.segId === segId);
      if (!seg) throw new Error(`no such segment ${segId}`);
      if (refuseNext) {
        refuseNext = false;
        return { refused: 'roll-segment' };
      }
      if (seq === seg.lastSeq) return { replayed: true };
      if (seq !== seg.lastSeq + 1) return { refused: 'roll-segment' };
      seg.lastSeq = seq;
      fs.appendFileSync(seg.file, Buffer.from(await blob.arrayBuffer()));
      return { replayed: false };
    },
  };
}

/**
 * The device's half: a recorder that hands over one session's pieces, and the
 * pump's restart pass. Mirrors useCaptureRecorder -- a restart moves to the NEXT
 * independently encoded stream, whose first piece carries a header.
 */
function makeDevice(uploader) {
  let sessionIndex = 0;
  let partIndex = 0;
  return {
    /** The pump's restart pass, in one line, with the same backlog guard. */
    maybeRestart() {
      const stats = uploader.stats();
      if (!stats.restartOwed || stats.queued >= MAX_BACKLOG_CHUNKS) return false;
      sessionIndex += 1;
      partIndex = 0;
      if (sessionIndex >= sessions.length) throw new Error('fixture ran out of sessions');
      uploader.recorderRestarted();
      return true;
    },
    /** One timeslice from the session currently running. */
    emit() {
      const parts = sessions[sessionIndex];
      if (partIndex >= parts.length) return false;
      uploader.enqueue(new Blob([parts[partIndex]]), { sessionFirst: partIndex === 0 });
      partIndex += 1;
      return true;
    },
  };
}

/**
 * One run of the three below: a temp segment directory, a queue, and a device
 * feeding it. `label` only names the directory, so a failed run can be opened.
 */
function newRun(label, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cap-hdr-${label}-`));
  const uploader = createUploader({
    captureId: 'capture-2026-07-31_10-00-00-aaaaaa', trackId: 'mic-1', ...opts,
  });
  return { server: makeServer(dir), uploader, device: makeDevice(uploader) };
}

/** Run the queue to empty, doing whatever it asks for against the fake server. */
async function drain(uploader, server) {
  for (let guard = 0; guard < 500; guard += 1) {
    const action = uploader.next();
    if (!action) return;
    if (action.kind === 'roll-segment') {
      uploader.settle({ kind: 'segment-rolled', segId: server.roll() });
      continue;
    }
    const result = await server.put(action.segId, action.seq, action.chunk);
    if ('refused' in result) {
      uploader.settle({ kind: 'refused', status: 409, code: result.refused, message: 'gap' });
      continue;
    }
    uploader.settle({ kind: 'chunk-stored', seq: action.seq, replayed: result.replayed });
  }
  throw new Error('drain did not converge');
}

/** THE ASSERTION. Every segment holding bytes decodes to a real duration. */
async function assertEverySegmentDecodes(server, label) {
  let checked = 0;
  for (const seg of server.segments) {
    const size = fs.statSync(seg.file).size;
    if (size === 0) continue;            // rolled, never written: holds no audio
    let durMs;
    try {
      durMs = await probeDurationMs(seg.file);
    } catch (err) {
      assert.fail(
        `${label}: ${seg.segId} (${size} bytes) does not decode -- ${err.message}. ` +
        'A segment begun with a blob that is not the first of its MediaRecorder ' +
        'session has no container header, and the loss is the whole segment.');
    }
    assert.ok(durMs > 0, `${label}: ${seg.segId} decoded to ${durMs}ms`);
    checked += 1;
  }
  assert.ok(checked >= 2,
    `${label}: only ${checked} segment(s) held audio -- the boundary was not exercised`);
}

test('GROUND TRUTH: a segment begun with a continuation blob does not decode', async () => {
  // Everything else in this file exists because of this one fact, and it is
  // asserted against real ffmpeg rather than quoted from the MediaRecorder spec.
  // The cost is not the chunk: nothing appended after a headerless start can be
  // read either, so a boundary handled wrongly loses the entire segment.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-hdr-truth-'));
  const parts = sessions[0];

  const headed = path.join(dir, 'with-header.webm');
  fs.writeFileSync(headed, Buffer.concat([parts[0], parts[1]]));
  assert.ok(await probeDurationMs(headed) > 0, 'the first blob carries the header');

  const headless = path.join(dir, 'no-header.webm');
  fs.writeFileSync(headless, Buffer.concat([parts[1], parts[2]]));
  await assert.rejects(
    () => probeDurationMs(headless),
    /could not measure|reported no duration/,
    'a segment opened with a mid-stream blob is unreadable, not merely truncated');
});

test('a backlog overflow does not corrupt the segment that follows it', async () => {
  // The overflow sets a segment boundary because the queued audio and the next
  // chunk are no longer contiguous. It used to set it SILENTLY: nothing told
  // the caller, so no recorder was restarted and the next chunk -- mid-stream,
  // headerless -- became seq 0 of a new segment.
  const { server, uploader, device } = newRun('overflow', { maxBacklog: 2 });

  // Fill past the cap without draining: the tail of this session is dropped.
  while (device.emit());
  assert.ok(uploader.stats().droppedChunks > 0, 'the cap was actually reached');
  assert.equal(uploader.stats().restartOwed, true, 'and the caller was told');

  await drain(uploader, server);
  assert.ok(device.maybeRestart(), 'the pump rebuilds the recorder');
  while (device.emit());
  await drain(uploader, server);

  await assertEverySegmentDecodes(server, 'overflow');
});

test('a device waking from sleep does not corrupt the segment that follows', async () => {
  // The sleep path was the worst of the three: `rollSegment()` armed a boundary
  // and the same-recorder restart then fed its flush tail straight back in, so
  // the tail CONSUMED the boundary and was explicitly marked as starting the
  // new segment.
  const { server, uploader, device } = newRun('sleep');

  device.emit();
  device.emit();
  await drain(uploader, server);

  uploader.rollSegment();                         // the pump saw a late tick
  // The flush tail of the recorder being stopped. The real hook detaches the
  // handler so this never happens at all; offering it here proves the queue
  // refuses it even if one gets through.
  uploader.enqueue(new Blob([sessions[0][2]]));
  assert.ok(device.maybeRestart());
  while (device.emit());
  await drain(uploader, server);

  await assertEverySegmentDecodes(server, 'sleep');
});

test('a 409 mid-run does not corrupt the segment that follows', async () => {
  // The refusal drops the chunk it refused, but the rest of that session stayed
  // queued -- and `next()` made the first of them seq 0 of the new segment.
  const { server, uploader, device } = newRun('409');

  device.emit();
  await drain(uploader, server);

  // The rest of this session is queued when the server refuses.
  while (device.emit());
  server.refuseNextPut();
  await drain(uploader, server);
  assert.equal(uploader.stats().restartOwed, true);

  assert.ok(device.maybeRestart());
  while (device.emit());
  await drain(uploader, server);

  await assertEverySegmentDecodes(server, '409');
});
