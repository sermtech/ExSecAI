/**
 * capture-media.js against REAL ffmpeg and ffprobe, on the two file shapes that
 * actually occur.
 *
 * This suite exists because of a bug the unit tests could not have caught and the
 * end-to-end smoke did not either. `probeDurationMs` promised a full decode and
 * instead read the container header, which works on a SEEKABLE webm and fails on
 * a LIVE one -- and a live one is precisely what MediaRecorder produces. The
 * smoke fixture encoded to a file path, so ffmpeg could seek back and write a
 * Duration element, and the one property the probe depends on was the one the
 * fixture did not reproduce.
 *
 * So both shapes are built here, every time.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { probeDurationMs, decodeWindow } from '../scripts/dashboard/server/lib/capture-media.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-media-'));

/** A normal file-output webm: ffmpeg seeks back and writes a duration. */
function seekableWebm(seconds) {
  const file = path.join(dir, `seekable-${seconds}.webm`);
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi',
    '-i', `sine=frequency=440:duration=${seconds}`, '-c:a', 'libopus', file]);
  return file;
}

/**
 * A webm written to a PIPE, so ffmpeg cannot seek back to patch the header.
 * This is the shape MediaRecorder produces and the shape that broke the probe.
 */
function liveWebm(seconds) {
  const file = path.join(dir, `live-${seconds}.webm`);
  const out = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi',
    '-i', `sine=frequency=440:duration=${seconds}`, '-c:a', 'libopus', '-f', 'webm', 'pipe:1'],
  { maxBuffer: 64 * 1024 * 1024 });
  fs.writeFileSync(file, out.stdout);
  return file;
}

test('probeDurationMs measures a SEEKABLE webm', async () => {
  const ms = await probeDurationMs(seekableWebm(3));
  assert.ok(Math.abs(ms - 3000) < 250, `expected about 3000ms, got ${ms}`);
});

test('probeDurationMs measures a LIVE webm -- the MediaRecorder shape', async () => {
  // The regression. A header read returns N/A here, and the segment would then
  // never be measured, never be planned, never advance its watermark -- so
  // retention would hold its audio forever and organizing would never start,
  // with nothing but a repeating warn to show for it.
  const file = liveWebm(3);
  assert.ok(fs.statSync(file).size > 0);
  const ms = await probeDurationMs(file);
  assert.ok(Math.abs(ms - 3000) < 250, `expected about 3000ms, got ${ms}`);
});

test('probeDurationMs measures only what is NEW, and agrees with a full decode', async () => {
  // THE GATE for incremental measurement. A growing segment is re-probed on
  // every tick, and a full decode of real speech runs at about 300x realtime --
  // 17 seconds for an 84-minute recording, and PROBE_TIMEOUT_MS (30s) becomes a
  // wall at roughly two and a half hours, past which a long recording could
  // never be measured again. Seeking to the last known duration and adding the
  // remainder makes that cost flat.
  //
  // It is only safe if it is EXACT. On the owner's real 84-minute recording a
  // full decode and seeks to 4,000s and 5,000s all reported 5,058,490 ms; this
  // pins the same agreement on a fixture, at several offsets, on every run.
  // `-ss` seeks by cluster, so a landing point slightly early would OVER-count
  // -- which is why the transcriber refuses any result that would shorten a
  // segment, rather than trusting this to be perfect forever.
  const file = liveWebm(12);
  const whole = await probeDurationMs(file);
  assert.ok(Math.abs(whole - 12_000) < 250, `expected about 12000ms, got ${whole}`);

  for (const fromMs of [1_000, 5_000, 9_000, 11_500]) {
    const incremental = await probeDurationMs(file, { fromMs });
    assert.ok(Math.abs(incremental - whole) < 150,
      `from ${fromMs}ms gave ${incremental}ms, full decode gave ${whole}ms`);
  }
});

test('probeDurationMs seeking at or past the end reports the length already known', async () => {
  // A segment that has not grown decodes nothing from its own end, and ffmpeg
  // reports no time at all. That is not a failure when we asked to start there
  // -- it means there is nothing new -- and throwing would pause the whole
  // track on a segment that is simply finished.
  const file = liveWebm(4);
  const whole = await probeDurationMs(file);
  assert.equal(await probeDurationMs(file, { fromMs: whole }), whole);
  assert.equal(await probeDurationMs(file, { fromMs: whole + 60_000 }), whole + 60_000);
});

test('probeDurationMs FAILS LOUD on something that is not media', async () => {
  const junk = path.join(dir, 'junk.webm');
  fs.writeFileSync(junk, Buffer.from('this is not a container'));
  await assert.rejects(() => probeDurationMs(junk));
});

test('probeDurationMs fails loud on a missing file rather than returning 0', async () => {
  await assert.rejects(() => probeDurationMs(path.join(dir, 'nope.webm')));
});

test('decodeWindow returns raw 16k mono PCM for the requested span', async () => {
  const pcm = await decodeWindow(seekableWebm(6), 1000, 3000);
  // 2 seconds at 16 kHz, 2 bytes per sample. Codec priming makes this
  // approximate, so the assertion is a band rather than an equality.
  const expected = 2 * 16000 * 2;
  assert.ok(Math.abs(pcm.length - expected) < expected * 0.2,
    `expected about ${expected} bytes, got ${pcm.length}`);
  assert.equal(pcm.length % 2, 0, 'whole 16-bit samples');
});

test('decodeWindow works on a LIVE webm too', async () => {
  const pcm = await decodeWindow(liveWebm(6), 0, 2000);
  assert.ok(pcm.length > 16000, `expected real audio, got ${pcm.length} bytes`);
});

test('decodeWindow fails loud when the span contains no audio', async () => {
  // Past the end of a 3s file: ffmpeg exits 0 having written nothing, and a
  // silent empty buffer would be transcribed as an empty window and marked done.
  await assert.rejects(() => decodeWindow(seekableWebm(3), 60_000, 62_000));
});
