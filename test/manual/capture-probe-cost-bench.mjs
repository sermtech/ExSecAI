/**
 * How long does measuring a long segment actually take, and does it fit?
 *
 * `probeDurationMs` MUST full-decode: a live MediaRecorder webm is
 * non-seekable, so its header reports duration `N/A`. That decode is bounded by
 * `PROBE_TIMEOUT_MS` (30 s in capture-media.js), and a probe that times out
 * fails the measure -- silently, once per tick, forever, while the record says
 * the recording will heal itself.
 *
 * TWO NUMBERS IN THIS REPO'S HISTORY WERE WRONG ABOUT THIS, in the same
 * direction, for the same reason: they were measured on an idle machine or on a
 * synthetic tone. A 24 kbps sine decoded at 1442x realtime and that figure went
 * into three files; real speech at 48 kHz does about 300x. Separately,
 * transcription measured 2.90-3.37x realtime idle and 1.40-1.45x through the
 * real pipeline while the box did ordinary work -- roughly a 2x penalty. So the
 * question this answers is not "how fast is ffmpeg" but "how much of the 30 s
 * budget is left on a machine that is doing something else".
 *
 * Run it against a COPY. It only reads, but the rule in this repo is that
 * nothing under test touches D:\ExSecAI-Data.
 *
 *   node --import tsx/esm test/manual/capture-probe-cost-bench.mjs <file.webm> [fromMs]
 */
import { probeDurationMs } from '../../scripts/dashboard/server/lib/capture-media.js';
import fs from 'fs';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error('usage: capture-probe-cost-bench.mjs <file.webm> [fromMs]');
  process.exit(1);
}
/** The heal case: the owner's damaged record had been measured to here, so the
 *  heal decodes everything after it in one shot. */
const HEAL_FROM_MS = Number(process.argv[3] ?? 220_130);
const PROBE_TIMEOUT_MS = 30_000;      // mirrors capture-media.js

const bytes = fs.statSync(file).size;
console.log(`file: ${file}`);
console.log(`bytes: ${bytes.toLocaleString()}\n`);

async function timed(label, fn) {
  const t0 = process.hrtime.bigint();
  let out;
  let err = null;
  try {
    out = await fn();
  } catch (e) {
    err = e;
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const pct = ((ms / PROBE_TIMEOUT_MS) * 100).toFixed(1);
  console.log(`${label.padEnd(34)} ${ms.toFixed(0).padStart(7)} ms  `
    + `(${pct}% of the ${PROBE_TIMEOUT_MS / 1000}s budget)  ${err ? `THREW: ${err.message}` : `-> ${out} ms`}`);
  return { ms, out, err };
}

const full = await timed('full decode (fromMs 0)', () => probeDurationMs(file));
const heal = await timed(`heal probe (fromMs ${HEAL_FROM_MS})`,
  () => probeDurationMs(file, { fromMs: HEAL_FROM_MS }));

// What an ordinary tick costs on a segment that is being measured continuously:
// only the newest audio is decoded, and the answer is exact rather than
// approximate -- a full decode and a seek to the same point agree.
const near = full.out ? Math.max(0, full.out - 60_000) : 0;
const inc = await timed(`incremental (last 60s only)`,
  () => probeDurationMs(file, { fromMs: near }));

console.log('');
if (full.out && heal.out) {
  console.log(`agreement: full ${full.out} ms vs heal ${heal.out} ms `
    + `(${full.out === heal.out ? 'IDENTICAL' : `differ by ${Math.abs(full.out - heal.out)} ms`})`);
}
if (full.out) {
  console.log(`decode rate: ${(full.out / full.ms).toFixed(0)}x realtime`);
  const budgetAudioMs = full.out * (PROBE_TIMEOUT_MS / heal.ms);
  console.log(`at this rate the ${PROBE_TIMEOUT_MS / 1000}s budget covers about `
    + `${(budgetAudioMs / 3_600_000).toFixed(1)} hours of unmeasured tail`);
}
console.log(`\nheadroom on the heal probe: `
  + `${((1 - heal.ms / PROBE_TIMEOUT_MS) * 100).toFixed(0)}% of the budget unused`);
