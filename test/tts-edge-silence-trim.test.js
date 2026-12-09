/**
 * Edge-silence trim on the STREAMING TTS path (2026-10-09). Kokoro bakes ~270 ms
 * of leading and ~430 ms of trailing near-silence into every piece (measured), so
 * live speech had ~0.7 s of dead air at every join. trimEdgeSilence drops only
 * the near-silent run before the first loud sample and after the last loud one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  trimEdgeSilence, DEFAULT_EDGE_TRIM, streamSentences, forgetCancellation,
} from '../scripts/dashboard/server/lib/tts-sentence-stream.js';

const SR = 24000;
const ms = (n) => Math.round((n * SR) / 1000);

/** lead zeros, loud body, trail zeros (with a tiny noise floor below threshold). */
function buffer({ leadMs, bodyMs, trailMs, noise = 0.0001, loud = 0.3 }) {
  const a = new Float32Array(ms(leadMs) + ms(bodyMs) + ms(trailMs));
  for (let i = 0; i < a.length; i++) a[i] = (i % 2 ? 1 : -1) * noise;
  for (let i = ms(leadMs); i < ms(leadMs) + ms(bodyMs); i++) a[i] = loud * (i % 2 ? 1 : -1);
  return a;
}

const OPTS = { threshold: 0.002, keepLeadMs: 30, keepTrailMs: 150 };

test('trims leading and trailing silence down to the pads', () => {
  const src = buffer({ leadMs: 270, bodyMs: 500, trailMs: 430 });
  const out = trimEdgeSilence(src, SR, OPTS);
  assert.equal(out.length, ms(30) + ms(500) + ms(150));
  // the loud body is intact and starts exactly keepLead after the start
  assert.equal(out[ms(30)], src[ms(270)]);
});

test('silence shorter than the pads is left alone', () => {
  const src = buffer({ leadMs: 10, bodyMs: 100, trailMs: 40 });
  assert.equal(trimEdgeSilence(src, SR, OPTS).length, src.length);
});

test('sample-rate math: the same ms of pad is a different sample count at 16 kHz', () => {
  const sr = 16000;
  const src = new Float32Array(sr); // 1 s silence
  src[8000] = 0.5;                  // one loud sample at 500 ms
  const out = trimEdgeSilence(src, sr, OPTS);
  assert.equal(out.length, Math.round(0.03 * sr) + 1 + Math.round(0.15 * sr));
});

test('a sample exactly at the threshold is loud and is kept', () => {
  const src = new Float32Array(ms(500));
  src[ms(300)] = 0.002;
  const out = trimEdgeSilence(src, SR, OPTS);
  assert.ok(out.includes(Math.fround(0.002)));
});

test('negative loud samples count (absolute value)', () => {
  const src = new Float32Array(ms(500));
  src[ms(100)] = -0.4;
  assert.ok(trimEdgeSilence(src, SR, OPTS).includes(Math.fround(-0.4)));
});

test('an all-silent chunk is not emptied: it keeps a short non-zero pad', () => {
  const out = trimEdgeSilence(new Float32Array(ms(700)), SR, OPTS);
  assert.ok(out.length > 0);
  assert.equal(out.length, ms(150));
});

test('an empty chunk stays empty and does not throw', () => {
  assert.equal(trimEdgeSilence(new Float32Array(0), SR, OPTS).length, 0);
});

test('PROPERTY: no sample at or above the threshold is ever removed (random buffers)', () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  for (let n = 0; n < 300; n++) {
    const len = 1 + Math.floor(rnd() * 20000);
    const a = new Float32Array(len);
    const density = rnd() < 0.3 ? 0.0005 : rnd();   // sparse loud samples some of the time
    for (let i = 0; i < len; i++) {
      const loud = rnd() < density;
      a[i] = (loud ? 0.002 + rnd() * 0.5 : rnd() * 0.0019) * (rnd() < 0.5 ? -1 : 1);
    }
    const out = trimEdgeSilence(a, SR, OPTS);
    const loudIn = Array.from(a).filter((v) => Math.abs(v) >= OPTS.threshold);
    const loudOut = Array.from(out).filter((v) => Math.abs(v) >= OPTS.threshold);
    assert.deepEqual(loudOut, loudIn, `buffer ${n}: loud samples changed`);
    assert.ok(out.length <= a.length);
    assert.ok(out.length > 0);
  }
});

test('refuses bad parameters (fail fast)', () => {
  const a = new Float32Array(10);
  assert.throws(() => trimEdgeSilence(a, 0, OPTS), /sampleRate/);
  assert.throws(() => trimEdgeSilence(a, SR, { ...OPTS, threshold: 0 }), /threshold/);
  assert.throws(() => trimEdgeSilence(a, SR, { ...OPTS, keepLeadMs: -1 }), /keepLeadMs/);
});

test('defaults are the measured ones', () => {
  assert.deepEqual(DEFAULT_EDGE_TRIM, { threshold: 0.002, keepLeadMs: 30, keepTrailMs: 150 });
});

test('streamSentences trims each emitted chunk, and trim:null disables it', async () => {
  const padded = buffer({ leadMs: 270, bodyMs: 200, trailMs: 430 });
  const generate = async () => ({ audio: padded, sampling_rate: SR });
  const got = [];
  await streamSentences({ id: 9001, text: 'One. Two.', generate, emit: (c) => got.push(c) });
  assert.equal(got.length, 2);
  for (const c of got) assert.equal(c.audio.length, ms(30) + ms(200) + ms(150));
  const raw = [];
  await streamSentences({ id: 9002, text: 'One.', generate, emit: (c) => raw.push(c), trim: null });
  assert.equal(raw[0].audio.length, padded.length);
  forgetCancellation(9001); forgetCancellation(9002);
});
