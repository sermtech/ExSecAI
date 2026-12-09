/**
 * THE LATE DRAIN, END TO END, with real audio and real ffmpeg.
 *
 * Records over the real HTTP route, lets the real liveness sweep reap the track
 * and finalize the capture the way a long outage does, then delivers the
 * backlog with `?late=1` and runs the real transcriber over the result.
 *
 * What it is really asking is four questions that only real bytes can answer:
 *
 *   1. does the drained segment still DECODE, to its full length? (a late append
 *      that broke the container would lose the whole file, not the tail);
 *   2. does the transcription watermark reach the new end, or does the capture
 *      stay frozen at the length it had when the outage started?
 *   3. is any span transcribed TWICE? (a re-measured segment's final window
 *      widens, and planned from zero it re-claims what the narrower one
 *      committed);
 *   4. does the lane's `endedAtMs` reach the drained end, or does organizing
 *      stop where the outage did and leave the tail out of the notes?
 *
 * Only the model is faked -- it returns marker text per window, which is what
 * makes the duplicate check exact. Everything else is the shipping code.
 *
 * NEVER writes into D:\ExSecAI-Data: it seeds its own root under the OS temp
 * dir, like every smoke here. That data root's retention sweep is live at all
 * times and destroyed 662 MB of user files on 2026-07-27.
 *
 *   node --import tsx/esm test/manual/capture-drain-smoke.mjs
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import { spawnSync } from 'child_process';
import capturesRouter from '../../scripts/dashboard/server/routes/content/captures.js';
import { readCapture } from '../../scripts/dashboard/server/lib/capture-store.js';
import { sweepLiveness } from '../../scripts/dashboard/server/lib/capture-sweeper.js';
import { transcribeCapture } from '../../scripts/dashboard/server/lib/capture-transcriber.js';
import { probeDurationMs, decodeWindow } from '../../scripts/dashboard/server/lib/capture-media.js';

const SECONDS = 120;
const CHUNKS = 12;
const ON_TIME = 4;                    // delivered before the outage
const MINUTE = 60_000;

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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-drain-smoke-'));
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

  try {
    const created = await (await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev-smoke', deviceName: 'Smoke PC', sources: 'mic' }),
    })).json();
    const trackId = created.tracks[0].trackId;
    const { segId } = await (await fetch(
      `${base}/${created.id}/tracks/${trackId}/segments`, { method: 'POST' })).json();

    const put = (seq, body, late) => fetch(
      `${base}/${created.id}/tracks/${trackId}/segments/${segId}/chunks/${seq}`
      + (late ? '?late=1' : ''),
      { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body });

    // --- the recording, up to the moment the network goes -------------------
    for (let seq = 0; seq < ON_TIME; seq += 1) {
      const res = await put(seq, parts[seq], false);
      if (res.status !== 200) throw new Error(`chunk ${seq}: ${res.status}`);
    }

    // --- the outage: the sweep reaps the track, then finalizes the capture ---
    const startedAtMs = readCapture(capturesDir, created.id).startedAtMs;
    sweepLiveness(capturesDir, { now: startedAtMs + 5 * MINUTE, trackSilenceMs: MINUTE });
    sweepLiveness(capturesDir, {
      now: startedAtMs + 20 * MINUTE, trackSilenceMs: MINUTE, finalizeAfterMs: 5 * MINUTE,
    });
    const reaped = readCapture(capturesDir, created.id);
    check(reaped.status === 'ended' && reaped.tracks[0].status === 'interrupted',
      'the sweep reaped the track and finalized the capture',
      `status=${reaped.status} track=${reaped.tracks[0].status}`);
    const endedBefore = reaped.tracks[0].endedAtMs;

    const refused = await put(ON_TIME, parts[ON_TIME], false);
    check(refused.status === 409, 'an ordinary chunk is still refused after the outage',
      `status=${refused.status}`);

    // --- the drain ----------------------------------------------------------
    for (let seq = ON_TIME; seq < parts.length; seq += 1) {
      const res = await put(seq, parts[seq], true);
      if (res.status !== 200) {
        throw new Error(`late chunk ${seq}: ${res.status} ${await res.text()}`);
      }
    }

    // --- Q1: does the drained file still decode, to its full length? --------
    const segFile = path.join(capturesDir, created.id, 'audio', trackId, `${segId}.webm`);
    let decodedMs = 0;
    try {
      decodedMs = await probeDurationMs(segFile);
    } catch (err) {
      check(false, 'the drained segment decodes', err.message);
    }
    const drift = Math.abs(decodedMs - wholeMs);
    check(drift < 1000, 'the drained segment decodes to its full duration',
      `${decodedMs}ms vs ${wholeMs}ms source`);

    // --- transcribe it, with the real ffmpeg window decode -------------------
    // The model is faked so the duplicate check can be exact: one marker per ten
    // seconds of each window, at a known offset.
    const windows = [];
    await transcribeCapture(capturesDir, created.id, {
      probeDurationMs,
      decodeWindow,
      transcribeWindow: async (pcm, { startMs, endMs }) => {
        windows.push([startMs, endMs]);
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

    const after = readCapture(capturesDir, created.id);
    const rows = fs.readFileSync(
      path.join(capturesDir, created.id, 'transcript', `${trackId}.jsonl`), 'utf8')
      .trim().split('\n').map(l => JSON.parse(l));

    // --- Q2: did the watermark reach the drained end? -----------------------
    const seg = after.tracks[0].segments[0];
    check(Math.abs(seg.durMs - wholeMs) < 1000,
      'the segment was re-measured to its drained length',
      `durMs=${seg.durMs}`);
    check(after.tracks[0].transcribedThroughMs >= seg.durMs - 1,
      'transcription reached the end of the drained audio',
      `through=${after.tracks[0].transcribedThroughMs} of ${seg.durMs}`);
    check(after.transcribedThroughMs > (ON_TIME / CHUNKS) * wholeMs,
      'and well past where the outage started',
      `${after.transcribedThroughMs}ms`);

    // --- Q3: is anything transcribed twice? ---------------------------------
    const seen = new Set();
    const duplicates = [];
    for (const row of rows) {
      if (row.failed) continue;
      if (seen.has(row.t0)) duplicates.push(row.t0);
      seen.add(row.t0);
    }
    check(duplicates.length === 0, 'no span is transcribed twice',
      duplicates.length ? `duplicate t0: ${duplicates.join(', ')}` : `${rows.length} rows`);
    check(!rows.some(r => r.failed), 'no window failed',
      `${rows.filter(r => r.failed).length} failed`);

    // --- Q4: does organizing now reach the tail? ----------------------------
    const audioEnd = (seg.anchorMs ?? 0) + seg.durMs;
    check(after.tracks[0].endedAtMs === audioEnd,
      'the lane end reaches the drained audio, so organizing will too',
      `endedAtMs ${endedBefore} -> ${after.tracks[0].endedAtMs}, audio ends ${audioEnd}`);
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
