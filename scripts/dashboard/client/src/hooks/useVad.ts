import { useRef, useCallback, useEffect, useState } from 'react';
// Deep imports: the package root also loads real-time-vad, which pulls a second (CJS) onnxruntime-web.
import { FrameProcessor } from '@ricky0123/vad-web/dist/frame-processor';
import { Message } from '@ricky0123/vad-web/dist/messages';
import type { FrameProcessorOptions } from '@ricky0123/vad-web';
import type * as OrtTypes from 'onnxruntime-web';
import { loadOrt } from '../lib/ortRuntime';

/** Event emitted by FrameProcessor (not exported by vad-web). `probs` rides
 *  on FrameProcessed and carries the per-frame Silero score. */
type FrameProcessorEvent = {
  msg: Message;
  audio?: Float32Array;
  probs?: { isSpeech: number; notSpeech: number };
};
import { resampleSinc } from '../lib/audio-utils';
import {
  createVadFrameStats,
  noteFrameEnqueued,
  noteFallbackChunk,
  noteFrameSkipped,
  noteFrameProcessed,
  noteVadMisfire,
  takeVadFrameStats,
} from '../lib/vadFrameStats';
import type { VadFrameStatsSnapshot } from '../lib/vadFrameStats';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface UseVadOptions {
  /** VAD mode: 'auto' runs Silero VAD, 'push-to-talk' bypasses VAD. */
  vadMode: 'auto' | 'push-to-talk';
  /** Sensitivity 0-100. Higher = more sensitive to speech. Default 50. */
  vadSensitivity: number;
  /** Silence duration (ms) after speech before finalizing. Default 600. */
  silenceAfterSpeechMs: number;
  /**
   * Called when a speech segment is detected and finalized.
   * Audio is 16kHz Float32Array between -1 and 1.
   */
  onSpeechSegment: (audio: Float32Array) => void;
  /** Called when speech starts (optional, for UI indicators). */
  onSpeechStart?: () => void;
  /** Called when speech ends (optional, for UI indicators). */
  onSpeechEnd?: () => void;
}

export interface UseVadReturn {
  /** Initialize the Silero VAD model (async, loads ONNX). */
  init: () => Promise<void>;
  /** Feed audio data from the audio session. Handles resampling to 16kHz. */
  feedAudio: (data: Float32Array, sampleRate?: number) => void;
  /**
   * Flush any remaining audio as a speech segment (e.g., when recording stops).
   * In push-to-talk mode, flushes the accumulated buffer.
   * In auto mode, ends the current speech segment if any.
   * Returns a promise that resolves when the ONNX queue has drained.
   */
  flush: () => Promise<void>;
  /** Reset VAD state (discard buffered audio). */
  reset: () => void;
  /** True while the model is loading. */
  isLoading: boolean;
  /** True once the model is ready. */
  isReady: boolean;
  /**
   * Non-null when VAD init failed or the ONNX process queue stalled/errored.
   * Cleared on the next successful init(). Reactive (state, not a ref) so
   * consumers re-render when it changes.
   */
  error: string | null;
  /**
   * Read-and-reset the per-turn frame statistics (observation only -- calling
   * this changes no VAD behaviour). useVad does not know about turns, so the
   * turn-owning caller (useVoiceSession, at close-turn) takes the counters at
   * each turn boundary; frames still in the ONNX queue when it is called are
   * counted into the NEXT take, a deliberate slop for diagnostics.
   */
  takeFrameStats: () => VadFrameStatsSnapshot;
  /**
   * Turn boundary: every frame enqueued BEFORE this call skips its inference
   * when its turn in the chain comes (counted as `skipped`), and the Silero
   * recurrent state is reset once the in-flight call, if any, has finished.
   * The chain and its F8 watchdog are untouched. Frames fed afterwards process
   * normally. Call it AFTER takeFrameStats() so the stats still report the
   * backlog honestly.
   */
  dropBacklog: () => void;
  /** Release the ONNX model. */
  destroy: () => void;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SAMPLE_RATE = 16000;
const FRAME_SAMPLES_V5 = 512; // Silero V5 expects 512-sample frames at 16kHz
const MS_PER_FRAME = (FRAME_SAMPLES_V5 / SAMPLE_RATE) * 1000; // 32ms

/**
 * (F8) If a queued ONNX process()/endSegment() call has not settled within this
 * window, treat it as hung: reset the process queue and surface an error instead
 * of leaving segments stuck forever and the UI showing "listening" indefinitely.
 */
const VAD_QUEUE_WATCHDOG_MS = 10000;

/**
 * A frame whose inference would START more than this long after it was
 * enqueued is skipped (no inference). A pause verdict seconds late is worse
 * than a missing frame, so the VAD stays near realtime when inference runs
 * slower than audio arrives (measured 2026-10-09: 0.79x realtime left 4-8 s of
 * frames queued at turn close).
 *
 * WHAT A SKIP COSTS: Silero's recurrent state never sees the skipped frames, so
 * its context has a gap, and FrameProcessor counts FRAMES not wall time, so its
 * redemption/min-speech clocks stretch by the skipped audio. Both only matter
 * while the VAD is already behind; the accepted trade is a briefly less
 * accurate score over a verdict that arrives seconds late.
 */
export const VAD_MAX_LAG_MS = 300;

/**
 * (F9) Hard cap, in 16kHz samples, on the push-to-talk / "VAD not ready yet"
 * fallback buffer. Without this, a long recording (or a VAD model that never
 * becomes ready) grows this buffer without bound for the whole session.
 * 5 minutes at 16kHz = 4,800,000 samples (~19.2MB as Float32).
 */
export const PTT_FALLBACK_MAX_SAMPLES = SAMPLE_RATE * 60 * 5;

/** Map vadSensitivity (0-100) to positiveSpeechThreshold (0.1 - 0.9). */
function sensitivityToThreshold(sensitivity: number): number {
  // Higher sensitivity = lower threshold (easier to trigger speech)
  // sensitivity 0 -> threshold 0.9 (least sensitive)
  // sensitivity 50 -> threshold 0.5
  // sensitivity 100 -> threshold 0.1 (most sensitive)
  const clamped = Math.max(0, Math.min(100, sensitivity));
  return 0.9 - (clamped / 100) * 0.8;
}

// ---------------------------------------------------------------------------
// Silero V5 model loader
// ---------------------------------------------------------------------------

export interface SileroModel {
  process: (frame: Float32Array) => Promise<{ isSpeech: number; notSpeech: number }>;
  reset_state: () => void;
  release: () => Promise<void>;
}

let cachedModel: SileroModel | null = null;
let modelLoadPromise: Promise<SileroModel> | null = null;

/**
 * Build a FRESH, INDEPENDENT Silero VAD model (its own ONNX session + its own
 * RNN state tensor). Use this when a consumer needs isolation from the shared
 * singleton -- notably Hey Phoenix barge-in, which must not share the session/
 * state with the composer's dictation VAD (ONNX session.run() is not reentrant,
 * and two consumers resetting one state tensor corrupt each other). Its
 * release() only tears down THIS session; it never touches the shared cache.
 */
export async function createSileroModel(): Promise<SileroModel> {
  // Dynamic import to avoid bundling ort at top level
  const ort = await loadOrt();

  // Fetch the model file from our public assets
  const response = await fetch('/silero_vad_v5.onnx');
  if (!response.ok) {
    throw new Error(`Failed to fetch Silero VAD model: ${response.status}`);
  }
  const modelBuffer = await response.arrayBuffer();

  // Create ONNX inference session
  const session = await ort.InferenceSession.create(modelBuffer, {
    executionProviders: ['wasm'],
  });

  // Internal state for Silero V5
  let state: OrtTypes.Tensor = new ort.Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128]);
  const sr = new ort.Tensor('int64', BigInt64Array.from([BigInt(SAMPLE_RATE)]), [1]);

  return {
    async process(audioFrame: Float32Array) {
      const input = new ort.Tensor('float32', audioFrame, [1, audioFrame.length]);
      const result = await session.run({ input, state, sr });
      // Update state for next call
      state = result.stateN as OrtTypes.Tensor;
      const output = result.output.data as Float32Array;
      return { isSpeech: output[0], notSpeech: 1 - output[0] };
    },
    reset_state() {
      state = new ort.Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128]);
    },
    async release() {
      await session.release();
    },
  };
}

export async function loadSileroModel(): Promise<SileroModel> {
  if (cachedModel) return cachedModel;
  if (modelLoadPromise) return modelLoadPromise;

  modelLoadPromise = (async () => {
    const base = await createSileroModel();
    // The shared-singleton release() also clears the module cache so a later
    // caller reloads, unlike an independent model's session-only release().
    const model: SileroModel = {
      process: base.process,
      reset_state: base.reset_state,
      async release() {
        await base.release();
        cachedModel = null;
        modelLoadPromise = null;
      },
    };
    cachedModel = model;
    return model;
  })();

  try {
    return await modelLoadPromise;
  } catch (err) {
    modelLoadPromise = null;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useVad({
  vadMode,
  vadSensitivity,
  silenceAfterSpeechMs,
  onSpeechSegment,
  onSpeechStart,
  onSpeechEnd,
}: UseVadOptions): UseVadReturn {
  const modelRef = useRef<SileroModel | null>(null);
  const frameProcessorRef = useRef<FrameProcessor | null>(null);
  // Refs mirror the state below for synchronous re-entrancy guards (state
  // updates are not visible synchronously within the same callback).
  const isLoadingRef = useRef(false);
  const isReadyRef = useRef(false);
  const mountedRef = useRef(true);

  // Reactive mirrors so consumers (e.g. useVoiceSession) actually re-render on change.
  const [isLoading, setIsLoading] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Frame accumulator for splitting audio into FRAME_SAMPLES_V5-sized chunks
  const frameBufferRef = useRef(new Float32Array(FRAME_SAMPLES_V5));
  const frameBufferPosRef = useRef(0);

  // Push-to-talk buffer (also used as the "VAD not ready yet" fallback -- see
  // pushToPttBuffer / PTT_FALLBACK_MAX_SAMPLES).
  const pttBufferRef = useRef<Float32Array[]>([]);

  // Promise chain to serialize async FrameProcessor.process() calls.
  // ONNX session.run() is not reentrant -- concurrent calls throw
  // "Session mismatch" or "Session already started".
  const processQueueRef = useRef<Promise<void>>(Promise.resolve());

  // Bumped by dropBacklog(): a frame remembers the value at enqueue time and
  // skips its inference if it no longer matches when its link runs.
  const backlogGenRef = useRef(0);

  // Watchdog for the process queue (F8): armed when a link is queued, disarmed
  // when it settles. If it fires, the queue is presumed hung.
  const watchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Keep callback refs current
  const onSpeechSegmentRef = useRef(onSpeechSegment);
  const onSpeechStartRef = useRef(onSpeechStart);
  const onSpeechEndRef = useRef(onSpeechEnd);
  onSpeechSegmentRef.current = onSpeechSegment;
  onSpeechStartRef.current = onSpeechStart;
  onSpeechEndRef.current = onSpeechEnd;

  const vadModeRef = useRef(vadMode);
  vadModeRef.current = vadMode;

  // Per-turn frame statistics (scalars only -- FrameProcessed fires ~every
  // 32 ms, so nothing here may allocate). The threshold mirror exists because
  // handleEvent must compare each frame's score against the ACTIVE
  // positiveSpeechThreshold, which lives inside the FrameProcessor's options;
  // recomputing it from vadSensitivity here uses the same mapping init() and
  // the setOptions effect use. NOT cleared by reset()/destroy(): only
  // takeFrameStats() resets, so the counters survive the stop-mic that runs
  // just before close-turn takes them.
  const frameStatsRef = useRef(createVadFrameStats());
  const positiveThresholdRef = useRef(sensitivityToThreshold(vadSensitivity));
  positiveThresholdRef.current = sensitivityToThreshold(vadSensitivity);

  // ------------------------------------------------------------------
  // Error surfacing + queue watchdog (F8)
  // ------------------------------------------------------------------

  const surfaceVadError = useCallback((message: string) => {
    console.error('[VAD]', message);
    if (mountedRef.current) setError(message);
  }, []);

  const disarmQueueWatchdog = useCallback(() => {
    if (watchdogTimerRef.current) {
      clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
  }, []);

  const armQueueWatchdog = useCallback(() => {
    if (watchdogTimerRef.current) return; // already watching the current link
    watchdogTimerRef.current = setTimeout(() => {
      watchdogTimerRef.current = null;
      // The queued ONNX call did not settle in time -- assume it is hung.
      // Reset the chain so future frames are not queued behind a dead
      // promise, and surface the failure instead of silently staying
      // "listening" forever.
      processQueueRef.current = Promise.resolve();
      surfaceVadError(`VAD ONNX queue stalled for over ${VAD_QUEUE_WATCHDOG_MS}ms; reset`);
    }, VAD_QUEUE_WATCHDOG_MS);
  }, [surfaceVadError]);

  // Serialize an async ONNX call (process/endSegment) through the queue with
  // the F8 watchdog: arm before queuing, disarm when it settles, and on error
  // reset the chain + surface the failure so one bad frame cannot wedge future
  // frames or leave the UI stuck "listening".
  const enqueueOnnxWork = useCallback((work: () => void | Promise<void>, fallbackError: string) => {
    armQueueWatchdog();
    processQueueRef.current = processQueueRef.current
      .then(work)
      .then(() => { disarmQueueWatchdog(); })
      .catch((err) => {
        disarmQueueWatchdog();
        processQueueRef.current = Promise.resolve();
        surfaceVadError(err instanceof Error ? err.message : fallbackError);
      });
  }, [armQueueWatchdog, disarmQueueWatchdog, surfaceVadError]);

  // ------------------------------------------------------------------
  // Push-to-talk / fallback buffer with a hard sample cap (F9)
  // ------------------------------------------------------------------

  const pushToPttBuffer = useCallback((chunk: Float32Array) => {
    pttBufferRef.current.push(chunk);
    let total = pttBufferRef.current.reduce((s, c) => s + c.length, 0);
    // Drop the oldest chunks (keep the most recent audio) once over the cap.
    // Always keep at least the newest chunk even if it alone exceeds the cap.
    while (total > PTT_FALLBACK_MAX_SAMPLES && pttBufferRef.current.length > 1) {
      const dropped = pttBufferRef.current.shift();
      total -= dropped ? dropped.length : 0;
    }
  }, []);

  // ------------------------------------------------------------------
  // Event handler for FrameProcessor events
  // ------------------------------------------------------------------

  const handleEvent = useCallback((event: FrameProcessorEvent) => {
    if (!mountedRef.current) return;

    if (event.msg === Message.SpeechRealStart) {
      onSpeechStartRef.current?.();
    } else if (event.msg === Message.SpeechEnd) {
      onSpeechEndRef.current?.();
      const audio = (event as { msg: Message.SpeechEnd; audio: Float32Array }).audio;
      if (audio && audio.length > 0) {
        onSpeechSegmentRef.current(audio);
      }
    } else if (event.msg === Message.FrameProcessed && event.probs) {
      // Observation only: the per-frame score feeds the per-turn stats so a
      // turn where SPEECH_START never fired can say WHY (see vadFrameStats).
      noteFrameProcessed(
        frameStatsRef.current,
        event.probs.isSpeech,
        positiveThresholdRef.current,
        MS_PER_FRAME,
      );
    } else if (event.msg === Message.VADMisfire) {
      // Silero confirmed speech but the segment was under minSpeechMs. Still
      // deliberately NOT forwarded as a speech event -- counted only.
      noteVadMisfire(frameStatsRef.current);
    }
    // We ignore SpeechStart (unconfirmed)
  }, []);

  // ------------------------------------------------------------------
  // Initialize
  // ------------------------------------------------------------------

  const init = useCallback(async () => {
    if (isReadyRef.current || isLoadingRef.current) return;
    isLoadingRef.current = true;
    setIsLoading(true);
    if (mountedRef.current) setError(null);

    try {
      const model = await loadSileroModel();
      if (!mountedRef.current) return;

      modelRef.current = model;

      const posThreshold = sensitivityToThreshold(vadSensitivity);
      const options: FrameProcessorOptions = {
        positiveSpeechThreshold: posThreshold,
        negativeSpeechThreshold: Math.max(0.01, posThreshold - 0.15),
        redemptionMs: silenceAfterSpeechMs,
        preSpeechPadMs: 250,
        minSpeechMs: 250,
        submitUserSpeechOnPause: true,
      };

      frameProcessorRef.current = new FrameProcessor(
        model.process.bind(model),
        model.reset_state.bind(model),
        options,
        MS_PER_FRAME,
      );
      frameProcessorRef.current.resume();

      isReadyRef.current = true;
      setIsReady(true);
    } catch (err) {
      // F9: previously swallowed (console.error only) -- callers like
      // the capture hook's start() awaited init() and proceeded as if VAD were ready,
      // silently falling back to the unbounded ptt buffer. Surface the
      // error via state AND rethrow so the existing try/catch around
      // `await vad.init()` in the capture hook's start() sets status='error'.
      const message = err instanceof Error ? err.message : 'Failed to load Silero VAD model';
      console.error('[VAD] Failed to load Silero model:', err);
      surfaceVadError(message);
      throw err;
    } finally {
      isLoadingRef.current = false;
      setIsLoading(false);
    }
  }, [vadSensitivity, silenceAfterSpeechMs, surfaceVadError]);

  // ------------------------------------------------------------------
  // Update FrameProcessor options when settings change
  // ------------------------------------------------------------------

  useEffect(() => {
    if (frameProcessorRef.current) {
      const posThreshold = sensitivityToThreshold(vadSensitivity);
      frameProcessorRef.current.setOptions({
        positiveSpeechThreshold: posThreshold,
        negativeSpeechThreshold: Math.max(0.01, posThreshold - 0.15),
        redemptionMs: silenceAfterSpeechMs,
      });
    }
  }, [vadSensitivity, silenceAfterSpeechMs]);

  // ------------------------------------------------------------------
  // Feed audio
  // ------------------------------------------------------------------

  const feedAudio = useCallback((data: Float32Array, sampleRate?: number) => {
    // Resample to 16kHz if needed
    let audio = data;
    if (sampleRate && sampleRate !== SAMPLE_RATE) {
      audio = resampleSinc(data, sampleRate, SAMPLE_RATE);
    }

    // Push-to-talk: just accumulate, no VAD
    if (vadModeRef.current === 'push-to-talk') {
      pushToPttBuffer(audio);
      return;
    }

    // Auto mode: feed frames to Silero VAD via FrameProcessor
    const fp = frameProcessorRef.current;
    if (!fp) {
      // VAD not ready yet (or init failed) -- buffer as push-to-talk
      // fallback, capped so this cannot grow without bound (F9). Counted,
      // because this silent path is one of the four ways SPEECH_START can
      // fail to fire and it was otherwise invisible in the trace.
      noteFallbackChunk(frameStatsRef.current);
      pushToPttBuffer(audio);
      return;
    }

    // Split incoming audio into FRAME_SAMPLES_V5-sized frames
    let srcOffset = 0;
    while (srcOffset < audio.length) {
      const spaceLeft = FRAME_SAMPLES_V5 - frameBufferPosRef.current;
      const toCopy = Math.min(spaceLeft, audio.length - srcOffset);

      frameBufferRef.current.set(
        audio.subarray(srcOffset, srcOffset + toCopy),
        frameBufferPosRef.current,
      );
      frameBufferPosRef.current += toCopy;
      srcOffset += toCopy;

      if (frameBufferPosRef.current >= FRAME_SAMPLES_V5) {
        // Full frame ready -- send to FrameProcessor
        const frame = frameBufferRef.current.slice();
        frameBufferPosRef.current = 0;
        // Serialize async ONNX calls through the queue to prevent
        // concurrent session.run() (throws "Session mismatch"). F8: no
        // longer a bare `.catch(() => {})` -- enqueueOnnxWork covers a hang
        // (process() never settles) with a watchdog and surfaces real errors
        // instead of swallowing them, resetting the chain either way so
        // one bad frame does not permanently wedge future frames.
        // Counted at enqueue time, against framesProcessed at inference time:
        // enqueued > processed at turn close is the queue-stall signature the
        // 10 s watchdog cannot see inside a shorter turn.
        // done + skipped (+ still queued) = fed. The skip decisions are made at
        // EXECUTION time: after a dropBacklog(), or when the frame has waited
        // longer than VAD_MAX_LAG_MS. A skipped link resolves at once, so the
        // chain (and its watchdog) drains the backlog without any inference.
        noteFrameEnqueued(frameStatsRef.current);
        const gen = backlogGenRef.current;
        const enqueuedAt = Date.now();
        enqueueOnnxWork(() => {
          if (gen !== backlogGenRef.current || Date.now() - enqueuedAt > VAD_MAX_LAG_MS) {
            noteFrameSkipped(frameStatsRef.current);
            return;
          }
          return fp.process(frame, handleEvent);
        }, 'VAD ONNX processing failed');
      }
    }
  }, [handleEvent, pushToPttBuffer, enqueueOnnxWork]);

  // ------------------------------------------------------------------
  // Flush
  // ------------------------------------------------------------------

  const flush = useCallback((): Promise<void> => {
    if (vadModeRef.current === 'push-to-talk') {
      // Concatenate all buffered audio and emit as a speech segment
      if (pttBufferRef.current.length > 0) {
        const totalSamples = pttBufferRef.current.reduce((s, c) => s + c.length, 0);
        if (totalSamples > 0) {
          const result = new Float32Array(totalSamples);
          let offset = 0;
          for (const chunk of pttBufferRef.current) {
            result.set(chunk, offset);
            offset += chunk.length;
          }
          onSpeechSegmentRef.current(result);
        }
        pttBufferRef.current = [];
      }
      return Promise.resolve();
    }

    // Auto mode: end the current segment if FrameProcessor has buffered speech.
    // Chain through processQueue so it runs after any pending process() calls.
    // F8: same watchdog + real-error-surfacing treatment as feedAudio's chain.
    const fp = frameProcessorRef.current;
    if (fp) {
      enqueueOnnxWork(() => { fp.endSegment(handleEvent); }, 'VAD flush failed');
    }

    // Also flush any push-to-talk fallback buffer (from before VAD was ready)
    if (pttBufferRef.current.length > 0) {
      const totalSamples = pttBufferRef.current.reduce((s, c) => s + c.length, 0);
      if (totalSamples > 0) {
        const result = new Float32Array(totalSamples);
        let offset = 0;
        for (const chunk of pttBufferRef.current) {
          result.set(chunk, offset);
          offset += chunk.length;
        }
        onSpeechSegmentRef.current(result);
      }
      pttBufferRef.current = [];
    }

    frameBufferPosRef.current = 0;
    // F8: flush() previously returned the raw chain promise, so a caller
    // that grabbed it just before a hang would wait forever even after the
    // watchdog above resets processQueueRef for FUTURE frames (reassigning
    // the ref does not un-hang an already-returned promise instance). Race
    // this specific return against its own bounded timeout so flush() can
    // never hang the caller (e.g. useVoiceSession.stop()) longer than the watchdog
    // window, regardless of exact timer interleaving.
    return Promise.race([
      processQueueRef.current,
      new Promise<void>((resolve) => setTimeout(resolve, VAD_QUEUE_WATCHDOG_MS + 50)),
    ]);
  }, [handleEvent, enqueueOnnxWork]);

  // ------------------------------------------------------------------
  // Reset
  // ------------------------------------------------------------------

  const reset = useCallback(() => {
    pttBufferRef.current = [];
    frameBufferPosRef.current = 0;
    processQueueRef.current = Promise.resolve();
    disarmQueueWatchdog();
    if (frameProcessorRef.current) {
      frameProcessorRef.current.reset();
      frameProcessorRef.current.resume();
    }
    modelRef.current?.reset_state();
  }, [disarmQueueWatchdog]);

  // ------------------------------------------------------------------
  // Drop backlog (turn boundary)
  // ------------------------------------------------------------------

  const dropBacklog = useCallback(() => {
    backlogGenRef.current += 1;
    // Reset Silero's recurrent state like reset() does, but as a chain link so
    // it runs AFTER any in-flight process() (which would otherwise overwrite the
    // reset with its own stateN) and BEFORE every frame fed from now on. The
    // model may be the shared singleton, so it is never reset out of band.
    const model = modelRef.current;
    if (model && frameProcessorRef.current) {
      enqueueOnnxWork(() => { model.reset_state(); }, 'VAD state reset failed');
    }
  }, [enqueueOnnxWork]);

  // ------------------------------------------------------------------
  // Destroy
  // ------------------------------------------------------------------

  const destroy = useCallback(() => {
    pttBufferRef.current = [];
    frameBufferPosRef.current = 0;
    processQueueRef.current = Promise.resolve();
    disarmQueueWatchdog();
    frameProcessorRef.current = null;
    isReadyRef.current = false;
    setIsReady(false);
    // Don't release the cached model -- it can be reused across hook instances
  }, [disarmQueueWatchdog]);

  // ------------------------------------------------------------------
  // Lifecycle
  // ------------------------------------------------------------------

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      destroy();
    };
  }, [destroy]);

  const takeFrameStats = useCallback(
    (): VadFrameStatsSnapshot => takeVadFrameStats(frameStatsRef.current),
    [],
  );

  return {
    init,
    feedAudio,
    flush,
    reset,
    // F9: previously `isLoadingRef.current` / `isReadyRef.current` -- reading
    // a ref here returns whatever it held during THIS render and never
    // changes on its own, so consumers never re-rendered on readiness. Now
    // backed by state.
    isLoading,
    isReady,
    error,
    takeFrameStats,
    dropBacklog,
    destroy,
  };
}
