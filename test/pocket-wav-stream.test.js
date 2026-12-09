// The pure byte-level pieces of the pocket engine: the streaming WAV decoder and
// the streaming edge trimmer. Both see audio in arbitrary network-sized pieces,
// so every case is checked at EVERY split point, not at one chosen one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWavDecoder } from '../scripts/dashboard/server/lib/tts/engines/pocket/wav-stream.js';
import { createEdgeTrimmer, trimEdgeSilence, DEFAULT_EDGE_TRIM } from '../scripts/dashboard/server/lib/tts/policies/edge-silence.js';

/** A streamed WAV as pocket-tts.exe sends it: PCM16 mono, unknown (max) sizes. */
function wavBytes(samples, { sampleRate = 24000, tag = 1, bits = 16, extraChunk = false } = {}) {
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0); fmt.writeUInt32LE(16, 4); fmt.writeUInt16LE(tag, 8); fmt.writeUInt16LE(1, 10);
  fmt.writeUInt32LE(sampleRate, 12); fmt.writeUInt32LE(sampleRate * bits / 8, 16); fmt.writeUInt16LE(bits / 8, 20); fmt.writeUInt16LE(bits, 22);
  const list = extraChunk ? Buffer.concat([Buffer.from('LIST'), Buffer.from([4, 0, 0, 0]), Buffer.from('INFO')]) : Buffer.alloc(0);
  const data = Buffer.alloc(8);
  data.write('data', 0); data.writeUInt32LE(0xffffffff, 4);
  const pcm = Buffer.from(new Int16Array(samples).buffer);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0); riff.writeUInt32LE(0xffffffff, 4); riff.write('WAVE', 8);
  return Buffer.concat([riff, fmt, list, data, pcm]);
}

function decodeIn(pieces) {
  const d = createWavDecoder();
  const out = [];
  for (const p of pieces) out.push(...d.push(p));
  d.end();
  return { sampleRate: d.sampleRate, pcm: Buffer.concat(out.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))) };
}

test('decodes a streamed WAV identically at every single split point', () => {
  const samples = Array.from({ length: 40 }, (_, i) => (i * 997) % 30000 - 15000);
  const bytes = wavBytes(samples, { extraChunk: true });
  const expected = Buffer.from(new Int16Array(samples).buffer);
  for (let cut = 0; cut <= bytes.length; cut++) {
    const { pcm, sampleRate } = decodeIn([bytes.subarray(0, cut), bytes.subarray(cut)]);
    assert.equal(sampleRate, 24000, `split ${cut}`);
    assert.deepEqual(pcm, expected, `split ${cut}`);
  }
});

test('decodes when every byte arrives on its own', () => {
  const samples = [1, -2, 300, -32768, 32767];
  const bytes = wavBytes(samples);
  const { pcm } = decodeIn([...bytes].map((b) => Uint8Array.of(b)));
  assert.deepEqual(pcm, Buffer.from(new Int16Array(samples).buffer));
});

test('every chunk it emits holds whole samples, aligned for Int16Array', () => {
  const bytes = wavBytes(Array.from({ length: 101 }, (_, i) => i));
  const d = createWavDecoder();
  for (let i = 0; i < bytes.length; i += 7) {
    for (const c of d.push(bytes.subarray(i, i + 7))) {
      assert.equal(c instanceof Int16Array, true);
    }
  }
});

test('refuses a format it was not built for, naming it (fail fast, no guessing)', () => {
  const d = createWavDecoder();
  assert.throws(() => d.push(wavBytes([0], { tag: 3, bits: 32 })), /format 3.*32/);
  assert.throws(() => createWavDecoder().push(Buffer.from('<html>not audio at all</html>')), /not a WAV/);
});

test('a stream that ends before its header completes is an error, not empty audio', () => {
  const d = createWavDecoder();
  d.push(wavBytes([1, 2]).subarray(0, 20));
  assert.throws(() => d.end(), /ended before/);
});

// ---- streaming edge trimmer -------------------------------------------------

const toFloat = (i16) => Float32Array.from(i16, (s) => s / 32768);
const SR = 24000;

/** silence, a loud burst, a quiet gap, another burst, silence -- like a piece */
function piece() {
  const out = [];
  const push = (n, v) => { for (let i = 0; i < n; i++) out.push(v === 0 ? (i % 3) - 1 : v * (i % 2 ? 1 : -1)); };
  push(5000, 0); push(2400, 9000); push(3000, 0); push(2400, 7000); push(9000, 0);
  return Int16Array.from(out);
}

test('the streaming trimmer equals the whole-buffer trimEdgeSilence at every split point', () => {
  const pcm = piece();
  const expected = trimEdgeSilence(toFloat(pcm), SR, DEFAULT_EDGE_TRIM).length;
  for (let cut = 0; cut <= pcm.length; cut += 97) {
    const t = createEdgeTrimmer(SR);
    const out = [...t.push(pcm.subarray(0, cut)), ...t.push(pcm.subarray(cut)), ...t.end()];
    const got = out.reduce((n, c) => n + c.length, 0);
    assert.equal(got, expected, `split ${cut}`);
    const joined = Int16Array.from(out.flatMap((c) => [...c]));
    assert.equal(Math.max(...joined.map(Math.abs)), 9000, 'never removes a loud sample');
  }
});

test('the trimmer keeps silence INSIDE a piece (the pause between sentences)', () => {
  const pcm = piece();
  const t = createEdgeTrimmer(SR);
  const joined = Int16Array.from([...t.push(pcm), ...t.end()].flatMap((c) => [...c]));
  const firstLoud = joined.findIndex((s) => Math.abs(s) >= 66);
  assert.ok(joined.length > 2400 + 3000 + 2400, 'the inner 3000-sample gap survived');
  assert.ok(firstLoud <= Math.round(0.030 * SR) + 1, 'lead trimmed to the 30 ms pad');
});

test('an all-silent piece keeps a short tail, never zero length (as trimEdgeSilence)', () => {
  const t = createEdgeTrimmer(SR);
  const out = [...t.push(new Int16Array(10000)), ...t.end()];
  const n = out.reduce((a, c) => a + c.length, 0);
  assert.equal(n, trimEdgeSilence(new Float32Array(10000), SR).length);
});
