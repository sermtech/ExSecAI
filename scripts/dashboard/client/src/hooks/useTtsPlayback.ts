import { useState, useRef, useCallback, useEffect } from 'react';
import { createTtsPlaybackController } from '../lib/ttsPlaybackController';
import { pcm16ToFloat32, resampleLinear } from '../lib/pcm';

/** A raw PCM16 TTS chunk as delivered by the chat socket (tts_audio event). */
export interface TtsAudioChunk {
  ttsSessionId: string;
  chunkId: string;
  sequence: number;
  /** Raw little-endian PCM16 bytes. Never transferred/detached here. */
  audioBuffer: ArrayBuffer;
  sampleRate: number;
  durationMs: number;
}

export interface UseTtsPlaybackReturn {
  beginSession(ttsSessionId: string): void;
  /** Feed one raw PCM16 chunk. Converted, session-gated, and queued to the
   * playback worklet. Chunks of a stopped/preempted session are dropped. */
  enqueuePcmChunk(chunk: TtsAudioChunk): void;
  /** Register the callback stop() uses to tell the server to abort the in-flight synthesis (tts_stop). */
  setStopSignalSender(sender: ((ttsSessionId: string) => void) | null): void;
  getCurrentSessionId(): string | null;
  /** True if this session id was stopped/preempted (its chunks must be discarded). */
  isSessionStopped(ttsSessionId: string): boolean;
  /** Pre-create the AudioContext + worklet. Call during a user gesture so auto-play works later. */
  warmUp(): void;
  stop(): void;
  pause(): void;
  resume(): void;
  isPlaying: boolean;
  isPaused: boolean;
  /** Newest time-domain frame off the output tap. `seq` 0 means no tap exists
   *  (browser backend), which the ambient bus reads as "no frames". */
  readOutputFrame(): { data: Float32Array; seq: number };
  /** RMS of the output tap, 0..1. Zero when there is no tap. */
  readOutputLevel(): number;
}

// Kokoro streams 24 kHz mono. Opening the AudioContext at this exact rate makes
// incoming samples map 1:1 to output frames, so the worklet stays a trivial
// pass-through queue and only a rate-refusing browser triggers a resample.
const TTS_SAMPLE_RATE = 24000;

/** Time-domain samples per read off the output tap. `fftSize` is twice this. */
const TAP_SAMPLES = 1024;
const WORKLET_URL = '/tts-playback.worklet.js';
const PROCESSOR_NAME = 'tts-playback-processor';

/** True when the context needs resuming. iOS uses a non-standard 'interrupted'
 * state (outside the TS AudioContextState union) alongside 'suspended'. */
function ctxIsPaused(ctx: AudioContext): boolean {
  const s = ctx.state as string;
  return s === 'suspended' || s === 'interrupted';
}

/**
 * Deterministic Web Audio streaming player for TTS (Option B, 2026-07-23).
 *
 * A single AudioWorklet (`public/tts-playback.worklet.js`) owns a sample queue
 * and drains it at the hardware rate. The main thread only decodes PCM16 ->
 * Float32 and posts it; on a producer stall the worklet outputs silence and
 * self-heals when more samples arrive. This replaces the old per-chunk
 * `source.start(nextStartTime)` audio-clock scheduling, whose underrun resets
 * and late-chunk drops were the source of the non-deterministic gaps.
 *
 * There is no client-side backpressure: the queue absorbs producer jitter, so
 * `tts_buffer_status` is gone. Stopped/preempted sessions are dropped by the
 * controller's denylist (never an accept-only-if-current-id gate, which dropped
 * legitimate chunks and killed long answers mid-stream).
 */
export function useTtsPlayback(volume: number = 80): UseTtsPlaybackReturn {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);

  const ctxRef = useRef<AudioContext | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const nodeRef = useRef<AudioWorkletNode | null>(null);
  const initRef = useRef<Promise<void> | null>(null);
  const pendingRef = useRef<Float32Array[]>([]);
  const controllerRef = useRef(createTtsPlaybackController());
  const sendStopSignalRef = useRef<((ttsSessionId: string) => void) | null>(null);

  /**
   * THE OUTPUT TAP -- an AnalyserNode on the gain, so ambient mode can draw the
   * voice you are actually hearing instead of a gesture standing in for it.
   *
   * Tapped AFTER the gain, because the point is to draw what left the speakers,
   * volume included. An analyser has no output connected to anything, so this
   * branch is a read and cannot double or delay the audio.
   *
   * KOKORO ONLY, and that is a hard limit rather than an omission: the browser
   * backend is `speechSynthesis`, which exposes no node to attach to. On that
   * backend `readOutputFrame` returns silence and the surface falls back to a
   * declared gesture, which is why `signed` exists on the ambient signal.
   *
   * Two buffers, not one. The bus hands `data` out BY REFERENCE and the reader
   * uses it inside the frame it asked in; computing the level into the same
   * array would rewrite a buffer somebody is mid-way through drawing.
   */
  const analyserRef = useRef<AnalyserNode | null>(null);
  const frameBufRef = useRef(new Float32Array(TAP_SAMPLES));
  const levelBufRef = useRef(new Float32Array(TAP_SAMPLES));
  const tapSeqRef = useRef(0);

  const debugLog = useCallback((event: string, data: Record<string, unknown> = {}) => {
    if (!(window as Window & { __EXSECAI_TTS_DEBUG__?: boolean }).__EXSECAI_TTS_DEBUG__) return;
    console.debug('[TTS Playback]', event, data);
  }, []);

  // Keep gain in sync with the volume prop.
  useEffect(() => {
    if (gainRef.current) gainRef.current.gain.value = volume / 100;
  }, [volume]);

  /** Post one Float32 chunk to the worklet, or park it until the node is ready. */
  const feedWorklet = useCallback((samples: Float32Array) => {
    const node = nodeRef.current;
    if (node) {
      node.port.postMessage({ type: 'write', samples: samples.buffer }, [samples.buffer]);
    } else {
      pendingRef.current.push(samples);
    }
  }, []);

  /**
   * Ensure the AudioContext + gain exist and the worklet module is loading.
   * Synchronous return of the context; the AudioWorkletNode is created
   * asynchronously (addModule) and any chunks that arrive first are parked in
   * pendingRef and flushed on ready.
   */
  const ensureContext = useCallback((): AudioContext => {
    if (!ctxRef.current || ctxRef.current.state === 'closed') {
      const ctx = new AudioContext({ sampleRate: TTS_SAMPLE_RATE });
      ctxRef.current = ctx;
      const gain = ctx.createGain();
      gain.gain.value = volume / 100;
      gain.connect(ctx.destination);
      gainRef.current = gain;
      nodeRef.current = null;

      // butler's numbers (web/visualiser.js#makeTap): 2048 gives 1024 time
      // samples in one read, and 0.2 rather than a heavier constant because the
      // ambient signal's own envelope follower owns the smoothing -- smoothing
      // twice is what makes a wave feel late.
      const analyser = ctx.createAnalyser();
      analyser.fftSize = TAP_SAMPLES * 2;
      analyser.smoothingTimeConstant = 0.2;
      gain.connect(analyser);
      analyserRef.current = analyser;

      // iOS parks a playback context in the NON-STANDARD 'interrupted' state
      // when another audio session takes focus; auto-resume from it or the
      // worklet never runs again.
      if (typeof ctx.addEventListener === 'function') {
        ctx.addEventListener('statechange', () => {
          if ((ctx.state as string) === 'interrupted') ctx.resume().catch(() => {});
        });
      }

      initRef.current = ctx.audioWorklet
        .addModule(WORKLET_URL)
        .then(() => {
          // Guard: a stop()/re-create may have replaced or closed this ctx
          // while addModule was in flight.
          if (ctxRef.current !== ctx || ctx.state === 'closed') return;
          const node = new AudioWorkletNode(ctx, PROCESSOR_NAME);
          node.connect(gainRef.current!);
          node.port.onmessage = (event: MessageEvent) => {
            const msg = event.data;
            if (msg && msg.type === 'state') setIsPlaying(!!msg.playing);
          };
          nodeRef.current = node;
          // Flush anything that arrived before the node existed.
          const pending = pendingRef.current;
          pendingRef.current = [];
          for (const samples of pending) {
            node.port.postMessage({ type: 'write', samples: samples.buffer }, [samples.buffer]);
          }
        })
        .catch((err) => {
          console.error('[TTS Playback] Failed to load playback worklet:', err);
        });
    }
    if (ctxIsPaused(ctxRef.current)) {
      ctxRef.current.resume().catch(() => {});
    }
    return ctxRef.current;
  }, [volume]);

  /** Drop the worklet queue + any parked chunks (stop / barge-in / new turn). */
  const clearQueue = useCallback(() => {
    pendingRef.current = [];
    if (nodeRef.current) nodeRef.current.port.postMessage({ type: 'clear' });
    setIsPlaying(false);
  }, []);

  const warmUp = useCallback(() => {
    ensureContext();
  }, [ensureContext]);

  const beginSession = useCallback((ttsSessionId: string) => {
    controllerRef.current.startSession(ttsSessionId);
    clearQueue();
    ensureContext(); // warm the worklet so first chunk plays immediately
    debugLog('session_begin', { ttsSessionId });
  }, [debugLog, clearQueue, ensureContext]);

  const enqueuePcmChunk = useCallback((chunk: TtsAudioChunk) => {
    let samples = pcm16ToFloat32(chunk.audioBuffer);
    // Session gate (denylist + adopt) via the controller. We drain the accepted
    // chunk immediately so the controller's internal queue never accumulates --
    // the worklet owns the real buffer now.
    const accepted = controllerRef.current.handleDecodedChunk({
      ttsSessionId: chunk.ttsSessionId,
      chunkId: chunk.chunkId,
      sequence: chunk.sequence,
      sampleRate: chunk.sampleRate,
      samples,
      durationMs: chunk.durationMs,
    });
    if (!accepted) {
      debugLog('chunk_dropped', { ttsSessionId: chunk.ttsSessionId, chunkId: chunk.chunkId });
      return;
    }
    controllerRef.current.shiftChunk();

    const ctx = ensureContext();
    if (ctx.sampleRate !== chunk.sampleRate) {
      samples = resampleLinear(samples, chunk.sampleRate, ctx.sampleRate);
    }
    feedWorklet(samples);
    setIsPlaying(true);
    debugLog('chunk_enqueued', { ttsSessionId: chunk.ttsSessionId, chunkId: chunk.chunkId });
  }, [debugLog, ensureContext, feedWorklet]);

  const stop = useCallback(() => {
    // Tell the server FIRST (while the session id is known) so the in-flight
    // synthesizeStream aborts and no further chunks are sent.
    const stoppedSessionId = controllerRef.current.getSnapshot().currentSessionId;
    if (stoppedSessionId && sendStopSignalRef.current) {
      sendStopSignalRef.current(stoppedSessionId);
    }
    controllerRef.current.endSession();
    clearQueue();
    nodeRef.current = null;
    initRef.current = null;
    if (ctxRef.current && ctxRef.current.state !== 'closed') {
      ctxRef.current.close().catch(() => {});
    }
    ctxRef.current = null;
    gainRef.current = null;
    setIsPaused(false);
    setIsPlaying(false);
  }, [clearQueue]);

  const pause = useCallback(() => {
    if (ctxRef.current && ctxRef.current.state === 'running') {
      ctxRef.current.suspend();
      setIsPaused(true);
    }
  }, []);

  const resume = useCallback(() => {
    if (ctxRef.current && ctxIsPaused(ctxRef.current)) {
      ctxRef.current.resume();
      setIsPaused(false);
    }
  }, []);

  const setStopSignalSender = useCallback((sender: ((ttsSessionId: string) => void) | null) => {
    sendStopSignalRef.current = sender;
  }, []);

  const getCurrentSessionId = useCallback(() => controllerRef.current.getSnapshot().currentSessionId, []);
  const isSessionStopped = useCallback((ttsSessionId: string) => controllerRef.current.isSessionStopped(ttsSessionId), []);

  // Teardown on unmount.
  useEffect(() => {
    return () => {
      if (nodeRef.current) {
        try { nodeRef.current.port.postMessage({ type: 'clear' }); } catch { /* ignore */ }
        nodeRef.current = null;
      }
      if (ctxRef.current && ctxRef.current.state !== 'closed') {
        ctxRef.current.close().catch(() => {});
      }
    };
  }, []);

  /**
   * The newest time-domain frame off the output tap, or all-zero when there is
   * no analyser (browser backend, or nothing has played yet).
   *
   * `seq` is 0 in that silent case ON PURPOSE: the bus contract says a reader
   * tells a new frame from a repeated one by the sequence number and never by
   * the contents, and `makeVoiceSignal` ignores `seq <= 0`. So a backend with no
   * tap reports "no frames" rather than a convincing flat line.
   */
  const readOutputFrame = useCallback((): { data: Float32Array; seq: number } => {
    const analyser = analyserRef.current;
    const buf = frameBufRef.current;
    if (!analyser) {
      buf.fill(0);
      return { data: buf, seq: 0 };
    }
    analyser.getFloatTimeDomainData(buf);
    tapSeqRef.current += 1;
    return { data: buf, seq: tapSeqRef.current };
  }, []);

  /** RMS of the same tap, 0..1. Its own buffer -- see the refs above. */
  const readOutputLevel = useCallback((): number => {
    const analyser = analyserRef.current;
    if (!analyser) return 0;
    const buf = levelBufRef.current;
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.sqrt(sum / buf.length);
  }, []);

  return { beginSession, enqueuePcmChunk, setStopSignalSender, getCurrentSessionId, isSessionStopped, warmUp, stop, pause, resume, isPlaying, isPaused, readOutputFrame, readOutputLevel };
}
