// AudioWorklet processor for voice input
// Runs in a separate audio thread - captures mic audio and sends chunks to main thread
//
// Messages from main thread:
//   { type: 'set-forwarding', forwarding: boolean }  - toggle audio chunk forwarding
//   { type: 'flush-prebuffer', enableForwarding?: bool } - send ring buffer, optionally enable forwarding atomically
//   { type: 'configure', ringBufferSamples: number }  - resize the ring buffer
//   { type: 'set-wave', enabled: boolean }            - toggle waveform frames (default OFF)
//   { type: 'stop' }                                  - flush remaining audio and stop
//
// Messages to main thread:
//   { type: 'audio', buffer: ArrayBuffer }            - forwarded audio chunk (only when forwarding ON)
//   { type: 'prebuffer', buffer: ArrayBuffer }        - ring buffer contents on flush
//   { type: 'level', level: number }                  - smoothed audio level (always reported)
//   { type: 'wave', buffer: ArrayBuffer }             - newest WAVE_FRAME_SAMPLES samples (only when set-wave ON)

const CHUNK_SIZE = 2400; // ~150ms at 16kHz (smaller chunks improve VAD granularity and latency)
const LEVEL_SMOOTHING = 0.8;
const LEVEL_REPORT_INTERVAL = 3; // Report level every 3 process() calls
const DEFAULT_RING_BUFFER_SAMPLES = 8000; // 500ms at 16kHz
/**
 * Waveform frames are a READ of the ring buffer that already exists, not a
 * second capture path: nothing here changes when they are off, which is the
 * default. 512 samples is one screen's worth of trace for a visualiser; every
 * 6th process() call is ~2x slower than the level report, because a shape is
 * read by the eye at animation rate and not at the rate audio arrives.
 */
const WAVE_FRAME_SAMPLES = 512;
const WAVE_REPORT_INTERVAL = 6;

class AudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    // -- Chunk buffer for forwarded audio (existing behavior) --
    this._buffer = new Float32Array(CHUNK_SIZE);
    this._writePos = 0;

    // -- Always-on ring buffer (circular) --
    this._ringSize = DEFAULT_RING_BUFFER_SAMPLES;
    this._ring = new Float32Array(this._ringSize);
    this._ringHead = 0;    // next write position in the ring
    this._ringFilled = 0;  // how many valid samples are in the ring (up to _ringSize)

    // -- State --
    this._forwarding = false; // default: forwarding OFF (idle mode)
    this._waveEnabled = false; // default: waveform frames OFF (nobody is looking)
    this._smoothedLevel = 0;
    this._processCount = 0;
    this._stopped = false;

    this.port.onmessage = (event) => {
      const msg = event.data;

      if (msg.type === 'stop') {
        this._stopped = true;
        // Send any remaining buffered audio when forwarding was active
        if (this._forwarding && this._writePos > 0) {
          const chunk = this._buffer.slice(0, this._writePos);
          this.port.postMessage(
            { type: 'audio', buffer: chunk.buffer },
            [chunk.buffer]
          );
        }
        this._writePos = 0;
      } else if (msg.type === 'set-forwarding') {
        const wasForwarding = this._forwarding;
        this._forwarding = !!msg.forwarding;
        // If turning off forwarding, discard any partial chunk buffer
        // so we don't send a stale partial chunk later
        if (wasForwarding && !this._forwarding) {
          this._writePos = 0;
        }
      } else if (msg.type === 'flush-prebuffer') {
        this._flushRingBuffer();
        // Atomically enable forwarding if requested (avoids micro-gap
        // between flush and a separate set-forwarding message)
        if (msg.enableForwarding) {
          this._forwarding = true;
        }
      } else if (msg.type === 'set-wave') {
        this._waveEnabled = !!msg.enabled;
      } else if (msg.type === 'configure') {
        if (
          typeof msg.ringBufferSamples === 'number' &&
          msg.ringBufferSamples > 0
        ) {
          this._resizeRingBuffer(msg.ringBufferSamples);
        }
      }
    };
  }

  // Write samples into the ring buffer (always, regardless of forwarding state)
  _writeToRing(samples, offset, count) {
    for (let i = 0; i < count; i++) {
      this._ring[this._ringHead] = samples[offset + i];
      this._ringHead = (this._ringHead + 1) % this._ringSize;
    }
    this._ringFilled = Math.min(this._ringFilled + count, this._ringSize);
  }

  // Read the ring buffer in chronological order (oldest to newest) and send it
  _flushRingBuffer() {
    if (this._ringFilled === 0) {
      // Send an empty buffer so the caller knows the flush completed
      const empty = new Float32Array(0);
      this.port.postMessage(
        { type: 'prebuffer', buffer: empty.buffer },
        [empty.buffer]
      );
      return;
    }

    const out = new Float32Array(this._ringFilled);

    if (this._ringFilled < this._ringSize) {
      // Ring has not wrapped yet -- data starts at index 0
      out.set(this._ring.subarray(0, this._ringFilled));
    } else {
      // Ring is full and has wrapped -- oldest sample is at _ringHead
      const tailLen = this._ringSize - this._ringHead;
      out.set(this._ring.subarray(this._ringHead, this._ringHead + tailLen), 0);
      if (this._ringHead > 0) {
        out.set(this._ring.subarray(0, this._ringHead), tailLen);
      }
    }

    // Clear the ring after flushing
    this._ringHead = 0;
    this._ringFilled = 0;

    this.port.postMessage(
      { type: 'prebuffer', buffer: out.buffer },
      [out.buffer]
    );
  }

  // Read the newest WAVE_FRAME_SAMPLES samples out of the ring, oldest first,
  // and post them. A COPY is unavoidable (the ring keeps being written) but the
  // copy is TRANSFERRED, so the frame crosses the thread boundary without a
  // second one. Nothing is posted until the ring holds a full frame: a partial
  // window padded with zeros would draw a wave that dies at one end, and the
  // first frames after a prebuffer flush (which empties the ring) are exactly
  // that case.
  _postWaveFrame() {
    // _ringFilled can never exceed _ringSize, so a ring configured smaller than
    // a frame simply never reports -- no separate size check is needed.
    if (this._ringFilled < WAVE_FRAME_SAMPLES) return;

    const out = new Float32Array(WAVE_FRAME_SAMPLES);
    // _ringHead is where the NEXT sample goes, so the frame starts that many
    // samples behind it, wrapping backwards through the start of the ring.
    const start =
      (this._ringHead - WAVE_FRAME_SAMPLES + this._ringSize) % this._ringSize;
    const tailLen = Math.min(WAVE_FRAME_SAMPLES, this._ringSize - start);
    out.set(this._ring.subarray(start, start + tailLen), 0);
    if (tailLen < WAVE_FRAME_SAMPLES) {
      out.set(this._ring.subarray(0, WAVE_FRAME_SAMPLES - tailLen), tailLen);
    }

    this.port.postMessage({ type: 'wave', buffer: out.buffer }, [out.buffer]);
  }

  // Resize the ring buffer, discarding current contents
  _resizeRingBuffer(newSize) {
    this._ringSize = newSize;
    this._ring = new Float32Array(newSize);
    this._ringHead = 0;
    this._ringFilled = 0;
  }

  process(inputs) {
    if (this._stopped) return false;

    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) return true;

    const channelData = input[0]; // Mono channel

    // -- Always: calculate RMS level for visualization --
    let sumSquares = 0;
    for (let i = 0; i < channelData.length; i++) {
      sumSquares += channelData[i] * channelData[i];
    }
    const rms = Math.sqrt(sumSquares / channelData.length);
    this._smoothedLevel =
      this._smoothedLevel * LEVEL_SMOOTHING + rms * (1 - LEVEL_SMOOTHING);

    // Report level periodically (always, even when not forwarding)
    this._processCount++;
    if (this._processCount % LEVEL_REPORT_INTERVAL === 0) {
      this.port.postMessage({
        type: 'level',
        level: Math.min(1, this._smoothedLevel * 10),
      });
    }

    // -- Always: write incoming audio into the ring buffer --
    this._writeToRing(channelData, 0, channelData.length);

    // Waveform frames, only when someone asked for them. AFTER the ring write,
    // so a frame includes the audio of the call that emitted it.
    if (this._waveEnabled && this._processCount % WAVE_REPORT_INTERVAL === 0) {
      this._postWaveFrame();
    }

    // -- Only when forwarding: buffer audio and send in chunks --
    if (this._forwarding) {
      let srcOffset = 0;
      while (srcOffset < channelData.length) {
        const spaceLeft = CHUNK_SIZE - this._writePos;
        const toCopy = Math.min(spaceLeft, channelData.length - srcOffset);
        this._buffer.set(
          channelData.subarray(srcOffset, srcOffset + toCopy),
          this._writePos
        );
        this._writePos += toCopy;
        srcOffset += toCopy;

        if (this._writePos >= CHUNK_SIZE) {
          // Send full chunk -- must copy since buffer is reused
          const chunk = this._buffer.slice();
          this.port.postMessage(
            { type: 'audio', buffer: chunk.buffer },
            [chunk.buffer]
          );
          this._writePos = 0;
        }
      }
    }

    return true;
  }
}

registerProcessor('audio-processor', AudioProcessor);
