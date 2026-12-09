/**
 * Tests for the per-turn VAD frame statistics accumulator behind the one
 * `turn vad` trace line per closed turn. Each block maps to one of the four
 * causes of "SPEECH_START never fired" the line exists to separate:
 * below-threshold scoring, above-threshold-but-too-brief (misfire), an ONNX
 * queue stall (enqueued > processed), and the null-frame-processor fallback.
 */
import { describe, it, expect } from 'vitest';
import {
  createVadFrameStats,
  noteFrameEnqueued,
  noteFallbackChunk,
  noteFrameProcessed,
  noteFrameSkipped,
  noteVadMisfire,
  takeVadFrameStats,
} from './vadFrameStats';

const MS_PER_FRAME = 32; // 512 samples at 16 kHz, matching useVad

describe('vadFrameStats -- accumulation', () => {
  it('starts at zero everywhere', () => {
    const stats = createVadFrameStats();
    expect(takeVadFrameStats(stats)).toEqual({
      framesEnqueued: 0,
      framesProcessed: 0,
      skipped: 0,
      fallbackChunks: 0,
      maxScore: 0,
      longestRunMs: 0,
      misfires: 0,
    });
  });

  it('records max score and counts processed frames for a below-threshold turn', () => {
    const stats = createVadFrameStats();
    for (const score of [0.1, 0.42, 0.3]) {
      noteFrameProcessed(stats, score, 0.5, MS_PER_FRAME);
    }
    const snap = takeVadFrameStats(stats);
    expect(snap.framesProcessed).toBe(3);
    expect(snap.maxScore).toBeCloseTo(0.42);
    // Never crossed the threshold, so no run at all.
    expect(snap.longestRunMs).toBe(0);
  });

  it('measures the longest CONTINUOUS run above threshold, not the total', () => {
    const stats = createVadFrameStats();
    // 2 frames up, 1 down, 3 frames up, 1 down. Total above = 5 frames, but the
    // longest continuous run is 3 frames = 96 ms.
    for (const score of [0.9, 0.9, 0.1, 0.9, 0.9, 0.9, 0.1]) {
      noteFrameProcessed(stats, score, 0.5, MS_PER_FRAME);
    }
    expect(takeVadFrameStats(stats).longestRunMs).toBe(3 * MS_PER_FRAME);
  });

  it('a score exactly on the threshold counts as speech, mirroring FrameProcessor >=', () => {
    const stats = createVadFrameStats();
    noteFrameProcessed(stats, 0.5, 0.5, MS_PER_FRAME);
    expect(takeVadFrameStats(stats).longestRunMs).toBe(MS_PER_FRAME);
  });

  it('counts misfires -- Silero saw speech but the segment was too short', () => {
    const stats = createVadFrameStats();
    noteVadMisfire(stats);
    noteVadMisfire(stats);
    expect(takeVadFrameStats(stats).misfires).toBe(2);
  });

  it('counts enqueued frames and fallback chunks independently of processing', () => {
    const stats = createVadFrameStats();
    // The queue-stall shape: frames go in, inferences never come back.
    noteFrameEnqueued(stats);
    noteFrameEnqueued(stats);
    noteFrameEnqueued(stats);
    // The null-frame-processor shape: chunks bypass the VAD entirely.
    noteFallbackChunk(stats);
    const snap = takeVadFrameStats(stats);
    expect(snap.framesEnqueued).toBe(3);
    expect(snap.framesProcessed).toBe(0);
    expect(snap.fallbackChunks).toBe(1);
  });
});

describe('vadFrameStats -- skipped frames', () => {
  it('counts skips separately from processed frames and resets them on take', () => {
    const stats = createVadFrameStats();
    for (let i = 0; i < 5; i++) noteFrameEnqueued(stats);
    noteFrameProcessed(stats, 0.1, 0.5, MS_PER_FRAME);
    noteFrameSkipped(stats);
    noteFrameSkipped(stats);
    const snap = takeVadFrameStats(stats);
    expect(snap.skipped).toBe(2);
    expect(snap.framesProcessed).toBe(1);
    // done + skipped + still queued (2) = fed
    expect(snap.framesProcessed + snap.skipped + 2).toBe(snap.framesEnqueued);
    expect(takeVadFrameStats(stats).skipped).toBe(0);
  });
});

describe('vadFrameStats -- take resets for the next turn', () => {
  it('take zeroes every counter, including the in-progress run', () => {
    const stats = createVadFrameStats();
    noteFrameEnqueued(stats);
    noteFrameProcessed(stats, 0.9, 0.5, MS_PER_FRAME);
    noteVadMisfire(stats);
    noteFallbackChunk(stats);
    takeVadFrameStats(stats);

    // A frame above threshold in the NEXT turn starts a fresh run rather than
    // continuing the last turn's -- runMs must have been reset with the rest.
    noteFrameProcessed(stats, 0.9, 0.5, MS_PER_FRAME);
    const next = takeVadFrameStats(stats);
    expect(next).toEqual({
      framesEnqueued: 0,
      framesProcessed: 1,
      skipped: 0,
      fallbackChunks: 0,
      maxScore: 0.9,
      longestRunMs: MS_PER_FRAME,
      misfires: 0,
    });
  });

  it('the snapshot does not expose working state', () => {
    const stats = createVadFrameStats();
    noteFrameProcessed(stats, 0.9, 0.5, MS_PER_FRAME);
    expect('runMs' in takeVadFrameStats(stats)).toBe(false);
  });
});
