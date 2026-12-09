/**
 * Collect a stream of PCM16 chunks into one WAV file: the one-shot `synthesize`
 * for an engine that only streams (layer L2).
 */

/**
 * @param {AsyncIterable<{ audio: Uint8Array, sampleRate: number }>} stream
 * @returns {Promise<{ audio: Buffer, sampleRate: number, duration_ms: number }>}
 */
export async function collectToWav(stream) {
  const parts = [];
  let sampleRate = 0;
  for await (const c of stream) {
    sampleRate = c.sampleRate;
    parts.push(Buffer.from(c.audio.buffer, c.audio.byteOffset, c.audio.byteLength));
  }
  if (!sampleRate) throw new Error('collectToWav: the stream produced no audio');
  const pcm = Buffer.concat(parts);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return { audio: Buffer.concat([h, pcm]), sampleRate, duration_ms: Math.round((pcm.length / 2 / sampleRate) * 1000) };
}
