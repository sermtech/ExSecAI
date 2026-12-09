/**
 * ACCEPTANCE: the real Smart Turn worker reproduces the reference scores.
 *
 * Spawns the actual Python worker with the actual model and scores the app's
 * own golden fixtures -- the ones generated from Pipecat's real implementation.
 * A DSP port is exactly the kind of thing that looks right and is subtly wrong
 * (off-by-one frame counts, pad direction, filter normalization), and a wrong
 * pipeline does not fail loudly: it just returns confidently wrong numbers.
 * This test is the reason we can trust endpointing at all.
 *
 * TOLERANCE, and why it is not just "loose enough to pass": scores here have two
 * legitimate sources of drift from the fixture values, both measured.
 *   1. onnxruntime version. The app's interpreter runs 1.24.4; the reference
 *      scores were produced on a different build. Identical inputs and
 *      identical features still shift the sigmoid by ~0.003.
 *   2. int16 transport. The fixtures carry float32; the wire (and a real
 *      microphone) carries PCM16, worth up to ~0.006 here.
 * The DSP itself -- the part a port actually gets wrong -- is asserted at the
 * FEATURE level, runtime-independently, in test/turn-worker-golden.test.py
 * (verified at 5.5e-6). This file asserts the end-to-end service instead.
 * A genuinely broken pipeline misses by tenths, not hundredths.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TurnService, SMART_TURN_MODEL_PATH } from '../scripts/dashboard/server/lib/turn-service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(__dirname, '..', 'scripts', 'dashboard', 'client', 'src', 'lib',
  '__fixtures__', 'smart-turn-golden.json');

const SCORE_TOLERANCE = 0.02;   // see the tolerance note above -- runtime + int16, both measured

/** float32 base64 -> PCM16 LE buffer, the shape a microphone actually sends. */
function float32B64ToPcm16(b64) {
  const raw = Buffer.from(b64, 'base64');
  const f32 = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
  const out = Buffer.alloc(f32.length * 2);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    out.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  return out;
}

test('the real worker reproduces the golden Smart Turn scores', async (t) => {
  if (!fs.existsSync(SMART_TURN_MODEL_PATH)) {
    t.skip(`model not present at ${SMART_TURN_MODEL_PATH}`);
    return;
  }
  const golden = JSON.parse(fs.readFileSync(FIXTURES, 'utf8'));
  const svc = new TurnService();

  try {
    await svc.start('python');
  } catch (err) {
    t.skip(`python/onnxruntime unavailable: ${err.message}`);
    return;
  }

  try {
    for (const c of golden.cases) {
      const { p, featMs, inferMs } = await svc.score(float32B64ToPcm16(c.audioB64));
      const diff = Math.abs(p - c.score);
      console.log(`  ${c.name}: p=${p} expected=${c.score} diff=${diff.toFixed(4)} ` +
        `(feat ${featMs}ms + infer ${inferMs}ms)`);
      assert.ok(diff <= SCORE_TOLERANCE,
        `${c.name}: score ${p} differs from golden ${c.score} by ${diff} (> ${SCORE_TOLERANCE})`);
    }
  } finally {
    svc.shutdown();
  }
});

test('a complete sentence is judged finished, and quickly', async (t) => {
  if (!fs.existsSync(SMART_TURN_MODEL_PATH)) { t.skip('model not present'); return; }
  const golden = JSON.parse(fs.readFileSync(FIXTURES, 'utf8'));
  const svc = new TurnService();
  try {
    await svc.start('python');
  } catch (err) {
    t.skip(`python unavailable: ${err.message}`);
    return;
  }

  try {
    // Warm, then measure: this is the latency the user actually feels at a pause.
    const audio = float32B64ToPcm16(golden.cases[0].audioB64);
    await svc.score(audio);
    const t0 = Date.now();
    const { p, featMs, inferMs } = await svc.score(audio);
    const elapsed = Date.now() - t0;
    console.log(`  warm round trip ${elapsed}ms (feat ${featMs} + infer ${inferMs})`);

    assert.ok(p >= 0.6, `a complete sentence should read as finished, got ${p}`);
    assert.ok(elapsed < 1000, `warm end-of-turn check should be well under 1s, took ${elapsed}ms`);
  } finally {
    svc.shutdown();
  }
});
