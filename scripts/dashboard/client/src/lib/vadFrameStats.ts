/**
 * Per-turn VAD frame statistics -- the accumulation logic behind the one
 * `turn vad` trace line `useVoiceSession` emits when a turn closes.
 *
 * WHY THIS EXISTS: "SPEECH_START never fired" has four distinct causes and the
 * trace could not tell them apart -- Silero scored the room below threshold,
 * Silero scored above but never continuously for minSpeechMs, frames were fed
 * but the ONNX queue stalled (its watchdog is 10 s, longer than a 6 s wake
 * turn, so a stall inside one turn surfaces nothing), or the frame processor
 * was null and audio silently fell back to the ptt buffer. One counter set per
 * turn separates them; see the trace line in useVoiceSession's `close-turn`.
 *
 * It is a plain mutable record plus free functions, not a class and not
 * immutable updates, because `noteFrameProcessed` runs on the audio path about
 * every 32 ms -- scalars only, no per-frame allocation. Pure logic with no
 * hook or ONNX dependency so it can be tested directly (same shape as
 * `council-stream.ts` and the other framework-free reducers in lib/).
 */

/** Mutable per-turn accumulator. `runMs` is working state (the run currently
 *  in progress); everything else is what the snapshot reports. */
export interface VadFrameStats {
  /** Frames handed to FrameProcessor.process() (i.e. enqueued for ONNX). */
  framesEnqueued: number;
  /** Frames whose inference actually completed (FrameProcessed came back). */
  framesProcessed: number;
  /** Frames dropped WITHOUT inference: older than VAD_MAX_LAG_MS when their
   *  turn in the chain came, or enqueued before a dropBacklog(). Accounting:
   *  done + skipped (+ frames still queued) = fed. A skip is counted when the
   *  frame's chain link runs, so skips from a dropBacklog() that follows
   *  takeFrameStats() land in the NEXT take (same slop as queued frames). */
  framesSkipped: number;
  /** Audio chunks that fell into the ptt fallback because the frame
   *  processor was null (VAD not ready, or init failed). */
  fallbackChunks: number;
  /** Highest Silero isSpeech score seen this turn. */
  maxScore: number;
  /** Longest CONTINUOUS run of frames at/above the positive threshold, ms. */
  longestRunMs: number;
  /** The run currently in progress, ms. Internal working state. */
  runMs: number;
  /** VADMisfire count: Silero confirmed speech, but the segment was shorter
   *  than minSpeechMs and was discarded. This alone separates "scored above
   *  threshold but too briefly" from "never scored above threshold". */
  misfires: number;
}

/** What `takeVadFrameStats` hands back: the accumulator minus working state. */
export type VadFrameStatsSnapshot = Omit<VadFrameStats, 'runMs' | 'framesSkipped'> & {
  /** See VadFrameStats.framesSkipped. */
  skipped: number;
};

export function createVadFrameStats(): VadFrameStats {
  return {
    framesEnqueued: 0,
    framesProcessed: 0,
    framesSkipped: 0,
    fallbackChunks: 0,
    maxScore: 0,
    longestRunMs: 0,
    runMs: 0,
    misfires: 0,
  };
}

export function noteFrameEnqueued(stats: VadFrameStats): void {
  stats.framesEnqueued += 1;
}

export function noteFrameSkipped(stats: VadFrameStats): void {
  stats.framesSkipped += 1;
}

export function noteFallbackChunk(stats: VadFrameStats): void {
  stats.fallbackChunks += 1;
}

/**
 * One completed inference. The speech test is `isSpeech >= threshold` because
 * that is FrameProcessor's own comparison (frame-processor.js: `probs.isSpeech
 * >= this.options.positiveSpeechThreshold`) -- a score sitting exactly on the
 * threshold counts for the detector, so it must count here too.
 */
export function noteFrameProcessed(
  stats: VadFrameStats,
  isSpeech: number,
  threshold: number,
  msPerFrame: number,
): void {
  stats.framesProcessed += 1;
  if (isSpeech > stats.maxScore) stats.maxScore = isSpeech;
  if (isSpeech >= threshold) {
    stats.runMs += msPerFrame;
    if (stats.runMs > stats.longestRunMs) stats.longestRunMs = stats.runMs;
  } else {
    stats.runMs = 0;
  }
}

export function noteVadMisfire(stats: VadFrameStats): void {
  stats.misfires += 1;
}

/**
 * Snapshot and reset, in one step, so the caller cannot read without also
 * starting the next turn's count -- two calls would invite a path that reads
 * twice or resets never. Resets in place: the accumulator object itself is
 * reused across turns.
 */
export function takeVadFrameStats(stats: VadFrameStats): VadFrameStatsSnapshot {
  const snapshot: VadFrameStatsSnapshot = {
    framesEnqueued: stats.framesEnqueued,
    framesProcessed: stats.framesProcessed,
    skipped: stats.framesSkipped,
    fallbackChunks: stats.fallbackChunks,
    maxScore: stats.maxScore,
    longestRunMs: stats.longestRunMs,
    misfires: stats.misfires,
  };
  stats.framesEnqueued = 0;
  stats.framesProcessed = 0;
  stats.framesSkipped = 0;
  stats.fallbackChunks = 0;
  stats.maxScore = 0;
  stats.longestRunMs = 0;
  stats.runMs = 0;
  stats.misfires = 0;
  return snapshot;
}
