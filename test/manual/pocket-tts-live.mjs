// Live smoke for the pocket engine (P8, docs/plans/2026-10-29-pocket-tts-rust-engine.md):
// the REAL dashboard and the REAL pocket-tts.exe, on a THROWAWAY data root and a
// free port -- never the live root (D:\ExSecAI-Data) or :3001.
//
//   node test/manual/pocket-tts-live.mjs
//
// Needs the binary: node scripts/install-pocket-tts.js
// Checks AC1 (warm first audio), AC7 (barge-in), AC5 (engine switch, no restart,
// the old engine released) and AC10 (a pocket server orphaned by a crashed
// dashboard is reaped at the next boot).
//
// Boot renders every voice cue through the same engine on the BACKGROUND lane,
// and a pocket server is serial, so while that runs a live reply waits behind at
// most one cue synthesis (by design, as on kokoro). AC1 is measured AFTER the
// boot render settles; the number during it is reported separately.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { killDataRootProcesses } from './kill-data-root-processes.mjs';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const port = await new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const ORIGIN = `http://127.0.0.1:${port}`;
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-pocket-live-'));
const CONFIG = path.join(dataRoot, 'CONFIG');
fs.mkdirSync(CONFIG, { recursive: true });
fs.writeFileSync(path.join(CONFIG, 'voice.json'), JSON.stringify({
  language: 'en-US',
  output: { enabled: true, backend: 'pocket', pocketVoice: 'george', voice: 'bm_george', speed: 1.3 },
}, null, 2));
const pidFile = path.join(CONFIG, '.pocket-tts-english.pid');
const cuesDir = path.join(CONFIG, 'voice-cues');
const cueCount = () => (fs.existsSync(cuesDir) ? fs.readdirSync(cuesDir).filter((f) => f.endsWith('.wav')).length : 0);
/** The boot cue render has settled when the file count holds still for 3 s. */
async function cuesSettled(ms = 180_000) {
  const t0 = Date.now();
  let last = -1, stableSince = Date.now();
  while (Date.now() - t0 < ms) {
    const n = cueCount();
    if (n !== last) { last = n; stableSince = Date.now(); }
    if (fs.existsSync(path.join(cuesDir, 'manifest.json')) && n > 0 && Date.now() - stableSince > 3000) return n;
    await sleep(250);
  }
  throw new Error(`cue render did not settle (${last} files)`);
}
const readPid = () => (fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : null);

let child = null;
let log = '';
function boot() {
  child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
    cwd: CODE_ROOT,
    env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(port), HTTPS_PORT: String(port + 1), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
}
async function waitUp(ms = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if ((await fetch(`${ORIGIN}/api/tts/engines`)).ok) return; } catch { /* not up */ }
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})\n${log.slice(-2000)}`);
    await sleep(300);
  }
  throw new Error('server did not start');
}
async function killServer() {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((r) => child.once('exit', r));
  child.kill(); // TerminateProcess on THIS pid only; its children are not killed
  await exited;
}

/** One chat socket with a small TTS client on it. */
async function socket() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/chat`);
  const listeners = new Set();
  ws.on('message', (raw, isBinary) => {
    const msg = isBinary ? { type: '_binary', bytes: raw.length } : JSON.parse(raw.toString());
    for (const l of listeners) l(msg);
  });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  const waitFor = (pred, ms = 60_000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => { listeners.delete(l); reject(new Error('timeout waiting for a message')); }, ms);
    const l = (m) => { if (pred(m)) { clearTimeout(t); listeners.delete(l); resolve(m); } };
    listeners.add(l);
  });
  let n = 0;
  return {
    ws, waitFor, listeners,
    async start() {
      const t0 = performance.now();
      ws.send(JSON.stringify({ type: 'tts_start', config: {} }));
      const m = await waitFor((x) => x.type === 'tts_ready' || x.type === 'tts_error');
      if (m.type === 'tts_error') throw new Error(`tts_start: ${m.message}`);
      return { ms: performance.now() - t0, voice: m.voice };
    },
    /** Speak and measure; `onFirst` runs at the first audio header. With
     *  `forMs`, stop listening after that long instead of waiting for the end. */
    async speak(text, { onFirst, forMs } = {}) {
      const ttsSessionId = `s${++n}`;
      const t0 = performance.now();
      let first = null, bytes = 0, headersAfterFirst = 0;
      const seen = (m) => {
        if (m.ttsSessionId && m.ttsSessionId !== ttsSessionId) return;
        if (m.type === 'tts_audio_header') { if (first === null) { first = performance.now() - t0; onFirst?.(); } else headersAfterFirst++; }
        if (m.type === '_binary') bytes += m.bytes;
      };
      listeners.add(seen);
      ws.send(JSON.stringify({ type: 'tts_speak', text, messageId: `m${n}`, ttsSessionId }));
      const end = forMs
        ? await sleep(forMs).then(() => ({ type: 'listened' }))
        : await waitFor((m) => (m.type === 'tts_done' || m.type === 'tts_error') && m.ttsSessionId === ttsSessionId, 120_000)
          .catch(() => ({ type: 'timeout' }));
      listeners.delete(seen);
      return { first, bytes, end: end.type, error: end.message, total: performance.now() - t0, headersAfterFirst, audioS: bytes / 2 / 24000 };
    },
    close: () => ws.close(),
  };
}

const SHORT = 'Your next meeting is at nine.';
const MEDIUM = 'Both inboxes are checked. Nothing needs a reply today, and the one invoice that arrived is already paid.';
const LONG = Array.from({ length: 12 }, (_, i) => `Item ${i + 1}: the planning team moved the review to Thursday, and the budget note needs your approval before noon.`).join(' ');

try {
  boot();
  await waitUp();
  console.log(`server up on ${port}, data root ${dataRoot}\n`);

  const engines = await (await fetch(`${ORIGIN}/api/tts/engines`)).json();
  check('GET /api/tts/engines names pocket as the active engine', engines.find((e) => e.active)?.id === 'pocket',
    engines.map((e) => `${e.id}${e.active ? '*' : ''}(${e.voices.length} voices)`).join(', '));

  let s = await socket();
  const cold = await s.start();
  check('cold start: binary checked, server up, voice from voice.json', cold.voice === 'george', `${Math.round(cold.ms)} ms, voice=${cold.voice}`);
  const pid1 = readPid();
  check('a pocket server is running with a pid file', pid1 && alive(pid1), `pid ${pid1}`);

  // During the boot cue render: reported, not judged (see the header).
  const during = await s.speak('This reply races the boot cue render.');
  console.log(`info  first audio while the boot cue render runs: ${Math.round(during.first)} ms (cue files so far: ${cueCount()})`);
  const cues = await cuesSettled();
  console.log(`info  boot cue render settled: ${cues} files`);

  // AC1: warm first audio, three DIFFERENT texts so the reply cache cannot answer
  const warm = [];
  for (const t of [SHORT, MEDIUM, 'The invoice from the printer is due on Friday.']) warm.push(await s.speak(t));
  const firsts = warm.map((w) => Math.round(w.first));
  check('AC1 every warm reply is spoken to the end', warm.every((w) => w.end === 'tts_done' && w.bytes > 0),
    warm.map((w) => `${w.end} ${w.audioS.toFixed(1)}s`).join(', '));
  check('AC1 warm first audio under 300 ms', firsts.every((f) => f < 300), `first audio ms: ${firsts.join(', ')}`);

  // AC7: barge-in
  const b = await s.speak(LONG, { forMs: 1500, onFirst: () => s.ws.send(JSON.stringify({ type: 'tts_stop' })) });
  check('AC7 a stop mid-reply ends it early', b.audioS < 5 && b.end === 'listened',
    `${b.audioS.toFixed(1)} s of audio reached the client in the 1.5 s after the stop (the text is ~90 s)`);
  await s.start();
  // A text never spoken before: a cache hit would answer in ~1 ms and prove nothing.
  const next = await s.speak('A brand new sentence, spoken right after the stop.');
  check('AC7 the next reply is not delayed by the abandoned one', next.first !== null && next.first < 300,
    `first audio ${Math.round(next.first)} ms after the stop`);

  // AC5: switch to kokoro and back, no restart
  let res = await fetch(`${ORIGIN}/api/voice`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ output: { backend: 'kokoro' } }) });
  check('PUT backend=kokoro accepted', res.ok, String(res.status));
  const k = await s.speak(SHORT);
  check('AC5 kokoro speaks after the switch, no restart', k.end === 'tts_done' && k.bytes > 0, `first audio ${Math.round(k.first)} ms`);
  await sleep(500);
  check('AC5 the pocket server was released by the switch', !alive(pid1) && readPid() === null, `pid ${pid1} alive=${alive(pid1)}`);
  res = await fetch(`${ORIGIN}/api/voice`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ output: { backend: 'pocket' } }) });
  const back = await s.speak(SHORT);
  check('AC5 back to pocket: it speaks again', back.end === 'tts_done' && back.bytes > 0, `first audio ${Math.round(back.first)} ms (cold restart of the server)`);
  s.close();

  // AC10. Measured 2026-10-30: killing the dashboard by pid ALSO ends its pocket
  // server (Node's Windows spawn puts children in a job object closed with the
  // parent), so the orphan is reported, then MADE: a detached pocket server whose
  // pid sits in the pid file, as a dashboard killed some other way would leave.
  const child1 = readPid();
  await killServer();
  await sleep(500);
  console.log(`info  pocket server after the dashboard was killed: pid ${child1} alive=${alive(child1)}`);
  const orphanPort = port + 7;
  const orphanProc = spawn(path.join(CODE_ROOT, 'vendor', 'pocket-tts', 'pocket-tts.exe'),
    ['serve', '--host', '127.0.0.1', '--port', String(orphanPort), '--language', 'english', '--quantize'],
    { detached: true, stdio: 'ignore', windowsHide: true });
  orphanProc.unref();
  fs.writeFileSync(pidFile, String(orphanProc.pid));
  await sleep(1500);
  check('AC10 premise: a detached pocket server is running with its pid in the pid file', alive(orphanProc.pid), `pid ${orphanProc.pid}`);
  boot();
  await waitUp();
  await sleep(2000);
  check('AC10 the next boot reaped it and removed the pid file', !alive(orphanProc.pid) && readPid() === null,
    `pid ${orphanProc.pid} alive=${alive(orphanProc.pid)}`);
} catch (err) {
  check('smoke ran to the end', false, err.message);
  console.log(log.slice(-3000));
} finally {
  await killServer();
  const left = readPid();
  if (left && alive(left)) process.kill(left);
  const leaked = await killDataRootProcesses(dataRoot);
  if (leaked.length) console.log(`cleanup: stopped ${leaked.length} process(es) left on the throwaway root (terminal host)`);
  await sleep(500);
  fs.rmSync(dataRoot, { recursive: true, force: true });
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
