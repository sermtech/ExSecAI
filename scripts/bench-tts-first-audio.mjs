/**
 * Kokoro time-to-first-audio: OLD splitter (segmentTextForTts maxChars 200) vs
 * NEW splitter (segmentForSpeech), real TTSService, pool size 1, fp32.
 *
 * Run: EXSECAI_DATA_DIR=$(mktemp -d) node scripts/bench-tts-first-audio.mjs
 * Protocol: start once, 3 warm-ups discarded, 10 timed iterations per
 * reply x arm, interleaved (A-old, A-new, B-old, B-new, C-old, C-new, repeat).
 * first audio = synthesizeStream() call on segment 1 -> its first chunk.
 * total = first synthesizeStream() call -> last chunk of the last segment
 * (segments synthesized one after another, as the handler does).
 */
import { performance } from 'node:perf_hooks';
import { TTSService } from './dashboard/server/lib/tts-service.js';
import { segmentTextForTts, segmentForSpeech } from './dashboard/server/lib/tts-segmentation.js';
import { normalizeTextForTts } from './dashboard/server/lib/tts-text-normalizer.js';

const RUNS = 10;
const WARMUP = 3;
const OPTS = { voice: 'af_heart', speed: 1 };

const REPLIES = {
  A: 'Sure. I checked your calendar and you have three meetings tomorrow, the first one at nine with the finance team, then lunch with Maria at noon.',
  B: 'I went through the last ten emails in your work inbox and the two that actually need you today are the contract renewal from Dana, which wants a signature before Friday, and the board packet from Luis. Everything else is newsletters.',
  C: 'Let me look that up in your Google Tasks list for this week and cross check it against the calendar before I answer.',
};
const SPLITTERS = {
  old: (t) => segmentTextForTts(t, { maxChars: 200, maxSegments: Infinity }),
  new: (t) => segmentForSpeech(t),
};

const words = (s) => s.trim().split(/\s+/).length;
const sorted = (xs) => [...xs].sort((a, b) => a - b);
const p50 = (xs) => { const s = sorted(xs); return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2; };
const f = (n) => n.toFixed(0);

async function runOnce(svc, segments) {
  const t0 = performance.now();
  let first = NaN;
  for (let i = 0; i < segments.length; i++) {
    const ts = performance.now();
    let got = false;
    for await (const _chunk of svc.synthesizeStream(segments[i], OPTS)) {
      if (i === 0 && !got) first = performance.now() - ts;
      got = true;
    }
    if (!got) throw new Error(`segment ${i} yielded no chunks`);
  }
  return { first, total: performance.now() - t0 };
}

async function main() {
  const svc = new TTSService();
  const tc = performance.now();
  await svc.start('af_heart', { poolSize: 1, dtype: 'fp32' });
  const coldMs = performance.now() - tc;
  const pid = svc._workers[0].worker.pid;
  console.log(`cold start ms: ${f(coldMs)}  pool=${svc._workers.length} dtype=${svc._dtype} worker pid=${pid}`);

  const plan = {};
  for (const [k, text] of Object.entries(REPLIES)) {
    const norm = normalizeTextForTts(text);
    for (const [arm, split] of Object.entries(SPLITTERS)) {
      const segs = split(norm);
      plan[`${k}-${arm}`] = { key: k, arm, segs, first: [], total: [] };
      console.log(`${k}-${arm}: ${segs.length} segments; first = "${segs[0]}" (${words(segs[0])} words)`);
    }
  }

  try {
    for (let i = 0; i < WARMUP; i++) await runOnce(svc, plan['A-new'].segs);
    for (let i = 0; i < RUNS; i++) {
      for (const k of Object.keys(REPLIES)) {
        for (const arm of ['old', 'new']) {
          const e = plan[`${k}-${arm}`];
          const r = await runOnce(svc, e.segs);
          e.first.push(r.first);
          e.total.push(r.total);
        }
      }
    }
  } finally {
    svc.shutdown();
  }

  console.log('');
  console.log('reply arm  segs first_words | first_audio_ms p50  min  max | total_ms p50');
  for (const e of Object.values(plan)) {
    console.log(`${e.key}     ${e.arm.padEnd(4)} ${String(e.segs.length).padStart(4)} ${String(words(e.segs[0])).padStart(11)} | `
      + `${f(p50(e.first)).padStart(18)} ${f(Math.min(...e.first)).padStart(4)} ${f(Math.max(...e.first)).padStart(4)} | ${f(p50(e.total)).padStart(11)}`);
  }

  await new Promise((r) => setTimeout(r, 1000));
  let alive;
  try { process.kill(pid, 0); alive = true; } catch { alive = false; }
  console.log(`worker pid ${pid} alive after shutdown: ${alive}`);
  process.exit(alive ? 1 : 0);
}

main().catch((e) => { console.error('FAILED:', e.stack || e); process.exit(1); });
