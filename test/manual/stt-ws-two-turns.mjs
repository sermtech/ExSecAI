/**
 * Continuous dictation, two turns, measured. Reproduces the exact wire pattern
 * the capture FSM produces when you speak, pause, speak again:
 *
 *     stt_start  ... audio ...  stt_stop + stt_start  ... audio ...  stt_stop
 *
 * and prints how long AFTER each stt_stop that turn's stt_final arrived.
 *
 * Exists because the owner reports the FIRST phrase appearing promptly and the
 * SECOND taking ~15 seconds. That is either the server's finalize on a recycled
 * stream or the client's delivery, and this probe answers which by removing the
 * browser entirely.
 *
 *   node test/manual/stt-ws-two-turns.mjs [port] [secondsPerTurn]
 */
import fs from 'fs';
import WebSocket from 'ws';

const PORT = process.argv[2] || '3001';
const SECS = Number(process.argv[3] || 4);
const WAV = 'C:\\PROJECTS\\handy-ref\\transcribe.cpp\\samples\\jfk.wav';
const pcm = fs.readFileSync(WAV).subarray(44);       // PCM16 mono 16k
const BYTES_PER_SEC = 16000 * 2;
const CHUNK = 4000 * 2;                              // 0.25s, as the client sends

const CONFIG = { model: 'parakeet-unified-en-0.6b', vadMode: 'auto', language: 'en-US' };

const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/chat`);
ws.on('error', (e) => { console.log('WS ERROR', e.message); process.exit(1); });
ws.on('open', () => ws.send(JSON.stringify({ type: 'stt_start', config: CONFIG })));

const stopAt = [];
const finals = [];
let ready = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

ws.on('message', (data, isBinary) => {
  if (isBinary) return;
  const m = JSON.parse(data.toString());
  if (m.type === 'stt_ready') { if (!ready) { ready = true; run(); } return; }
  if (m.type === 'stt_error') { console.log('stt_error:', m.message); process.exit(1); }
  if (m.type !== 'stt_final') return;

  const idx = finals.length;
  const lag = Date.now() - (stopAt[idx] ?? Date.now());
  finals.push({ lag, text: m.text });
  console.log(`turn ${idx + 1}: FINAL arrived ${lag} ms after its stt_stop -- ${JSON.stringify(String(m.text).slice(0, 60))}`);
});

/** Feed `secs` of speech at realtime pace, starting at a different offset per turn. */
async function feed(secs, offsetSecs) {
  const from = Math.min(offsetSecs * BYTES_PER_SEC, Math.max(0, pcm.length - secs * BYTES_PER_SEC));
  const to = Math.min(from + secs * BYTES_PER_SEC, pcm.length);
  for (let i = from; i < to; i += CHUNK) {
    ws.send(pcm.subarray(i, Math.min(i + CHUNK, to)));
    await sleep(250);
  }
}

async function run() {
  // --- turn 1 -------------------------------------------------------------
  await feed(SECS, 0);
  stopAt.push(Date.now());
  ws.send(JSON.stringify({ type: 'stt_stop' }));
  // The FSM sends these back to back, with no wait between them.
  ws.send(JSON.stringify({ type: 'stt_start', config: CONFIG }));

  // --- turn 2 -------------------------------------------------------------
  await sleep(600);                     // the pause the VAD detected
  await feed(SECS, SECS);
  stopAt.push(Date.now());
  ws.send(JSON.stringify({ type: 'stt_stop' }));

  await sleep(20000);
  console.log('\n=== RESULT ===');
  finals.forEach((f, i) => console.log(`turn ${i + 1}: ${f.lag} ms`));
  if (finals.length < 2) console.log(`MISSING FINALS: only ${finals.length} of 2 arrived`);
  const worst = Math.max(...finals.map((f) => f.lag), 0);
  console.log('VERDICT:', finals.length === 2 && worst < 3000
    ? 'server keeps up on a recycled stream'
    : 'REPRODUCED: the server is late (or silent) on a recycled stream');
  process.exit(0);
}

setTimeout(() => { console.log('TIMEOUT'); process.exit(1); }, 90000);
