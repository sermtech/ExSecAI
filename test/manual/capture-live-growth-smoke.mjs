/**
 * THE CAPTURE THAT IS STILL RECORDING, across two transcription ticks, with
 * real audio and real ffmpeg.
 *
 * This is the case no test covered before 2026-07-31 and the one that was
 * losing audio. Every other capture test and smoke records, STOPS, and only
 * then transcribes -- so the segment never grows after its one measurement.
 * A real recording is transcribed WHILE it runs (the scheduler prefers a
 * recording capture on purpose), so the first tick measured the open segment at
 * whatever length it had reached and that number was final: an hour's recording
 * kept five minutes of transcript, and retention then computed the segment's
 * end from the stale figure and deleted the whole file at day 7.
 *
 * Nothing is stopped here. The capture stays `recording` throughout, exactly as
 * it would during a meeting.
 *
 * NEVER writes into D:\ExSecAI-Data -- it seeds its own root under the OS temp
 * dir. That data root's retention sweep is live at all times.
 *
 *   node --import tsx/esm test/manual/capture-live-growth-smoke.mjs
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
import { probeDurationMs, decodeWindow } from '../../scripts/dashboard/server/lib/capture-media.js';

const SECONDS = 180;
const CHUNKS = 18;
const BEFORE_FIRST_TICK = 6;          // one minute of the recording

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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-growth-smoke-'));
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

  /** One real transcription tick, with the real ffmpeg window decode. */
  const windowsRun = [];
  const tick = (id) => transcribeCapture(capturesDir, id, {
    probeDurationMs,
    decodeWindow,
    transcribeWindow: async (pcm, { startMs, endMs }) => {
      windowsRun.push([startMs, endMs]);
      const out = [];
      for (let at = 0; at + 1000 <= endMs - startMs; at += 10_000) {
        out.push({ text: 'mark', t0_ms: at, t1_ms: at + 1000 });
      }
      return out;
    },
    windowSec: 60,
    overlapSec: 5,
    maxWindows: 50,
  });

  try {
    const created = await (await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev-smoke', deviceName: 'Smoke PC', sources: 'mic' }),
    })).json();
    const trackId = created.tracks[0].trackId;
    const { segId } = await (await fetch(
      `${base}/${created.id}/tracks/${trackId}/segments`, { method: 'POST' })).json();

    const put = (seq, body) => fetch(
      `${base}/${created.id}/tracks/${trackId}/segments/${segId}/chunks/${seq}`,
      { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body });

    // --- the first minute, then a tick lands while it is STILL RECORDING ----
    for (let seq = 0; seq < BEFORE_FIRST_TICK; seq += 1) {
      const res = await put(seq, parts[seq]);
      if (res.status !== 200) throw new Error(`chunk ${seq}: ${res.status}`);
    }
    check(nextCaptureForTranscription(capturesDir) === created.id,
      'the scheduler picks the live capture');
    const first = await tick(created.id);
    const afterFirst = readCapture(capturesDir, created.id);
    check(afterFirst.status === 'recording', 'and it is still recording');
    const firstDur = afterFirst.tracks[0].segments[0].durMs;
    const firstThrough = afterFirst.tracks[0].transcribedThroughMs;
    console.log(`first tick: measured ${firstDur}ms, transcribed to ${firstThrough}ms, ` +
      `${first.windows} window(s)`);
    check(firstThrough > 0, 'the first tick transcribed what had arrived');

    // --- the rest of the meeting -------------------------------------------
    for (let seq = BEFORE_FIRST_TICK; seq < parts.length; seq += 1) {
      const res = await put(seq, parts[seq]);
      if (res.status !== 200) throw new Error(`chunk ${seq}: ${res.status}`);
    }

    // THE DEFECT, exactly here: the capture used to report nothing left to do.
    const grown = readCapture(capturesDir, created.id);
    check(captureNeedsTranscription(grown),
      'a capture that grew since its measurement is still WORK',
      `durMs=${grown.tracks[0].segments[0].durMs} bytes=${grown.tracks[0].segments[0].bytes}`);
    check(nextCaptureForTranscription(capturesDir) === created.id,
      'so the scheduler picks it up again');
    check(segmentAwaitsTranscription(grown.tracks[0].segments[0], grown.transcribedThroughMs),
      'and retention may not delete the file while its end is unknown');

    // --- the second tick ----------------------------------------------------
    await tick(created.id);
    const afterSecond = readCapture(capturesDir, created.id);
    const seg = afterSecond.tracks[0].segments[0];
    check(Math.abs(seg.durMs - wholeMs) < 1500,
      're-measured to the whole recording',
      `durMs=${seg.durMs} vs ${wholeMs}ms source`);
    check(afterSecond.tracks[0].transcribedThroughMs >= seg.durMs - 1,
      'and transcribed all the way to the new end -- not frozen at the first tick',
      `through=${afterSecond.tracks[0].transcribedThroughMs}, first tick had ${firstThrough}`);

    // --- and nothing was read twice ----------------------------------------
    const rows = fs.readFileSync(
      path.join(capturesDir, created.id, 'transcript', `${trackId}.jsonl`), 'utf8')
      .trim().split('\n').map(l => JSON.parse(l));
    const seen = new Set();
    const duplicates = [];
    for (const row of rows) {
      if (row.failed) continue;
      if (seen.has(row.t0)) duplicates.push(row.t0);
      seen.add(row.t0);
    }
    check(duplicates.length === 0, 'no span is transcribed twice',
      duplicates.length ? `duplicate t0: ${duplicates.join(', ')}` : `${rows.length} rows`);
    check(!rows.some(r => r.failed), 'no window failed');

    // --- a third tick has nothing left to do -------------------------------
    const third = await tick(created.id);
    check(third.windows === 0 && third.measured === 0,
      'a tick over a capture that has not grown does no work and re-decodes nothing',
      `windows=${third.windows} measured=${third.measured}`);
  } finally {
    server.close();
  }

  const failed = checks.filter(c => !c.ok).length;
  console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
