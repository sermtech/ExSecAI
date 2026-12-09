/**
 * HEALING A CAPTURE THE OLD BUG FROZE, with real audio and real ffmpeg.
 *
 * Reproduces the shape of the owner's real 84-minute iPhone recording as it sat
 * on disk on 2026-07-31 (`capture-2026-01-01_00-00-00-aaaaaa`): one segment
 * holding the whole recording, `durMs` frozen at what the first tick measured,
 * the watermark exactly equal to it, and NO `bytes`/`durBytes` because the
 * record predates those fields. 80.8 of its 84.5 minutes had never been read.
 *
 * The fix shipped on 2026-07-31 did NOT reach records in that state, and this
 * smoke is what proves the follow-up does. Three questions only real bytes can
 * answer:
 *
 *   1. does a tick PICK IT UP at all? (it did not: `captureNeedsTranscription`
 *      returned false, so no tick would ever look at it again, and the
 *      Re-transcribe button only redid the frozen 3.7 minutes);
 *   2. is it re-measured to the audio actually on disk, and transcribed to
 *      there;
 *   3. is retention locked out until that has happened? (it was not: the
 *      segment computed as fully transcribed and became eligible for the hourly
 *      sweep 7 days after its last chunk -- 127 MB with 80 unread minutes in it).
 *
 * Only the model is faked. NEVER writes into D:\ExSecAI-Data.
 *
 *   node --import tsx/esm test/manual/capture-heal-smoke.mjs
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import { spawnSync } from 'child_process';
import capturesRouter from '../../scripts/dashboard/server/routes/content/captures.js';
import {
  readCapture, segmentAwaitsTranscription,
} from '../../scripts/dashboard/server/lib/capture-store.js';
import {
  transcribeCapture, captureNeedsTranscription, nextCaptureForTranscription,
} from '../../scripts/dashboard/server/lib/capture-transcriber.js';
import { sweepRetention } from '../../scripts/dashboard/server/lib/capture-sweeper.js';
import { probeDurationMs, decodeWindow } from '../../scripts/dashboard/server/lib/capture-media.js';

const SECONDS = 300;
const CHUNKS = 30;
/** What the first tick had measured before the recording ran on. */
const FROZEN_AT_MS = 60_000;
const DAY = 24 * 60 * 60 * 1000;

const checks = [];
function check(ok, what, detail = '') {
  checks.push({ ok, what, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? ` -- ${detail}` : ''}`);
}

function encodeSource(dir) {
  const file = path.join(dir, 'source.webm');
  const res = spawnSync('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${SECONDS}`,
    '-c:a', 'libopus', '-b:a', '32k', file,
  ], { windowsHide: true });
  if (res.status !== 0) throw new Error(`ffmpeg: ${res.stderr?.toString().slice(-400)}`);
  const bytes = fs.readFileSync(file);
  const size = Math.ceil(bytes.length / CHUNKS);
  const parts = [];
  for (let at = 0; at < bytes.length; at += size) {
    parts.push(bytes.subarray(at, Math.min(at + size, bytes.length)));
  }
  return { parts, file };
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-heal-smoke-'));
  console.log(`data root: ${root}`);
  const capturesDir = path.join(root, 'CAPTURES');
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(capturesDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });

  const { parts, file: sourceFile } = encodeSource(root);
  const wholeMs = await probeDurationMs(sourceFile);
  console.log(`source: ${parts.length} chunk(s), ${wholeMs}ms decoded`);

  const app = express();
  app.use(express.json());
  app.use('/api/captures', capturesRouter({
    capturesDir, configDir,
    organizerAgent: { run: async () => { throw new Error('not expected in this smoke'); } },
  }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/captures`;

  const tick = (id) => transcribeCapture(capturesDir, id, {
    probeDurationMs,
    decodeWindow,
    transcribeWindow: async (pcm, { startMs, endMs }) => {
      const out = [];
      for (let at = 0; at + 1000 <= endMs - startMs; at += 10_000) {
        out.push({ text: 'mark', t0_ms: at, t1_ms: at + 1000 });
      }
      return out;
    },
    windowSec: 60, overlapSec: 5, maxWindows: 50,
  });

  try {
    // --- record the whole thing over the real route ------------------------
    const created = await (await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev-smoke', deviceName: 'iPhone', sources: 'mic' }),
    })).json();
    const trackId = created.tracks[0].trackId;
    const { segId } = await (await fetch(
      `${base}/${created.id}/tracks/${trackId}/segments`, { method: 'POST' })).json();
    for (let seq = 0; seq < parts.length; seq += 1) {
      const res = await fetch(
        `${base}/${created.id}/tracks/${trackId}/segments/${segId}/chunks/${seq}`,
        { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: parts[seq] });
      if (res.status !== 200) throw new Error(`chunk ${seq}: ${res.status}`);
    }
    await fetch(`${base}/${created.id}/stop`, { method: 'POST' });

    // --- rewrite it into the pre-fix shape ---------------------------------
    // Exactly what was on disk: a duration frozen by the first tick, a watermark
    // that matches it, and no byte count at all.
    const rec = readCapture(capturesDir, created.id);
    const seg = rec.tracks[0].segments[0];
    seg.durMs = FROZEN_AT_MS;
    seg.anchorMs = 0;
    delete seg.bytes;
    delete seg.durBytes;
    rec.tracks[0].transcribedThroughMs = FROZEN_AT_MS;
    rec.transcribedThroughMs = FROZEN_AT_MS;
    fs.writeFileSync(path.join(capturesDir, created.id, 'capture.json'),
      JSON.stringify(rec, null, 2));

    const frozen = readCapture(capturesDir, created.id);
    const unread = (wholeMs - FROZEN_AT_MS) / 60000;
    console.log(`frozen record: durMs=${frozen.tracks[0].segments[0].durMs}, ` +
      `${unread.toFixed(1)} minutes never read`);

    // --- Q1: does anything pick it up? -------------------------------------
    check(captureNeedsTranscription(frozen),
      'a capture frozen by the old bug is recognised as work');
    check(nextCaptureForTranscription(capturesDir) === created.id,
      'and the scheduler picks it');

    // --- Q3: is retention locked out until it is read? ---------------------
    // Guard 3 first, BEFORE the heal, because that is the state the file sat in.
    check(segmentAwaitsTranscription(frozen.tracks[0].segments[0], frozen.transcribedThroughMs),
      'retention may not delete it: nothing can prove it was transcribed');
    const swept = sweepRetention(capturesDir, { now: Date.now() + 30 * DAY, retentionDays: 7 });
    const audioFile = path.join(capturesDir, created.id, 'audio', trackId, `${segId}.webm`);
    check(fs.existsSync(audioFile),
      'and a sweep 30 days later leaves the audio alone',
      `deleted=${swept.deleted} waiting=${swept.waitingOnTranscription}`);

    // --- Q2: heal it ------------------------------------------------------
    for (let i = 0; i < 6; i += 1) {
      await tick(created.id);
      if (!captureNeedsTranscription(readCapture(capturesDir, created.id))) break;
    }

    const healed = readCapture(capturesDir, created.id);
    const s = healed.tracks[0].segments[0];
    check(Math.abs(s.durMs - wholeMs) < 1500,
      're-measured to the audio actually on disk',
      `durMs ${FROZEN_AT_MS} -> ${s.durMs} (source ${wholeMs}ms)`);
    check(s.bytes > 0 && s.bytes === s.durBytes,
      'the byte count was backfilled, so it converges instead of re-probing forever',
      `bytes=${s.bytes} durBytes=${s.durBytes}`);
    check(healed.tracks[0].transcribedThroughMs >= s.durMs - 1,
      'and the audio nobody had read is now read',
      `through ${FROZEN_AT_MS} -> ${healed.tracks[0].transcribedThroughMs}`);
    check(captureNeedsTranscription(healed) === false, 'a further tick has nothing to do');

    // --- no duplicates, and only NOW is retention allowed ------------------
    const rows = fs.readFileSync(
      path.join(capturesDir, created.id, 'transcript', `${trackId}.jsonl`), 'utf8')
      .trim().split('\n').map(l => JSON.parse(l));
    const seen = new Set();
    const dupes = rows.filter(r => !r.failed && (seen.has(r.t0) || (seen.add(r.t0), false)));
    check(dupes.length === 0, 'no span was transcribed twice',
      dupes.length ? `duplicate t0: ${dupes.map(r => r.t0).join(', ')}` : `${rows.length} rows`);
    check(!rows.some(r => r.failed), 'no window failed');
    check(segmentAwaitsTranscription(s, healed.transcribedThroughMs) === false,
      'and only now may retention reclaim it');
  } finally {
    server.close();
  }

  const failed = checks.filter(c => !c.ok).length;
  console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
