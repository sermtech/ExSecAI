/**
 * Endpointing decision brain -- pure logic, no React, no audio, no timers.
 *
 * UNREFERENCED as of 2026-07-24 (Phase 3). Its hold-and-append design assumes
 * the CLIENT buffers utterance audio and decides locally; this app streams to
 * the server continuously, so end-of-turn is now scored server-side and asked
 * for over the `check_turn` protocol (lib/voiceSessionMachine.ts). Kept, not
 * deleted, because Phase 6 is the grep-gated deletion pass and the call is the
 * owner's.
 *
 * Increment 1 ("Smart Turn v3" turn-detection feature, see design doc
 * docs/plans/2026-07-17-voice-streaming-and-hey-phoenix.md section 5.2). This
 * module decides WHEN a spoken turn should end, given how long the user has
 * been silent and (optionally) a "how likely done" score from a turn-completion
 * detector. It replaces the plain fixed-silence-timer decision that currently
 * lives inline at the VAD FrameProcessor's `redemptionMs` (useVad.ts).
 *
 * Increment 2 (NOT this file, later): download the Smart Turn v3 ONNX model,
 * wire onnxruntime-web inference at the useVad.ts SpeechEnd candidate (between
 * the FrameProcessor event and `onSpeechSegment`), and tune the thresholds
 * below against real voice recordings. This file only defines the decision
 * function and the `TurnDetector` contract that increment 2's inference will
 * implement -- it consumes no audio and calls no model.
 */

/** Result of `turnScore` in [0, 1]; null means the detector is unavailable, errored, or still loading. */
export interface EndpointingInput {
  /** How likely the user is DONE speaking, in [0, 1]. Null = detector unavailable (fail-open). */
  turnScore: number | null;
  /** How long (ms) the user has been silent since their last speech, at this evaluation tick. */
  silenceMs: number;
}

export interface EndpointingConfig {
  /** turnScore >= this is treated as "sounds done". In [0, 1]. */
  completeThreshold: number;
  /** Silence (ms) required to endpoint when the score says "complete" (short -- reply fast). */
  completeSilenceMs: number;
  /** Silence (ms) required to endpoint when the score says "incomplete" (long -- don't cut off a thinker). */
  incompleteSilenceMs: number;
  /** Hard cap (ms): endpoint regardless of score once silence reaches this. Never wait forever. */
  maxWaitMs: number;
  /** Fixed-timer silence (ms) used when turnScore is null (detector missing must never break voice). */
  failOpenSilenceMs: number;
}

export type EndpointAction = 'endpoint' | 'wait';

export interface EndpointingDecision {
  action: EndpointAction;
  reason: string;
}

/**
 * The contract increment 2's real Smart Turn v3 ONNX inference implements:
 * given the trailing PCM audio of the current utterance, return a "done"
 * probability in [0, 1]. No implementation here -- this is the seam.
 */
export type TurnDetector = (utterancePcm: Float32Array) => Promise<number>;

export const DEFAULT_ENDPOINTING_CONFIG: EndpointingConfig = {
  completeThreshold: 0.5,
  completeSilenceMs: 300,
  incompleteSilenceMs: 1500,
  maxWaitMs: 2500,
  failOpenSilenceMs: 800,
};

function validateConfig(config: EndpointingConfig): void {
  const { completeThreshold, completeSilenceMs, incompleteSilenceMs, maxWaitMs, failOpenSilenceMs } = config;

  if (!Number.isFinite(completeThreshold) || completeThreshold < 0 || completeThreshold > 1) {
    throw new Error(`endpointing config: completeThreshold must be in [0, 1], got ${completeThreshold}`);
  }
  for (const [name, value] of [
    ['completeSilenceMs', completeSilenceMs],
    ['incompleteSilenceMs', incompleteSilenceMs],
    ['maxWaitMs', maxWaitMs],
    ['failOpenSilenceMs', failOpenSilenceMs],
  ] as const) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`endpointing config: ${name} must be a non-negative finite number, got ${value}`);
    }
  }
  if (completeSilenceMs > incompleteSilenceMs) {
    throw new Error(
      `endpointing config: completeSilenceMs (${completeSilenceMs}) must be <= incompleteSilenceMs (${incompleteSilenceMs})`,
    );
  }
  if (incompleteSilenceMs > maxWaitMs) {
    throw new Error(
      `endpointing config: incompleteSilenceMs (${incompleteSilenceMs}) must be <= maxWaitMs (${maxWaitMs})`,
    );
  }
}

/**
 * Decide whether a turn should end now, given the current silence duration
 * and (optionally) a turn-completion score. Pure -- no side effects.
 */
export function decideEndpoint(input: EndpointingInput, config: EndpointingConfig): EndpointingDecision {
  validateConfig(config);

  const { turnScore, silenceMs } = input;

  // Hard cap always wins: never wait forever, regardless of score.
  if (silenceMs >= config.maxWaitMs) {
    return { action: 'endpoint', reason: 'max-wait' };
  }

  // Fail-open: detector unavailable -- behave like today's fixed timer.
  if (turnScore === null) {
    return silenceMs >= config.failOpenSilenceMs
      ? { action: 'endpoint', reason: 'fail-open-timer' }
      : { action: 'wait', reason: 'fail-open-waiting' };
  }

  if (turnScore >= config.completeThreshold) {
    return silenceMs >= config.completeSilenceMs
      ? { action: 'endpoint', reason: 'complete' }
      : { action: 'wait', reason: 'complete-pending' };
  }

  return silenceMs >= config.incompleteSilenceMs
    ? { action: 'endpoint', reason: 'incomplete' }
    : { action: 'wait', reason: 'incomplete-pending' };
}
