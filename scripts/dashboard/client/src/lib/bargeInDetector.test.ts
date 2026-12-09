import { describe, it, expect, vi } from 'vitest';
import { createBargeInDetector, type BargeInConfig, type SileroFrameSource } from './bargeInDetector';

/**
 * Unit tests for the barge-in detector (P-e): sustained-speech gate over an
 * injected Silero VAD seam, run during 'speaking'/'asking' to catch a real
 * interruption while ignoring AEC-residual echo. Mirrors wakeWord.test.ts's
 * stubbed-stages style so no real ONNX model is needed.
 */

const FRAME_SAMPLES = 512;

const CONFIG: BargeInConfig = { probThreshold: 0.85, rmsFloor: 0.02, minConsecutiveFrames: 3 };

/** A frame of constant amplitude -- RMS of a constant signal equals the amplitude. */
function loudFrame(amplitude: number, length = FRAME_SAMPLES): Float32Array {
  return new Float32Array(length).fill(amplitude);
}

function silentFrame(length = FRAME_SAMPLES): Float32Array {
  return new Float32Array(length); // all zeros -> RMS 0
}

/** A stub Silero seam whose isSpeech probability is produced by `prob()` on each call. */
function makeSilero(prob: () => number): SileroFrameSource {
  return {
    process: vi.fn(async () => ({ isSpeech: prob() })),
    resetState: vi.fn(),
  };
}

describe('createBargeInDetector -- thresholding', () => {
  it('never fires on low-probability frames even with strong RMS', async () => {
    const silero = makeSilero(() => 0.1);
    const det = createBargeInDetector(silero, CONFIG);
    let anyFired = false;
    for (let i = 0; i < 10; i++) {
      const fired = await det.feed(loudFrame(0.1));
      if (fired) anyFired = true;
    }
    expect(anyFired).toBe(false);
  });

  it('does not fire on high probability but low RMS (residual-echo shape)', async () => {
    const silero = makeSilero(() => 0.95);
    const det = createBargeInDetector(silero, CONFIG);
    let anyFired = false;
    for (let i = 0; i < 10; i++) {
      const fired = await det.feed(silentFrame());
      if (fired) anyFired = true;
    }
    expect(anyFired).toBe(false);
  });

  it('fires on the Nth consecutive qualifying frame (minConsecutiveFrames)', async () => {
    const silero = makeSilero(() => 0.95);
    const det = createBargeInDetector(silero, CONFIG);
    const results: boolean[] = [];
    for (let i = 0; i < 3; i++) results.push(await det.feed(loudFrame(0.1)));
    expect(results).toEqual([false, false, true]);
  });

  it('resets the consecutive-frame counter on a non-qualifying frame mid-run', async () => {
    // Qualify, qualify, DIP (resets), qualify, qualify, qualify (fires -- the
    // 3rd consecutive qualifying frame since the dip).
    const probs = [0.95, 0.95, 0.1, 0.95, 0.95, 0.95];
    let i = 0;
    const silero = makeSilero(() => probs[i++]);
    const det = createBargeInDetector(silero, CONFIG);
    const results: boolean[] = [];
    for (let k = 0; k < probs.length; k++) results.push(await det.feed(loudFrame(0.1)));
    expect(results).toEqual([false, false, false, false, false, true]);
  });
});

describe('createBargeInDetector -- one-shot fire + reset', () => {
  it('fires once then stays quiet on subsequent feeds until reset()', async () => {
    const silero = makeSilero(() => 0.95);
    const det = createBargeInDetector(silero, CONFIG);
    for (let i = 0; i < 3; i++) await det.feed(loudFrame(0.1));

    let firedAgain = false;
    for (let i = 0; i < 10; i++) {
      const fired = await det.feed(loudFrame(0.1));
      if (fired) firedAgain = true;
    }
    expect(firedAgain).toBe(false);
  });

  it('reset() re-arms so a fresh sustained run can fire again, and resets the Silero RNN state', async () => {
    const silero = makeSilero(() => 0.95);
    const det = createBargeInDetector(silero, CONFIG);
    for (let i = 0; i < 3; i++) await det.feed(loudFrame(0.1));

    det.reset();
    expect(silero.resetState).toHaveBeenCalledTimes(1);

    const results: boolean[] = [];
    for (let i = 0; i < 3; i++) results.push(await det.feed(loudFrame(0.1)));
    expect(results).toEqual([false, false, true]);
  });
});

describe('createBargeInDetector -- arbitrary input lengths', () => {
  it('chunks arbitrary-length feeds into 512-sample frames without losing or duplicating frames', async () => {
    const seenLengths: number[] = [];
    const silero: SileroFrameSource = {
      process: vi.fn(async (frame: Float32Array) => {
        seenLengths.push(frame.length);
        return { isSpeech: 0 };
      }),
      resetState: vi.fn(),
    };
    // High minConsecutiveFrames so no fire happens -- this test is purely
    // about frame chunking, not thresholding.
    const det = createBargeInDetector(silero, { ...CONFIG, minConsecutiveFrames: 1000 });

    // Two 256-sample halves -> exactly one 512-sample frame processed.
    await det.feed(new Float32Array(256));
    expect(seenLengths.length).toBe(0);
    await det.feed(new Float32Array(256));
    expect(seenLengths.length).toBe(1);
    expect(seenLengths[0]).toBe(512);

    // One large feed spanning multiple frames.
    await det.feed(new Float32Array(512 * 3));
    expect(seenLengths.length).toBe(4);
    expect(seenLengths.every((l) => l === 512)).toBe(true);
  });

  it('serializes overlapping (un-awaited) feeds with no lost or duplicated frames', async () => {
    const seenLengths: number[] = [];
    const silero: SileroFrameSource = {
      process: vi.fn(async (frame: Float32Array) => {
        seenLengths.push(frame.length);
        return { isSpeech: 0.1 };
      }),
      resetState: vi.fn(),
    };
    const det = createBargeInDetector(silero, CONFIG);
    const pending = [0, 1, 2, 3, 4].map(() => det.feed(loudFrame(0.1)));
    await Promise.all(pending);
    expect(seenLengths.length).toBe(5);
  });
});
