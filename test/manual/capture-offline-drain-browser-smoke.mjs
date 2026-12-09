/**
 * REAL CHROME smoke for the late-append drain.
 *
 * THE FAILURE THIS EXISTS TO CATCH is the one the drain was built for: a device
 * whose network goes away for longer than the liveness window keeps recording,
 * the server reaps its track as dead, and then every held chunk is refused --
 * so the audio recorded during the outage, which is exactly the audio the user
 * most wants, is thrown away by the client that is still holding it.
 *
 * The drain answers that by re-offering the queue as late appends (`?late=1`),
 * which swap the liveness guards for `requireLateAppendable` and write no
 * liveness field, so a dead track stays dead and every sweep behaves as before.
 * That is safe only because the anchor came from the segment's ON-TIME first
 * chunk and position within a segment is sample count.
 *
 * `test/manual/capture-drain-smoke.mjs` proves the server half against a fake
 * client. This proves the whole path with a REAL browser, a REAL MediaRecorder
 * and a REAL network outage (`context.setOffline`), and it ends where it has to:
 * ffmpeg decoding the file the drain produced. A drain that delivered bytes into
 * an undecodable container would pass every count-based check and still have
 * lost the recording.
 *
 * Run against a dashboard on a throwaway data root -- never D:\ExSecAI-Data.
 *   node test/manual/capture-offline-drain-browser-smoke.mjs [baseUrl]
 */
import { chromium } from 'playwright';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const BASE = process.argv[2] || 'http://127.0.0.1:3995';
const DEVICE_NAME = 'Drain Rig';
/** Enough for two or three 10s timeslices to land BEFORE the outage. */
const RECORD_BEFORE_MS = 25_000;
/**
 * How long the network stays away.
 *
 * The server reaps a track after 60 s of silence and the sweep that does it
 * runs every 60 s, so the worst case is 120 s. This clears it, because a run
 * that came back before the reap would prove nothing at all -- the ordinary
 * retry would have delivered the queue and the drain would never have run.
 */
const OFFLINE_MS = 150_000;

let failures = 0;
function check(cond, msg) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures += 1;
}

const api = async (p, init) => {
  const res = await fetch(`${BASE}${p}`, init);
  return res.json();
};

/** Start or stop a capture through the header's REAL Rec key (HeaderTransport). */
async function clickRec(page) {
  await page.locator('button[aria-label^="Record"]').click();
}

async function declareDeviceIfAsked(page, name) {
  const modal = page.getByRole('dialog', { name: 'Which device is this?' });
  try {
    await modal.waitFor({ state: 'visible', timeout: 3000 });
  } catch {
    return false;
  }
  const existing = modal.getByRole('button', { name, exact: true });
  if (await existing.count()) await existing.first().click();
  else {
    await modal.locator('input[aria-label="New device name"]').fill(name);
    await modal.getByRole('button', { name: 'Use this' }).click();
  }
  await modal.waitFor({ state: 'hidden', timeout: 5000 });
  return true;
}

/** Total chunks accepted across every segment of every track. */
function chunkCount(detail) {
  let n = 0;
  for (const t of detail.tracks) {
    for (const s of t.segments) n += s.lastSeq + 1;
  }
  return n;
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-drain-'));

  for (const c of await api('/api/captures')) {
    if (c.status === 'recording') {
      await fetch(`${BASE}/api/captures/${c.id}/stop`, { method: 'POST' });
    }
  }

  const browser = await chromium.launch({
    channel: 'chrome',                    // the bundled chromium is firewall-blocked here
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const context = await browser.newContext({ permissions: ['microphone'] });
  const page = await context.newPage();

  // EVERY chunk upload, with the query string, so "it landed late" is read off
  // the wire rather than inferred from a count that moved.
  const uploads = [];
  page.on('request', (r) => {
    const u = r.url();
    // PUT /api/captures/:id/tracks/:trackId/segments/:segId/chunks/:seq[?late=1]
    if (/\/segments\/[^/]+\/chunks\/\d+/.test(u)) {
      uploads.push({ url: u, method: r.method(), at: Date.now() });
    }
  });

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.locator('button[aria-label*="Hey Phoenix"]').waitFor({ timeout: 20000 });

  console.log('starting a capture:');
  await clickRec(page);
  await declareDeviceIfAsked(page, DEVICE_NAME);
  await page.waitForTimeout(2000);
  const live = (await api('/api/captures')).filter((c) => c.status === 'recording');
  check(live.length === 1, `exactly one capture is recording (${live.length})`);
  if (live.length !== 1) throw new Error('cannot continue without a capture');
  const id = live[0].id;

  await page.waitForTimeout(RECORD_BEFORE_MS);
  const before = await api(`/api/captures/${id}`);
  const chunksBefore = chunkCount(before);
  check(chunksBefore > 0, `${chunksBefore} chunk(s) landed while the network was up`);

  // --- the outage ---------------------------------------------------------
  console.log(`\ntaking the network away for ${OFFLINE_MS / 1000}s `
    + '(the reap needs 60s of silence, swept every 60s):');
  const uploadsAtOffline = uploads.length;
  await context.setOffline(true);
  await page.waitForTimeout(OFFLINE_MS);

  const during = await api(`/api/captures/${id}`);
  const reaped = during.tracks.filter((t) => t.status !== 'recording');
  check(reaped.length === during.tracks.length,
    `the server reaped the track while the client kept recording `
    + `(${during.tracks.map((t) => t.status).join(', ')})`);
  check(chunkCount(during) === chunksBefore,
    'and nothing landed during the outage, as it could not have');

  // --- the network comes back ---------------------------------------------
  console.log('\nputting the network back:');
  await context.setOffline(false);
  // The uploader's backoff caps at 30s, so give it more than one of those plus
  // the terminal refusal that turns the queue into a drain.
  await page.waitForTimeout(75_000);

  const after = await api(`/api/captures/${id}`);
  const chunksAfter = chunkCount(after);
  check(chunksAfter > chunksBefore,
    `the held chunks reached the server after the reap `
    + `(${chunksBefore} -> ${chunksAfter})`);

  const lateUploads = uploads.slice(uploadsAtOffline).filter((u) => /late=1/.test(u.url));
  check(lateUploads.length > 0,
    `${lateUploads.length} of them were sent as LATE appends (?late=1)`);
  check(after.status === 'recording' || after.status === 'ended',
    `the capture is ${after.status}`);
  // A late append writes no liveness field, so the track it landed on must NOT
  // have come back to life -- that is what keeps every sweep behaving as before.
  const revived = after.tracks.filter((t) => t.status === 'recording');
  check(revived.length === 0,
    `and the dead track stayed dead (${after.tracks.map((t) => t.status).join(', ')})`);

  // --- the only check that matters: does it still decode? -----------------
  console.log('\nwhat the drain actually produced:');
  const track = after.tracks[0];
  let decoded = 0;
  for (const seg of track.segments) {
    const url = `${BASE}/api/captures/${id}/tracks/${track.trackId}`
      + `/segments/${seg.segId}/audio`;
    const res = await fetch(url);
    if (!res.ok) {
      check(false, `segment ${seg.segId} is not servable (${res.status})`);
      continue;
    }
    const file = path.join(tmp, `${seg.segId}.webm`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'],
      { windowsHide: true, encoding: 'buffer' });
    const ok = r.status === 0;
    check(ok, `segment ${seg.segId} decodes after the drain `
      + `(${seg.lastSeq + 1} chunks${ok ? '' : `: ${(r.stderr || '').toString().slice(-200)}`})`);
    if (ok) decoded += 1;
  }
  check(decoded === track.segments.length,
    `every segment decodes (${decoded}/${track.segments.length})`);

  await clickRec(page);
  await page.waitForTimeout(5000);
  await browser.close();

  console.log(`\nartifacts: ${tmp}`);
  if (failures) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

main().catch((err) => { console.error('smoke failed:', err); process.exit(1); });
