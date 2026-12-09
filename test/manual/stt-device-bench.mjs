/**
 * Live-STT compute bench: drive stt-worker.py directly on one backend and
 * measure what the input.sttDevice setting trades away.
 *
 * Usage: node test/manual/stt-device-bench.mjs <cpu|auto> <pcm16-16k-mono.raw>
 *
 * Speaks the worker's own stdin/stdout protocol (the same one stt-service.js
 * drives): init parakeet, then stream_feed 250 ms PCM chunks PACED IN REAL
 * TIME -- the live path coalesces to ~250 ms (STREAM_FEED_SAMPLES) -- then
 * stream_finalize. Reports the device the worker actually loaded on, the
 * partial count, first-partial latency from first feed, and the finalize cost.
 *
 * It never touches the dashboard's own worker or any data root: it spawns its
 * own python child and kills it on exit.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = process.argv[2];
const pcmPath = process.argv[3];
if (!backend || !pcmPath) {
  console.error('usage: node test/manual/stt-device-bench.mjs <cpu|auto|vulkan> <pcm16-16k-mono.raw>');
  process.exit(2);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(__dirname, '..', '..', 'scripts', 'dashboard', 'server', 'lib', 'stt-worker.py');
const pcm = fs.readFileSync(pcmPath);
const SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = SAMPLE_RATE / 4; // 250 ms, the live coalesce size
const CHUNK_BYTES = CHUNK_SAMPLES * 2;

const proc = spawn('python', ['-X', 'utf8', WORKER], {
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
  env: { ...process.env, PYTHONIOENCODING: 'utf-8', STT_BACKEND: backend },
});
proc.stderr.on('data', (d) => {
  const s = d.toString().trim();
  if (s) console.error(`[worker] ${s}`);
});

const rl = createInterface({ input: proc.stdout });
const waiters = [];
const partials = [];
let firstFeedAt = 0;
let finalMsg = null;
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === 'partial') {
    partials.push({ at: Date.now(), committed: msg.committed || '', tentative: msg.tentative || '' });
    return;
  }
  if (msg.type === 'final') { finalMsg = msg; }
  const w = waiters.shift();
  if (w) w(msg);
});
const nextMsg = () => new Promise((r) => waiters.push(r));
const send = (obj) => proc.stdin.write(JSON.stringify(obj) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const started = await nextMsg();
if (started.status !== 'started') { console.error('bad start:', started); process.exit(1); }

const t0 = Date.now();
send({ cmd: 'init', model: 'parakeet-unified-en-0.6b' });
const ready = await nextMsg();
if (ready.status !== 'ready') { console.error('init failed:', ready); process.exit(1); }
console.log(`[bench] backend=${backend} loaded on ${ready.device} in ${Date.now() - t0}ms (streaming=${ready.streaming})`);

firstFeedAt = Date.now();
for (let off = 0; off < pcm.length; off += CHUNK_BYTES) {
  const chunk = pcm.subarray(off, Math.min(off + CHUNK_BYTES, pcm.length));
  send({ cmd: 'stream_feed', id: 's1', audio: chunk.toString('base64'), samples: chunk.length / 2 });
  await sleep(250); // real-time pacing: the microphone cannot feed faster
}
const finalizeAt = Date.now();
send({ cmd: 'stream_finalize', id: 's1' });
// Drain until the final arrives (partials do not resolve waiters' predicate here
// because partials never reach nextMsg -- they are captured above).
while (!finalMsg) await nextMsg();
const doneAt = Date.now();

const audioMs = Math.round((pcm.length / 2 / SAMPLE_RATE) * 1000);
const firstPartialMs = partials.length ? partials[0].at - firstFeedAt : null;
console.log(`[bench] audio=${audioMs}ms fed in ${finalizeAt - firstFeedAt}ms (paced)`);
console.log(`[bench] partials=${partials.length} firstPartial=${firstPartialMs}ms afterFirstFeed`);
console.log(`[bench] finalize=${doneAt - finalizeAt}ms (worker-reported ${finalMsg.duration_ms ?? 'n/a'}ms)`);
console.log(`[bench] final text: ${JSON.stringify((finalMsg.text || '').slice(0, 200))}`);
send({ cmd: 'shutdown' });
setTimeout(() => { try { proc.kill(); } catch { /* gone */ } }, 1500).unref();
