import { describe, it, expect } from 'vitest';
import { pcm16ToFloat32, resampleLinear, drainSampleQueue } from './pcm';

function pcm16(...samples: number[]): ArrayBuffer {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  samples.forEach((s, i) => view.setInt16(i * 2, s, true));
  return buf;
}

describe('pcm16ToFloat32', () => {
  it('decodes LE PCM16 into [-1,1] floats', () => {
    const f = pcm16ToFloat32(pcm16(0, 16384, -16384, 32767, -32768));
    expect(f.length).toBe(5);
    expect(f[0]).toBeCloseTo(0, 6);
    expect(f[1]).toBeCloseTo(0.5, 4);
    expect(f[2]).toBeCloseTo(-0.5, 4);
    expect(f[3]).toBeCloseTo(0.99997, 4);
    expect(f[4]).toBeCloseTo(-1, 6);
  });

  it('does NOT detach the source buffer (multiple consumers can read it)', () => {
    const buf = pcm16(100, 200, 300);
    pcm16ToFloat32(buf);
    // If the buffer had been transferred/detached, byteLength would be 0.
    expect(buf.byteLength).toBe(6);
    const again = pcm16ToFloat32(buf);
    expect(again.length).toBe(3);
  });
});

describe('resampleLinear', () => {
  it('returns the same array when rates match (no work)', () => {
    const input = new Float32Array([0, 1, 0, -1]);
    expect(resampleLinear(input, 24000, 24000)).toBe(input);
  });

  it('doubles length going 24k -> 48k and keeps endpoints', () => {
    const input = new Float32Array([0, 1]);
    const out = resampleLinear(input, 24000, 48000);
    expect(out.length).toBe(4);
    expect(out[0]).toBeCloseTo(0, 6);
    expect(out[out.length - 1]).toBeCloseTo(1, 6);
  });

  it('fails fast on invalid rates', () => {
    expect(() => resampleLinear(new Float32Array([1]), 0, 48000)).toThrow();
  });
});

describe('drainSampleQueue (mirror of the playback worklet)', () => {
  it('drains across chunk boundaries in order', () => {
    const queue = [new Float32Array([1, 2, 3]), new Float32Array([4, 5])];
    const r = drainSampleQueue(queue, 0, 4);
    expect(Array.from(r.output)).toEqual([1, 2, 3, 4]);
    expect(r.producedAudio).toBe(true);
    expect(r.readOffset).toBe(1); // one sample (5) left in the second chunk
    expect(queue.length).toBe(1);
  });

  it('fills the remainder with silence on underrun (self-healing, never a dropped chunk)', () => {
    const queue = [new Float32Array([9, 9])];
    const r = drainSampleQueue(queue, 0, 5);
    expect(Array.from(r.output)).toEqual([9, 9, 0, 0, 0]);
    expect(r.producedAudio).toBe(true);
    expect(queue.length).toBe(0);
  });

  it('outputs pure silence when the queue is empty (idle)', () => {
    const queue: Float32Array[] = [];
    const r = drainSampleQueue(queue, 0, 3);
    expect(Array.from(r.output)).toEqual([0, 0, 0]);
    expect(r.producedAudio).toBe(false);
  });
});
