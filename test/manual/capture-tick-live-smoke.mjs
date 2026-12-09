/**
 * LIVE smoke for the thing that was broken in production and green in every test:
 * does a REAL server, left alone, actually transcribe a capture it was given?
 *
 * The deadlock this guards was invisible to both the unit suites and
 * capture-pipeline-smoke.mjs, because the suites set `durMs` in their fixtures
 * and the pipeline smoke calls `transcribeCapture` DIRECTLY. Neither ever asked
 * the question a user asks: I recorded something and walked away -- did anything
 * happen? So this drives the REST API exactly as a browser does and then does
 * nothing but wait for the server's own tick.
 *
 * Writes only to a throwaway DATA_ROOT under the OS temp dir. It never touches
 * D:\ExSecAI-Data, whose retention sweep is live at all times.
 *
 *   node --import tsx/esm test/manual/capture-tick-live-smoke.mjs
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const FIXTURE = path.join(REPO, 'spikes', 'capture-stt', 'speech10min.wav');
const PORT = Number(process.argv[2] || 3998);
const BASE = `http://127.0.0.1:${PORT}`;
const SPEECH_SECONDS = 40;

let failures = 0;
function check(cond, msg) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures += 1;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!fs.existsSync(FIXTURE)) {
    console.error(`fixture missing: ${FIXTURE}`);
    process.exit(1);
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-tick-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  // A one-minute period so the smoke is a smoke and not a coffee break. The
  // DEFAULT is five; nothing else here depends on the value.
  fs.writeFileSync(path.join(root, 'CONFIG', 'voice.json'),
    JSON.stringify({ capture: { transcribePeriodMin: 1, device: 'cpu' } }));
  console.log(`data root: ${root}\n`);

  const server = spawn('node', [path.join(REPO, 'scripts', 'dashboard', 'server', 'index.js')], {
    env: { ...process.env, EXSECAI_DATA_DIR: root, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const log = [];
  const capture = (buf) => {
    const text = buf.toString();
    log.push(text);
    for (const line of text.split('\n')) {
      if (line.includes('[captures]')) console.log(`    | ${line.trim()}`);
    }
  };
  server.stdout.on('data', capture);
  server.stderr.on('data', capture);

  const stop = () => { try { server.kill(); } catch { /* gone */ } };
  process.on('exit', stop);

  try {
    // --- wait for it to listen ---------------------------------------------
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      await sleep(1000);
      try { up = (await fetch(`${BASE}/api/captures`)).ok; } catch { /* not yet */ }
    }
    check(up, 'the server is listening');
    if (!up) throw new Error('server never came up');

    // --- record, exactly as a browser does ---------------------------------
    console.log('\nrecording through the REAL REST API:');
    const opus = path.join(root, 'source.webm');
    const ff = spawnSync('ffmpeg', ['-v', 'error', '-y', '-t', String(SPEECH_SECONDS),
      '-i', FIXTURE, '-c:a', 'libopus', '-b:a', '24k', '-ac', '1', opus], { windowsHide: true });
    if (ff.status !== 0) throw new Error(`ffmpeg failed: ${ff.stderr}`);
    const bytes = fs.readFileSync(opus);

    const created = await (await fetch(`${BASE}/api/captures`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev-smoke', deviceName: 'Smoke Rig', sources: 'mic' }),
    })).json();
    const trackId = created.tracks[0].trackId;
    const { segId } = await (await fetch(
      `${BASE}/api/captures/${created.id}/tracks/${trackId}/segments`,
      { method: 'POST' })).json();

    const pieces = 4;
    const size = Math.ceil(bytes.length / pieces);
    for (let i = 0; i < pieces; i++) {
      const slice = bytes.subarray(i * size, Math.min((i + 1) * size, bytes.length));
      if (!slice.length) break;
      const res = await fetch(`${BASE}/api/captures/${created.id}/tracks/${trackId}` +
        `/segments/${segId}/chunks/${i}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: slice,
      });
      if (!res.ok) throw new Error(`chunk ${i} refused: ${res.status}`);
    }
    await fetch(`${BASE}/api/captures/${created.id}/stop`, { method: 'POST' });
    check(true, `${pieces} chunks uploaded and the capture stopped`);

    const stopped = await (await fetch(`${BASE}/api/captures/${created.id}`)).json();
    check(stopped.tracks.every(t => t.status === 'stopped'),
      'stopping the capture stopped its tracks');

    // --- now do NOTHING, which is the whole point --------------------------
    console.log('\nwaiting for the server\'s own tick (up to 4 min: the model loads once):');
    let done = null;
    for (let i = 0; i < 48; i++) {
      await sleep(5000);
      const rec = await (await fetch(`${BASE}/api/captures/${created.id}`)).json();
      if (rec.transcribedThroughMs > 0) { done = rec; break; }
    }
    check(!!done, 'the capture was transcribed WITHOUT anything calling transcribeCapture directly');
    if (!done) {
      check(false, 'this is the production deadlock: audio on disk, nothing ever picked it up');
      throw new Error('no transcription within the window');
    }

    check(done.tracks[0].segments[0].durMs > 0, 'the segment was measured');
    const rows = await (await fetch(
      `${BASE}/api/captures/${created.id}/transcript?merged=1`)).json();
    // TEXT, not merely rows. The first version of this check asserted
    // `rows.length > 0` and passed while every window was FAILING: a failed
    // window still writes a visible row and still advances the watermark (it
    // must, or one bad window wedges the capture forever), so row-count is not
    // evidence that anything was heard.
    const spoken = rows.filter(r => (r.text || '').trim());
    check(spoken.length > 0, `${spoken.length} rows with actual text (of ${rows.length})`);
    check(done.failedWindows !== rows.length, 'not every window failed');
    console.log(`    sample: ${JSON.stringify((spoken[0]?.text || '').slice(0, 90))}`);

    const joined = log.join('');
    check(/\[captures\] tick:/.test(joined), 'the tick reported its outcome in the log');
    check(/\[captures\] started /.test(joined), 'the capture start was logged');
    check(/\[captures\] stopped /.test(joined), 'the capture stop was logged');
  } finally {
    stop();
  }

  console.log(`\ndata root left at ${root}`);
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
