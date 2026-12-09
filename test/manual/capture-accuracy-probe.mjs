/**
 * ACCURACY probe for the capture transcription pipeline.
 *
 * Every capture number measured so far is THROUGHPUT (x-realtime) on clean,
 * close-miked, single-speaker narration. Throughput says nothing about whether
 * the transcript of a meeting is readable, and a readable meeting transcript is
 * what this feature lives or dies on. This probe measures the other axis.
 *
 * Method: run the SAME audio through the real pipeline twice -- once clean, once
 * through a synthetic far-field degradation -- and score the degraded transcript
 * against the clean one with word error rate. The clean run is not ground truth,
 * but it is a fixed reference, so the WER between them isolates ONE variable:
 * what the room does to the audio. A small number means the model tolerates
 * distance; a large one means the feature needs a better microphone, not better
 * code.
 *
 * The degradation is a PROXY, not a recording of a real room. It is early
 * reflections (aecho), the band a laptop microphone actually passes, a level
 * drop, and a noise floor. It cannot stand in for cross-talk between two people
 * or for a real room's impulse response -- for those a human has to record a
 * real meeting and run it through `--source`.
 *
 * Writes only under the OS temp dir. It never touches D:\ExSecAI-Data, whose
 * retention sweep is live at all times.
 *
 * Run:
 *   node test/manual/capture-accuracy-probe.mjs
 *   node test/manual/capture-accuracy-probe.mjs --source "C:/path/meeting.mp4" --seconds 180
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

import {
  createCapture, readCapture, rollSegment, appendChunk, readTranscriptRows,
} from '../../scripts/dashboard/server/lib/capture-store.js';
import { transcribeCapture } from '../../scripts/dashboard/server/lib/capture-transcriber.js';
import { probeDurationMs, decodeWindow } from '../../scripts/dashboard/server/lib/capture-media.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const WORKER = path.join(REPO, 'scripts', 'dashboard', 'server', 'lib', 'capture-stt-worker.py');
const DEFAULT_SOURCE = path.join(REPO, 'spikes', 'capture-stt', 'speech10min.wav');

const CHUNK_MS = 10_000;

/**
 * A far-field proxy, in one filter chain:
 *   aecho    early reflections off walls, the dominant far-field effect
 *   highpass thin out the body a distant mic loses
 *   lowpass  the top a cheap laptop capsule does not pass
 *   volume   the inverse-square level drop, which lowers SNR against the floor
 *   amix     a brown noise floor (fans, HVAC, street)
 */
const FARFIELD_FILTER =
  '[0:a]aecho=0.8:0.88:55|95:0.4|0.25,highpass=f=150,lowpass=f=6500,volume=0.35[s];' +
  'anoisesrc=color=brown:amplitude=0.010:sample_rate=16000[n];' +
  '[s][n]amix=inputs=2:duration=first:dropout_transition=0[out]';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function sh(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    const err = [];
    p.stderr.on('data', (d) => err.push(d));
    p.on('close', (c) => (c === 0 ? resolve()
      : reject(new Error(`${bin} exited ${c}: ${Buffer.concat(err).toString().slice(-400)}`))));
    p.on('error', reject);
  });
}

/** A long-lived worker speaking the real JSONL protocol (as the pool does). */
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
      const w = waiters.shift();
      if (w) w(JSON.parse(line));
    }
  });
  const send = (obj) => new Promise((resolve) => {
    waiters.push(resolve);
    proc.stdin.write(JSON.stringify(obj) + '\n');
  });
  // The worker announces {"status":"started"} unprompted; consume it or every
  // later reply is off by one.
  const started = new Promise((resolve) => waiters.push(resolve));
  return {
    ready: started.then(() => send({ cmd: 'init', model, backend, language: 'en' })),
    transcribe: (pcm, id) => send({
      cmd: 'transcribe_window', id, audio: pcm.toString('base64'), language: 'en',
    }),
    stop: () => { try { proc.stdin.write('{"cmd":"shutdown"}\n'); } catch { /* gone */ } },
  };
}

/** Words as a scorer sees them: lowercase, no punctuation, no empties. */
function words(text) {
  return text.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
}

/**
 * Word error rate of `hyp` against `ref`, by Levenshtein over WORDS.
 *
 * Two rolling rows rather than a full matrix: a 20-minute transcript is a few
 * thousand words each way, and the full matrix is millions of cells for a number
 * that needs none of them.
 */
function wer(refWords, hypWords) {
  if (!refWords.length) return hypWords.length ? 1 : 0;
  let prev = Array.from({ length: hypWords.length + 1 }, (_, j) => j);
  for (let i = 1; i <= refWords.length; i++) {
    const row = [i];
    for (let j = 1; j <= hypWords.length; j++) {
      row[j] = refWords[i - 1] === hypWords[j - 1]
        ? prev[j - 1]
        : 1 + Math.min(prev[j - 1], prev[j], row[j - 1]);
    }
    prev = row;
  }
  return prev[hypWords.length] / refWords.length;
}

/** One end-to-end run: real opus chunks -> real ffprobe/ffmpeg -> real model. */
async function runPipeline(label, wavPath, seconds, worker) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `cap-acc-${label}-`));
  const capturesDir = path.join(root, 'CAPTURES');
  fs.mkdirSync(capturesDir, { recursive: true });

  // The same encode the browser's MediaRecorder produces, at the same bitrate.
  const opus = path.join(root, 'source.webm');
  await sh('ffmpeg', ['-v', 'error', '-y', '-t', String(seconds), '-i', wavPath,
    '-c:a', 'libopus', '-b:a', '24k', '-ac', '1', opus]);
  const bytes = fs.readFileSync(opus);

  const startedAtMs = Date.now() - seconds * 1000;
  const capture = createCapture(capturesDir, {
    deviceId: `dev-${label}`, deviceName: `Probe ${label}`, sources: 'mic', now: startedAtMs,
  });
  const trackId = capture.tracks[0].trackId;
  const segId = rollSegment(capturesDir, capture.id, trackId);

  const pieces = Math.max(1, Math.round((seconds * 1000) / CHUNK_MS));
  const size = Math.ceil(bytes.length / pieces);
  for (let i = 0; i < pieces; i++) {
    const slice = bytes.subarray(i * size, Math.min((i + 1) * size, bytes.length));
    if (!slice.length) break;
    appendChunk(capturesDir, capture.id, trackId, segId, i, slice,
      { now: startedAtMs + (i + 1) * CHUNK_MS });
  }

  let n = 0;
  const t0 = Date.now();
  const result = await transcribeCapture(capturesDir, capture.id, {
    probeDurationMs,
    decodeWindow,
    transcribeWindow: async (pcm) => {
      const msg = await worker.transcribe(pcm, `${label}-${++n}`);
      if (msg.error) throw new Error(msg.error);
      return msg.segments;
    },
    windowSec: 60, overlapSec: 5, maxWindows: 100, chunkMs: CHUNK_MS,
  });
  const wallSec = (Date.now() - t0) / 1000;

  const rows = readTranscriptRows(capturesDir, readCapture(capturesDir, capture.id));
  return {
    label,
    root,
    windows: result.windows,
    failed: result.failed,
    wallSec,
    xRealtime: (seconds / wallSec),
    text: rows.map((r) => r.text.trim()).filter(Boolean).join(' '),
    rows,
  };
}

async function main() {
  const source = arg('source', DEFAULT_SOURCE);
  const seconds = Number(arg('seconds', '120'));
  const model = arg('model', 'whisper-large-v3-turbo-q8');
  const backend = arg('backend', 'cpu');

  if (!fs.existsSync(source)) {
    console.error(`source missing: ${source}`);
    process.exit(1);
  }

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-acc-stage-'));
  const cleanWav = path.join(stage, 'clean.wav');
  const farWav = path.join(stage, 'farfield.wav');

  console.log(`source   : ${source}`);
  console.log(`seconds  : ${seconds}`);
  console.log(`model    : ${model} on ${backend}\n`);

  console.log('preparing audio (clean, and a synthetic far-field proxy)...');
  await sh('ffmpeg', ['-v', 'error', '-y', '-t', String(seconds), '-i', source,
    '-ac', '1', '-ar', '16000', cleanWav]);
  await sh('ffmpeg', ['-v', 'error', '-y', '-i', cleanWav,
    '-filter_complex', FARFIELD_FILTER, '-map', '[out]',
    '-ac', '1', '-ar', '16000', farWav]);

  console.log('loading the real model (the slow part)...');
  const worker = startWorker(model, backend);
  const ready = await worker.ready;
  if (ready.status !== 'ready') {
    console.error('worker failed to start:', ready);
    process.exit(1);
  }
  console.log(`worker ready on ${ready.device}\n`);

  const clean = await runPipeline('clean', cleanWav, seconds, worker);
  const far = await runPipeline('farfield', farWav, seconds, worker);
  worker.stop();

  const refWords = words(clean.text);
  const hypWords = words(far.text);
  const rate = wer(refWords, hypWords);

  const pct = (n) => `${(n * 100).toFixed(1)}%`;
  console.log('--- result ---------------------------------------------------');
  for (const r of [clean, far]) {
    console.log(`${r.label.padEnd(9)} ${String(r.windows).padStart(2)} windows, ` +
      `${r.failed} failed, ${r.wallSec.toFixed(1)}s wall (${r.xRealtime.toFixed(2)}x realtime), ` +
      `${words(r.text).length} words`);
  }
  console.log(`\nword error rate of the far-field run against the clean run: ${pct(rate)}`);
  console.log('(the clean run is a fixed reference, not ground truth -- this number');
  console.log(' is what the ROOM costs, with everything else held constant)\n');

  console.log('--- clean, first 700 chars -----------------------------------');
  console.log(clean.text.slice(0, 700));
  console.log('\n--- far-field, first 700 chars -------------------------------');
  console.log(far.text.slice(0, 700));

  fs.writeFileSync(path.join(stage, 'clean.txt'), clean.text);
  fs.writeFileSync(path.join(stage, 'farfield.txt'), far.text);
  console.log(`\nfull transcripts written to ${stage}`);
}

main().catch((err) => {
  console.error('\nprobe failed:', err);
  process.exit(1);
});
