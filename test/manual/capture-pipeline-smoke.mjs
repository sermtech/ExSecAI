/**
 * END-TO-END smoke for the capture transcription pipeline, with NOTHING stubbed.
 *
 * The unit suites inject ffprobe, ffmpeg and the worker, which is right for the
 * bookkeeping but proves nothing about whether the injected CONTRACT matches the
 * real tools. This runs the whole path on real bytes:
 *
 *   real speech -> real opus/webm written through the real chunk API (10s
 *   MediaRecorder-shaped pieces) -> real ffprobe measurement -> real ffmpeg
 *   window decode -> the REAL capture-stt-worker.py with the REAL model ->
 *   overlap dedup -> transcript rows and watermarks on disk.
 *
 * Writes only to a throwaway directory under the OS temp dir. It never touches
 * D:\ExSecAI-Data, whose retention sweep is live at all times.
 *
 * Run:  node test/manual/capture-pipeline-smoke.mjs
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

import {
  createCapture, readCapture, rollSegment, appendChunk, updateCapture, readTranscriptRows,
} from '../../scripts/dashboard/server/lib/capture-store.js';
import { transcribeCapture } from '../../scripts/dashboard/server/lib/capture-transcriber.js';
import { probeDurationMs, decodeWindow } from '../../scripts/dashboard/server/lib/capture-media.js';
import { sweepRetention } from '../../scripts/dashboard/server/lib/capture-sweeper.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const FIXTURE = path.join(REPO, 'spikes', 'capture-stt', 'speech10min.wav');
const WORKER = path.join(REPO, 'scripts', 'dashboard', 'server', 'lib', 'capture-stt-worker.py');

const CHUNK_MS = 10_000;
const SPEECH_SECONDS = 120;

let failures = 0;
function check(cond, msg) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures += 1;
}

function sh(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true, ...opts });
    const out = []; const err = [];
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.on('close', (c) => (c === 0 ? resolve(Buffer.concat(out))
      : reject(new Error(`${bin} exited ${c}: ${Buffer.concat(err).toString().slice(-300)}`))));
    p.on('error', reject);
  });
}

/** A long-lived worker process speaking the real JSONL protocol. */
function startWorker(model, backend) {
  const proc = spawn('python', ['-X', 'utf8', WORKER], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  let buf = '';
  const waiters = [];
  proc.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const w = waiters.shift();
      if (w) w(msg);
    }
  });
  const send = (obj) => new Promise((resolve) => {
    waiters.push(resolve);
    proc.stdin.write(JSON.stringify(obj) + '\n');
  });
  // The worker announces {"status":"started"} before it is asked anything, so
  // that line must be consumed or every reply is off by one.
  const started = new Promise((resolve) => waiters.push(resolve));

  return {
    proc,
    ready: started.then(() => send({ cmd: 'init', model, backend, language: 'en' })),
    transcribe: (pcm, id) => send({
      cmd: 'transcribe_window', id, audio: pcm.toString('base64'), language: 'en',
    }),
    stop: () => { try { proc.stdin.write('{"cmd":"shutdown"}\n'); } catch { /* gone */ } },
  };
}

async function main() {
  if (!fs.existsSync(FIXTURE)) {
    console.error(`fixture missing: ${FIXTURE}\nRegenerate it with the ffmpeg line in ` +
      'spikes/capture-stt/.gitignore');
    process.exit(1);
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-e2e-'));
  const capturesDir = path.join(root, 'CAPTURES');
  fs.mkdirSync(capturesDir, { recursive: true });
  console.log(`workspace: ${root}\n`);

  // --- 1. real opus, cut into MediaRecorder-shaped pieces -------------------
  console.log('encoding real speech to opus and uploading as 10s chunks:');
  const opus = path.join(root, 'source.webm');
  await sh('ffmpeg', ['-v', 'error', '-y', '-t', String(SPEECH_SECONDS), '-i', FIXTURE,
    '-c:a', 'libopus', '-b:a', '24k', '-ac', '1', opus]);
  const bytes = fs.readFileSync(opus);
  check(bytes.length > 0, `encoded ${(bytes.length / 1024).toFixed(0)} KB of opus`);

  const startedAtMs = Date.now() - SPEECH_SECONDS * 1000;
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-e2e', deviceName: 'Smoke Rig', sources: 'mic', now: startedAtMs,
  });
  const trackId = capture.tracks[0].trackId;
  const segId = rollSegment(capturesDir, capture.id, trackId);

  // One real file split into sequential pieces: this is exactly what a
  // MediaRecorder timeslice produces, and only the first carries the header.
  const pieces = 12;
  const size = Math.ceil(bytes.length / pieces);
  for (let i = 0; i < pieces; i++) {
    const slice = bytes.subarray(i * size, Math.min((i + 1) * size, bytes.length));
    if (!slice.length) break;
    appendChunk(capturesDir, capture.id, trackId, segId, i, slice,
      { now: startedAtMs + (i + 1) * CHUNK_MS });
  }
  const onDisk = path.join(capturesDir, capture.id, 'audio', trackId, `${segId}.webm`);
  check(fs.statSync(onDisk).size === bytes.length,
    'every byte arrived through the real chunk API, in order');
  check(readCapture(capturesDir, capture.id).tracks[0].segments[0].firstChunkAt != null,
    'the first chunk stamped its server arrival time');

  // --- 2. real ffprobe ------------------------------------------------------
  console.log('\nmeasuring with real ffprobe:');
  const measured = await probeDurationMs(onDisk);
  check(Math.abs(measured - SPEECH_SECONDS * 1000) < 2000,
    `duration ${measured}ms is within 2s of the ${SPEECH_SECONDS}s source`);

  // --- 3. the whole pipeline, real worker ----------------------------------
  console.log('\nloading the real model (this is the slow part):');
  const worker = startWorker('whisper-large-v3-turbo-q8', 'cpu');
  const ready = await worker.ready;
  check(ready.status === 'ready', `worker ready on ${ready.device}`);

  let n = 0;
  const t0 = Date.now();
  const result = await transcribeCapture(capturesDir, capture.id, {
    probeDurationMs,
    decodeWindow,
    transcribeWindow: async (pcm) => {
      const msg = await worker.transcribe(pcm, `w-${++n}`);
      if (msg.error) throw new Error(msg.error);
      return msg.segments;
    },
    windowSec: 60, overlapSec: 5, maxWindows: 10, chunkMs: CHUNK_MS,
  });
  worker.stop();
  const wall = ((Date.now() - t0) / 1000).toFixed(1);

  console.log(`\npipeline: ${result.windows} windows, ${result.failed} failed, ` +
    `${result.measured} measured, ${wall}s wall`);
  check(result.failed === 0, 'no window failed');
  check(result.windows >= 2, 'more than one window was decoded');

  // --- 4. what landed on disk ----------------------------------------------
  console.log('\ntranscript and watermarks:');
  const rows = fs.readFileSync(
    path.join(capturesDir, capture.id, 'transcript', `${trackId}.jsonl`), 'utf8')
    .trim().split('\n').map((l) => JSON.parse(l));
  check(rows.length > 10, `${rows.length} transcript rows`);
  check(rows.every((r) => r.t0 >= 0 && r.t1 >= r.t0), 'every row has a sane span');

  // The FILE is append-ordered, not time-ordered -- midpoint ownership does not
  // make t0 monotonic across a window boundary, and append-only is what stops a
  // committed row ever being rewritten. Sorting is the READ path's job, so that
  // is what gets asserted. (The first version of this check read the raw file
  // and failed, which is how the contract came to be written down.)
  const readRows = readTranscriptRows(capturesDir, readCapture(capturesDir, capture.id));
  check(readRows.every((r, i) => i === 0 || readRows[i - 1].t0 <= r.t0),
    'the READ path returns rows in time order');
  check(readRows.length === rows.length, 'and loses none of them');

  const texts = rows.map((r) => r.text.trim()).filter(Boolean);
  const dupes = texts.filter((t, i) => t.length > 25 && texts.indexOf(t) !== i);
  check(dupes.length === 0,
    `no long phrase repeats across the overlap${dupes.length ? ` (saw ${JSON.stringify(dupes[0])})` : ''}`);
  console.log(`  sample: ${JSON.stringify(texts.slice(0, 2).join(' | ').slice(0, 110))}`);

  const after = readCapture(capturesDir, capture.id);
  check(after.tracks[0].transcribedThroughMs > 0, 'the track watermark advanced');
  check(after.transcribedThroughMs === after.tracks[0].transcribedThroughMs,
    'the capture watermark tracks the one lane');
  check(after.tracks[0].segments[0].durMs === measured, 'the measurement was persisted');

  // --- 5. retention now agrees the audio is expendable ---------------------
  console.log('\nretention, once transcription has caught up:');
  updateCapture(capturesDir, capture.id, { status: 'ended', endReason: 'user' });
  const old = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  fs.utimesSync(onDisk, old, old);

  const before = sweepRetention(capturesDir, { retentionDays: 7 });
  check(before.deleted === 1, 'transcribed audio past the window IS reclaimed');
  check(fs.existsSync(path.join(capturesDir, capture.id, 'transcript', `${trackId}.jsonl`)),
    'and the transcript survives it');

  console.log(`\nworkspace left at ${root} for inspection`);
  if (failures) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

main().catch((err) => {
  console.error('\nsmoke failed:', err);
  process.exit(1);
});
