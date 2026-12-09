/**
 * Hold-and-append endpointing decision -- increment 3b (see
 * docs/plans/2026-07-17-voice-streaming-and-hey-phoenix.md section 5.2 and
 * src/lib/endpointing.ts). Pure logic, no React, no audio session, no
 * timers.
 *
 * UNREFERENCED as of 2026-07-24 -- see the note in endpointing.ts. It was never
 * wired into the live VAD flow.
 *
 * The scenario: the VAD fires a "speech ended" candidate segment. If the
 * Smart Turn score (or the fixed fail-open timer, when the detector is
 * unavailable) says the user is actually DONE, commit the segment to STT.
 * Otherwise HOLD it, wait for the next VAD segment (a mid-thought pause),
 * CONCATENATE the two, and re-evaluate. `decideHoldAndAppend` below makes
 * that one-shot decision for a given (already scored, already timed)
 * evaluation tick; the caller would own concatenating buffers across
 * ticks and re-invoking this on each new VAD segment or timer fire.
 */
import { decideEndpoint } from './endpointing';
import type { EndpointingConfig } from './endpointing';

/** Concatenate two Float32Arrays (b appended after a). Pure, no mutation of inputs. */
export function concatFloat32Arrays(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export interface HoldAndAppendResult {
  commit: boolean;
  /** Non-null only when commit is true: the full accumulated utterance to send to STT. */
  committedAudio: Float32Array | null;
  /** Non-null only when commit is false: the accumulated utterance to keep buffered. */
  heldAudio: Float32Array | null;
}

/**
 * One evaluation tick of the hold-and-append decision.
 *
 * `accumulatedAudio` is the FULL utterance-so-far (already concatenated by
 * the caller, e.g. via `concatFloat32Arrays(previouslyHeld, newSegment)`) --
 * this function does not re-concatenate. `turnScore`/`silenceMs` feed
 * `decideEndpoint` unchanged (null score = detector unavailable, fail-open).
 */
export function decideHoldAndAppend(
  accumulatedAudio: Float32Array,
  turnScore: number | null,
  silenceMs: number,
  config: EndpointingConfig,
): HoldAndAppendResult {
  const { action } = decideEndpoint({ turnScore, silenceMs }, config);
  if (action === 'endpoint') {
    return { commit: true, committedAudio: accumulatedAudio, heldAudio: null };
  }
  return { commit: false, committedAudio: null, heldAudio: accumulatedAudio };
}

/**
 * How long (ms), from now, until the NEXT silence threshold that could flip
 * a 'wait' decision to 'endpoint' for an already-known `turnScore` -- capped
 * at `maxWaitMs`. Lets a caller schedule ONE timer instead of polling: when
 * it fires (after `silenceMsSoFar` has grown by the returned delay),
 * re-running `decideHoldAndAppend` with the same score and the elapsed
 * silence will return commit=true (modulo real-clock timer drift, which the
 * caller may treat as close enough to just commit outright).
 */
export function msUntilNextEndpointCheck(
  turnScore: number | null,
  silenceMsSoFar: number,
  config: EndpointingConfig,
): number {
  const target = turnScore === null
    ? config.failOpenSilenceMs
    : turnScore >= config.completeThreshold
      ? config.completeSilenceMs
      : config.incompleteSilenceMs;
  const boundedTarget = Math.min(target, config.maxWaitMs);
  return Math.max(0, boundedTarget - silenceMsSoFar);
}
