/**
 * Seed a THROWAWAY data root with captures the page can render.
 *
 * Writes only under the OS temp dir, and prints the root so the caller can start
 * a dashboard against it. It never touches D:\ExSecAI-Data -- that root's
 * retention sweep is live at all times, which is how 662 MB of user downloads
 * were destroyed in July.
 *
 *   node test/manual/capture-page-smoke-seed.mjs [root]
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

import {
  createCapture, updateCapture, updateTrack, rollSegment, appendChunk, registerDevice,
} from '../../scripts/dashboard/server/lib/capture-store.js';

const root = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'cap-page-'));
const capturesDir = path.join(root, 'CAPTURES');
const configDir = path.join(root, 'CONFIG');
fs.mkdirSync(capturesDir, { recursive: true });
fs.mkdirSync(configDir, { recursive: true });

registerDevice(configDir, { name: 'Phone' });
registerDevice(configDir, { name: 'Desk PC' });

// --- an ENDED capture with real audio, a transcript and notes ---------------

const endedStart = Date.now() - 3 * 3600_000;
const ended = createCapture(capturesDir, {
  deviceId: 'dev-phone', deviceName: 'Phone', sources: 'mic', now: endedStart,
});
const trackId = ended.tracks[0].trackId;
const segId = rollSegment(capturesDir, ended.id, trackId);

// Real opus, so the <audio> element and the Range request have real bytes.
const opus = path.join(root, 'seed.webm');
const ff = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi',
  '-i', 'sine=frequency=440:duration=20', '-c:a', 'libopus', '-b:a', '24k', '-ac', '1', opus],
  { windowsHide: true });
if (ff.status !== 0) {
  console.error('ffmpeg failed:', ff.stderr?.toString().slice(-300));
  process.exit(1);
}
appendChunk(capturesDir, ended.id, trackId, segId, 0, fs.readFileSync(opus),
  { now: endedStart + 20_000 });

fs.writeFileSync(
  path.join(capturesDir, ended.id, 'transcript', `${trackId}.jsonl`),
  [
    { t0: 1000, t1: 6000, text: 'we should move the vote to friday' },
    { t0: 6000, t1: 12000, text: 'agreed, i will send the papers tonight' },
  ].map(r => JSON.stringify(r)).join('\n') + '\n');

fs.writeFileSync(path.join(capturesDir, ended.id, 'notes.md'),
  '## 09:00-09:20\n\n- **Decision** -- Move the vote to Friday.\n' +
  '  > we should move the vote to friday\n');

updateTrack(capturesDir, ended.id, trackId,
  { status: 'stopped', endedAtMs: 20_000, transcribedThroughMs: 20_000 }, endedStart + 20_000);
updateCapture(capturesDir, ended.id, {
  status: 'ended', endReason: 'user', title: 'Board meeting',
  transcribedThroughMs: 20_000, organizedThroughMs: 20_000,
  organizedAt: new Date(endedStart + 60_000).toISOString(),
}, endedStart + 20_000);

// --- a LIVE capture on ANOTHER device ---------------------------------------
// The case a local-only REC indicator misses entirely: nothing is recording in
// the browser under test, and the page must still say something is.

const liveStart = Date.now() - 12 * 60_000;
const live = createCapture(capturesDir, {
  deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic', now: liveStart,
});
const liveTrack = live.tracks[0].trackId;
const liveSeg = rollSegment(capturesDir, live.id, liveTrack);
appendChunk(capturesDir, live.id, liveTrack, liveSeg, 0, Buffer.alloc(2048, 3),
  { now: Date.now() });

console.log(root);
