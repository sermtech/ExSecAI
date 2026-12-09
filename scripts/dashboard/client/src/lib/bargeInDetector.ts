/**
 * UNREFERENCED as of 2026-07-25 (Phase 4e), and deliberately kept -- but the UI
 * that pretended otherwise is gone.
 *
 * Inventory row 12 says barge-in MUST SURVIVE as an option, default off and
 * mode-gated: IN WAKE MODE ONLY THE WAKE WORD INTERRUPTS. Its only caller was the
 * deleted usePhoenix, and wake mode is currently the only mode with a 'speaking'
 * state -- so wiring it into the capture hook today would be dead code by design,
 * not a feature.
 *
 * What changed (2026-07-25, review finding 4): the Voice panel's barge-in checkbox
 * was still rendered and still wrote `wake.bargeIn`, which nothing read. A control
 * that claims you can talk over the reply when you cannot is worse than no control,
 * so it was removed and the setting kept. This detector and that setting come back
 * together with the first mode that can actually be barged into (a conversational
 * reply loop, where the app speaks outside wake mode).
 */
/**
 * Barge-in detector -- "talk over the reply" during 'speaking'/'asking' (P-e,
 * default OFF). Reuses the Silero V5 VAD already shipped for the composer's
 * client-side VAD (useVad.ts), run over the mic PCM (already AEC'd by the
 * browser -- see docs/plans/2026-07-18-hey-phoenix-remaining-steps.md Phase 3)
 * with a STRICTER gate than normal capture: sustained high speech probability
 * AND RMS above a floor, for N consecutive 512-sample frames. Mirrors
 * wakeWord.ts's shape -- a pure detector over an injectable ONNX seam, plus a
 * loader that wires the real model -- so the logic is fully unit-testable
 * without a real ONNX session.
 */

const FRAME_SAMPLES = 512; // Silero V5 expects 512-sample frames at 16kHz

export interface BargeInConfig {
  /** Fire only when Silero's speech probability is at least this, in [0,1]. */
  probThreshold: number;
  /** Fire only when a frame's RMS is at least this (silence/echo floor). */
  rmsFloor: number;
  /** Consecutive qualifying frames required before firing (debounce against
   * a brief AEC residual spike). */
  minConsecutiveFrames: number;
}

export const DEFAULT_BARGE_IN_CONFIG: BargeInConfig = {
  probThreshold: 0.85,
  rmsFloor: 0.02,
  minConsecutiveFrames: 6,
};

/** Injectable seam over the Silero VAD model so tests need no real ONNX session. */
export interface SileroFrameSource {
  process: (frame: Float32Array) => Promise<{ isSpeech: number }>;
  resetState: () => void;
}

export interface BargeInDetector {
  /** Feed arbitrary-length 16kHz mono PCM; processes on 512-sample boundaries.
   * Resolves true only on the feed where the sustained-speech gate crosses --
   * fires at most once per activation (see reset()). */
  feed: (pcm: Float32Array) => Promise<boolean>;
  /** Clear the frame accumulator, the consecutive-frame counter, and the
   * fired flag, and reset the Silero RNN state. Call before each new speak()
   * so every reply gets a fresh barge-in window. */
  reset: () => void;
}

function rms(frame: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

function concat(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Build a barge-in detector over an injectable Silero seam. Pure logic
 * (chunking, RMS, the consecutive-frame counter, the one-shot fire gate) with
 * no onnxruntime dependency -- see loadBargeInDetector for the real wiring.
 */
export function createBargeInDetector(silero: SileroFrameSource, config: BargeInConfig): BargeInDetector {
  const { probThreshold, rmsFloor, minConsecutiveFrames } = config;

  let inputBuf: Float32Array = new Float32Array(0);
  let consecutive = 0;
  let fired = false;

  function reset(): void {
    inputBuf = new Float32Array(0);
    consecutive = 0;
    fired = false;
    silero.resetState();
  }

  async function processFrame(frame: Float32Array): Promise<boolean> {
    if (fired) return false; // one fire per activation -- wait for reset()

    const frameRms = rms(frame);
    const { isSpeech } = await silero.process(frame);
    const qualifies = isSpeech >= probThreshold && frameRms >= rmsFloor;
    consecutive = qualifies ? consecutive + 1 : 0;

    if (consecutive >= minConsecutiveFrames) {
      fired = true;
      return true;
    }
    return false;
  }

  async function feedImpl(pcm: Float32Array): Promise<boolean> {
    inputBuf = inputBuf.length === 0 ? pcm.slice() : concat(inputBuf, pcm);

    let anyFired = false;
    let offset = 0;
    while (inputBuf.length - offset >= FRAME_SAMPLES) {
      const frame = inputBuf.subarray(offset, offset + FRAME_SAMPLES);
      if (await processFrame(frame)) anyFired = true;
      offset += FRAME_SAMPLES;
    }
    inputBuf = offset > 0 ? inputBuf.slice(offset) : inputBuf;

    return anyFired;
  }

  // Serialize overlapping feeds (mirrors wakeWord.ts's chain): an always-on
  // caller emits PCM continuously and each feed awaits a Silero run, so calls
  // WILL overlap. One failing call must not poison the chain for the next.
  let chain: Promise<unknown> = Promise.resolve();
  function feed(pcm: Float32Array): Promise<boolean> {
    const run = chain.then(() => feedImpl(pcm));
    chain = run.catch(() => {});
    return run;
  }

  return { feed, reset };
}

/**
 * Load an INDEPENDENT Silero V5 model (its own ONNX session + RNN state, NOT the
 * shared singleton the composer's dictation VAD uses) and wrap it as a
 * SileroFrameSource. Isolation is required: ONNX session.run() is not reentrant
 * and two consumers resetting one shared state tensor corrupt each other, so
 * barge-in must never share Silero with useVad.
 */
export async function loadBargeInDetector(config: BargeInConfig = DEFAULT_BARGE_IN_CONFIG): Promise<BargeInDetector> {
  const { createSileroModel } = await import('../hooks/useVad');
  const model = await createSileroModel();
  const silero: SileroFrameSource = {
    process: async (frame) => {
      const { isSpeech } = await model.process(frame);
      return { isSpeech };
    },
    resetState: () => model.reset_state(),
  };
  return createBargeInDetector(silero, config);
}
