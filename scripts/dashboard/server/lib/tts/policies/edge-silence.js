// Moved verbatim from tts-sentence-stream.js (2026-10-30): pocket carries the same
// edge silence kokoro does (measured 180-228 ms lead, 303-440 ms tail), so both
// engines trim with this one function. Layer L2: imports nothing.

/**
 * Edge-silence trim defaults, chosen by MEASUREMENT (2026-10-09, kokoro fp32,
 * bm_george and af_heart at speed 1.0 and 1.3, 40 sentence pieces): the noise
 * floor in a piece's lead and tail is ~1e-4 peak, speech onset goes
 * 0.0003 -> 0.006 -> 0.24 inside 20 ms, and a piece carries a median ~270 ms of
 * lead and ~430 ms of tail below 0.002. The threshold sits 20x above the noise
 * floor and ~100x below speech, so it can only ever name silence. The pads keep
 * a breath of lead and a natural 150 ms pause between sentences.
 */
export const DEFAULT_EDGE_TRIM = Object.freeze({ threshold: 0.002, keepLeadMs: 30, keepTrailMs: 150 });

/**
 * Drop the near-silent run before the first loud sample and after the last loud
 * sample, keeping keepLeadMs before and keepTrailMs after. A sample whose
 * absolute value is >= threshold is never removed, by construction: the kept
 * range always spans [first loud, last loud]. Silence INSIDE the chunk is not
 * touched. An all-silent chunk keeps keepTrailMs of silence (never zero length,
 * which the playback path should not have to handle); an empty chunk stays empty.
 * Returns a view (subarray) of the input, not a copy.
 * @param {Float32Array} samples
 * @param {number} sampleRate
 * @param {{threshold: number, keepLeadMs: number, keepTrailMs: number}} [opts]
 * @returns {Float32Array}
 */
export function trimEdgeSilence(samples, sampleRate, opts = DEFAULT_EDGE_TRIM) {
  const { threshold, keepLeadMs, keepTrailMs } = opts;
  if (!(sampleRate > 0)) throw new Error(`trimEdgeSilence: sampleRate must be > 0, got ${sampleRate}`);
  if (!(threshold > 0)) throw new Error(`trimEdgeSilence: threshold must be > 0, got ${threshold}`);
  if (!(keepLeadMs >= 0)) throw new Error(`trimEdgeSilence: keepLeadMs must be >= 0, got ${keepLeadMs}`);
  if (!(keepTrailMs >= 0)) throw new Error(`trimEdgeSilence: keepTrailMs must be >= 0, got ${keepTrailMs}`);
  const n = samples.length;
  if (n === 0) return samples;
  const lead = Math.round((keepLeadMs * sampleRate) / 1000);
  const trail = Math.round((keepTrailMs * sampleRate) / 1000);
  let first = -1;
  for (let i = 0; i < n; i++) {
    if (Math.abs(samples[i]) >= threshold) { first = i; break; }
  }
  if (first === -1) return samples.subarray(0, Math.max(1, Math.min(n, trail)));
  let last = first;
  for (let i = n - 1; i > first; i--) {
    if (Math.abs(samples[i]) >= threshold) { last = i; break; }
  }
  return samples.subarray(Math.max(0, first - lead), Math.min(n, last + 1 + trail));
}

/**
 * The same trim for audio that arrives in pieces (pocket streams frames as it
 * decodes them). For any split of the input, the concatenated output is exactly
 * `trimEdgeSilence` of the whole -- pinned at every split point by
 * test/pocket-wav-stream.test.js. Works on PCM16 samples.
 *
 * Lead: nothing is emitted until the first loud sample, then up to keepLeadMs
 * before it. Tail: quiet samples after the latest loud one are HELD (they may be
 * a pause between sentences, which is kept, or the tail, which is cut) and
 * released when the next loud sample arrives; at end() only keepTrailMs of them
 * survive. So first audio waits only for the first loud sample.
 *
 * @param {number} sampleRate
 * @param {{threshold: number, keepLeadMs: number, keepTrailMs: number}} [opts]
 * @returns {{ push: (pcm: Int16Array) => Int16Array[], end: () => Int16Array[] }}
 */
export function createEdgeTrimmer(sampleRate, opts = DEFAULT_EDGE_TRIM) {
  const { threshold, keepLeadMs, keepTrailMs } = opts;
  if (!(sampleRate > 0)) throw new Error(`createEdgeTrimmer: sampleRate must be > 0, got ${sampleRate}`);
  const lead = Math.round((keepLeadMs * sampleRate) / 1000);
  const trail = Math.round((keepTrailMs * sampleRate) / 1000);
  const loud = (s) => Math.abs(s) / 32768 >= threshold;
  const concat = (parts) => {
    const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };

  let started = false;
  /** before the first loud sample: the first `trail` samples (all-silent case) and the last `lead` */
  let head = new Int16Array(0);
  let pre = new Int16Array(0);
  /** quiet samples after the latest loud one */
  let held = [];

  return {
    push(pcm) {
      if (pcm.length === 0) return [];
      if (!started) {
        const first = pcm.findIndex(loud);
        if (first === -1) {
          if (head.length < trail) head = concat([head, pcm.subarray(0, trail - head.length)]);
          pre = concat([pre, pcm]).slice(-lead || pre.length + pcm.length);
          if (lead === 0) pre = new Int16Array(0);
          return [];
        }
        started = true;
        const before = concat([pre, pcm.subarray(0, first)]);
        const padded = lead === 0 ? new Int16Array(0) : before.slice(-lead);
        let last = pcm.length - 1;
        while (!loud(pcm[last])) last--;
        held = [pcm.slice(last + 1)];
        return [padded, pcm.slice(first, last + 1)];
      }
      let last = pcm.length - 1;
      while (last >= 0 && !loud(pcm[last])) last--;
      if (last === -1) {
        held.push(pcm.slice());
        return [];
      }
      const out = [...held, pcm.slice(0, last + 1)];
      held = [pcm.slice(last + 1)];
      return out;
    },
    end() {
      if (!started) return head.length ? [head.slice(0, Math.max(1, head.length))] : [];
      const tail = concat(held);
      held = [];
      return [tail.slice(0, trail)];
    },
  };
}
