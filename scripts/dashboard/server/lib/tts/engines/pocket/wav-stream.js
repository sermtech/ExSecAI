/**
 * Streaming WAV decoder for pocket-tts.exe's `/tts` response (layer L3, pure).
 *
 * The server streams a RIFF/WAVE file whose size fields are unknown while it is
 * generating; bytes arrive in network-sized pieces that can split the header, a
 * chunk id or a sample anywhere. Pocket 3.3.0 sends 16-bit PCM mono (measured
 * 2026-10-30, `spikes/pocket-tts/phase0.py` F4); any other format is refused by
 * name rather than guessed at.
 */

/**
 * @returns {{ push: (bytes: Uint8Array) => Int16Array[], end: () => void, readonly sampleRate: number }}
 */
export function createWavDecoder() {
  /** @type {Buffer} header bytes until `data` is found, then a carried odd byte */
  let buf = Buffer.alloc(0);
  let inData = false;
  let sampleRate = 0;

  function parseHeader() {
    if (buf.length < 12) return;
    if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') {
      throw new Error(`pocket /tts response is not a WAV stream (starts ${JSON.stringify(buf.toString('latin1', 0, 16))})`);
    }
    let pos = 12;
    while (pos + 8 <= buf.length) {
      const id = buf.toString('latin1', pos, pos + 4);
      const size = buf.readUInt32LE(pos + 4);
      if (id === 'data') {
        if (!sampleRate) throw new Error('pocket WAV stream: data chunk before fmt chunk');
        buf = buf.subarray(pos + 8);
        inData = true;
        return;
      }
      if (pos + 8 + size > buf.length) return; // this chunk is not complete yet
      if (id === 'fmt ') {
        const tag = buf.readUInt16LE(pos + 8);
        const channels = buf.readUInt16LE(pos + 10);
        const bits = buf.readUInt16LE(pos + 22);
        if (tag !== 1 || bits !== 16 || channels !== 1) {
          throw new Error(`pocket WAV stream: format ${tag}, ${bits} bits, ${channels} channel(s); expected 16-bit PCM mono`);
        }
        sampleRate = buf.readUInt32LE(pos + 12);
      }
      pos += 8 + size + (size % 2); // RIFF chunks are word aligned
    }
  }

  return {
    get sampleRate() { return sampleRate; },
    push(bytes) {
      buf = buf.length ? Buffer.concat([buf, bytes]) : Buffer.from(bytes);
      if (!inData) {
        parseHeader();
        if (!inData) return [];
      }
      const whole = buf.length - (buf.length % 2);
      if (whole === 0) return [];
      // Copy into a fresh, aligned buffer: an Int16Array view needs an even offset.
      const samples = new Int16Array(whole / 2);
      Buffer.from(samples.buffer).set(buf.subarray(0, whole));
      buf = buf.subarray(whole);
      return [samples];
    },
    end() {
      if (!inData) throw new Error('pocket WAV stream ended before its header was complete');
    },
  };
}
