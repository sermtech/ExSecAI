import { useState, useRef, useCallback, useEffect } from 'react';
import { voiceLog } from '../lib/voiceLog';
import { acquireMicLiveness } from '../lib/micLiveness';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface UseAudioSessionOptions {
  /** Pre-recording ring buffer duration in ms (default 500). */
  preRecordingBufferMs: number;
  /** getUserMedia constraint: noise suppression (default true). */
  noiseSuppression: boolean;
  /** getUserMedia constraint: echo cancellation (default true). */
  echoCancellation: boolean;
  /** getUserMedia constraint: auto gain control (default true). */
  autoGainControl: boolean;
  /** Called with PCM Float32 audio data when recording is active. */
  onAudioData: (data: Float32Array, sampleRate?: number) => void;
  /** Called on mic or audio session error. */
  onError: (err: Error) => void;
  /**
   * Called ONCE when a recording that WAS delivering frames stops delivering
   * them -- see AUDIO_STALL_TIMEOUT_MS for the failure it exists for.
   *
   * Deliberately NOT `onError`: the track is alive and the session is fine, so
   * the whole failure surface that handler drives (turn released, wake agent
   * switched OFF, lease released) is the wrong response to something that
   * usually recovers by itself in a second. The consumer ends the TURN and says
   * so; it does not take the microphone down.
   */
  onAudioStall?: (detail: { sinceMs: number; audioContextState: string }) => void;
  /**
   * Called ONCE when a live track ENDS mid-session and a re-open begins (see
   * MIC_REACQUIRE_BACKOFF_MS). The consumer abandons the open turn -- its audio
   * is gone -- and keeps the session; the outcome arrives as
   * `onMicReconnected` or, after the last attempt, as `onError`.
   */
  onMicDropped?: () => void;
  /** The dropped microphone was re-opened; `attempt` is 1-based. */
  onMicReconnected?: (detail: { attempt: number }) => void;
}

export interface UseAudioSessionReturn {
  /** Initialize the mic session (getUserMedia + AudioContext). Async first call only. */
  initSession: () => Promise<void>;
  /** Start recording: flushes pre-buffer then forwards live audio. Near-instant if session is active. */
  startRecording: () => void;
  /** Stop recording: stops forwarding, keeps mic session alive. */
  stopRecording: () => void;
  /** True while audio is being forwarded to onAudioData. */
  isRecording: boolean;
  /** True while the mic session (AudioContext + stream) is alive. */
  isSessionActive: boolean;
  /** Get current smoothed audio level (0-1). Works even when not recording. */
  getAudioLevel: () => number;
  /**
   * The most recent raw mic frame, oldest sample first, plus a sequence number
   * that increments once per frame delivered. Empty (all zeros, seq 0) until
   * setWaveCapture(true) has been called AND the worklet has a full ring --
   * a reader tells a new frame from a repeated one by the SEQUENCE, not by the
   * contents, because a silent microphone legitimately delivers the same
   * samples twice. `data` is the live buffer and is overwritten in place; copy
   * it if it must outlive the next frame.
   */
  getWaveform: () => { data: Float32Array; seq: number };
  /**
   * Turn waveform frames on or off at the worklet. OFF by default and off again
   * on every new session: the frames exist for a visualiser that is usually not
   * on screen, and the microphone must cost exactly what it costs today when
   * nobody is looking. Safe before the session exists and after it is destroyed
   * -- with no worklet there is nothing to tell, and the next session starts
   * silent by construction.
   */
  setWaveCapture: (enabled: boolean) => void;
  /** Explicitly tear down the session. Called automatically on unmount. */
  destroySession: () => void;
  /** The live AudioContext's sampleRate, or null when no session is active
   * (diagnostics -- see usePhoenix.ts's throttled telemetry publisher). */
  getSampleRate: () => number | null;
  /** The live AudioContext's state ('running'/'suspended'/'closed'), or null
   * when no session is active (diagnostics). */
  getState: () => AudioContextState | null;
  /** The resolved mic track's settings (incl. its actual sampleRate), or
   * null when no session is active. One-shot diagnostic logging only -- not
   * polled. */
  getTrackSettings: () => MediaTrackSettings | null;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const TARGET_SAMPLE_RATE = 16000;

/**
 * How long a recording may produce NO audio frame before it is declared broken.
 * Frames are forwarded continuously while recording -- silence is still frames --
 * so an empty 3 seconds means the pipeline is dead, not that nobody spoke.
 */
const FIRST_FRAME_TIMEOUT_MS = 3000;

/**
 * How long a recording that WAS delivering frames may deliver none before the
 * microphone is declared stalled.
 *
 * The watchdog above guards only the OPEN and `noteAudioFrame` disarms it for
 * good, so until 2026-09-11 a microphone that went quiet MID-TURN had no witness
 * at all. `track.onended` does not cover it either: the track stays alive and it
 * is the AudioContext that stops pumping, which is what iOS does whenever
 * another audio session interrupts -- our own TTS playback, a call, a screen
 * lock. Measured on the owner's iPhone (CONFIG/phoenix-diag.log, 2026-09-11
 * 17:37:39Z-17:38:06Z): phase "capturing", audioState "suspended", framesTotal
 * frozen at 78 and framesDelta 0 for 27 seconds, while he spoke a whole
 * instruction into a live-looking microphone that recorded none of it.
 *
 * 2000 ms, against a frame cadence measured at 13-14 frames per 2 s on that same
 * device: a stall is ~13 missing frames, which no amount of ordinary jank or GC
 * produces. Lower and a backgrounded phone's timer throttling reports faults
 * that are not there; much higher and the user has already spoken a sentence
 * into nothing, which is the cost this exists to cut.
 */
const AUDIO_STALL_TIMEOUT_MS = 2000;

/** How often the stall is checked. An interval rather than a timer re-armed per
 *  frame: frames arrive ~6.7 times a second on this path, and a clearTimeout +
 *  setTimeout pair each time is real work on the one path that must stay cheap.
 *  The cost of the coarser clock is up to one tick of extra latency. */
const AUDIO_STALL_CHECK_MS = 500;

/**
 * Wait before each re-open of a microphone whose track ENDED mid-session: three
 * attempts, ~5 s in all, and only then the failure surface.
 *
 * Measured 2026-10-08 (docs/plans/2026-10-08-tts-priority-lazy-cues-mic-reacquire.md):
 * the owner runs Phoenix over Remote Desktop, where the only microphone is the
 * forwarded "Remote Audio" endpoint, and when that forwarding blipped the browser
 * reported `mic.track ENDED` and the wake agent switched itself off -- for a
 * device that was back moments later. A short first wait catches a blip; the
 * longer ones give a re-plugged or re-forwarded device time to appear.
 */
const MIC_REACQUIRE_BACKOFF_MS = [500, 1500, 3000] as const;

const MIC_ENDED_MESSAGE =
  'The microphone stream ended -- the browser or device dropped it. Switch the microphone back on to continue.';
const MIC_DENIED_MESSAGE =
  'Microphone access denied. Please allow microphone access in browser settings.';

/** A refused permission, carrying the DOMException's own name so a consumer can
 *  tell a REVOKED microphone -- never worth retrying -- from one that merely
 *  failed to deliver (the capture hook's stall rebuild retries only the latter). */
function micDeniedError(): Error {
  const err = new Error(MIC_DENIED_MESSAGE);
  err.name = 'NotAllowedError';
  return err;
}

/** Samples per waveform frame. Mirrors WAVE_FRAME_SAMPLES in
 *  `public/audio-processor.worklet.js`, which is the only writer. */
const WAVE_FRAME_SAMPLES = 512;

/** Check if AudioWorklet is available (missing on iOS Safari). */
function hasAudioWorklet(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.AudioContext !== 'undefined' &&
    typeof AudioWorkletNode !== 'undefined'
  );
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useAudioSession({
  preRecordingBufferMs,
  noiseSuppression,
  echoCancellation,
  autoGainControl,
  onAudioData,
  onError,
  onAudioStall,
  onMicDropped,
  onMicReconnected,
}: UseAudioSessionOptions): UseAudioSessionReturn {
  const [isRecording, setIsRecording] = useState(false);
  const [isSessionActive, setIsSessionActive] = useState(false);

  // Refs for stable access across callbacks
  const audioContextRef = useRef<AudioContext | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const audioLevelRef = useRef(0);
  /**
   * ONE buffer for the life of the hook, written in place by every wave frame.
   * A visualiser reads this at animation rate, so allocating a Float32Array per
   * frame would hand the garbage collector 20 buffers a second for a value that
   * is stale by the time it is collected.
   */
  const waveformRef = useRef(new Float32Array(WAVE_FRAME_SAMPLES));
  /** Incremented per frame written above. It is the ONLY way a reader can tell
   *  a fresh frame from a repeated one -- silence repeats legitimately. */
  const waveSeqRef = useRef(0);
  const actualSampleRateRef = useRef<number | undefined>(undefined);
  const mountedRef = useRef(true);
  const sessionActiveRef = useRef(false);
  const recordingRef = useRef(false);
  /** An open already in flight. A second caller joins it rather than building a
   *  second MediaStream and AudioContext -- see initSession. */
  const initPromiseRef = useRef<Promise<void> | null>(null);
  /**
   * Bumped by every destroy, so an open that was ALREADY IN FLIGHT can tell that
   * nobody wants what it is about to produce. Without it a destroy during the
   * permission prompt -- switching the wake agent off while the browser is still
   * asking -- returns a live MediaStream that is assigned AFTER the refs were
   * cleared: nothing can ever stop those tracks, and the browser shows a
   * recording microphone for the life of the page.
   */
  const openGenerationRef = useRef(0);
  /**
   * Armed when recording starts, disarmed by the first audio frame. Every setup
   * step succeeds on a suspended or interrupted AudioContext and NO frames ever
   * arrive, so silence is the only symptom: the UI shows a live microphone that
   * captures nothing, forever, with no error. Measured in real Chrome on a
   * suspended context: 0 frames in 3 seconds.
   */
  const firstFrameTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * The rolling half of the same guard, armed for as long as a recording runs.
   * `lastFrameAtRef` is null until the first frame of THIS recording arrives, so
   * a turn that never produced one is left to the open watchdog above rather
   * than reported twice.
   */
  const lastFrameAtRef = useRef<number | null>(null);
  const stallIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** True between reporting a stall and the frames coming back, so one outage
   *  produces one report rather than one per check. */
  const stalledRef = useRef(false);
  /**
   * The mic-liveness hold for THIS session, released by destroySession. It is
   * what keeps the SSE stream provider from pausing a hidden tab whose
   * microphone is open -- the channel a remote wake disarm arrives on
   * (lib/micLiveness.ts has the measured incident). A ref holding the release
   * rather than a boolean, so double-destroy stays a no-op.
   */
  const micLivenessReleaseRef = useRef<(() => void) | null>(null);
  /** A dropped track is being re-opened. The frame watchdogs stand down while it
   *  is -- the re-open owns the fault -- and a second 'ended' does not start a
   *  second loop. */
  const reacquiringRef = useRef(false);

  // MediaRecorder fallback refs (iOS Safari)
  const visibilityHandlerRef = useRef<(() => void) | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const usingFallbackRef = useRef(false);
  const fallbackPreBufferRef = useRef<{ data: Float32Array; rate: number | undefined }[]>([]);
  const fallbackPreBufferSamplesRef = useRef(0);

  // Keep callback refs current
  const onAudioDataRef = useRef(onAudioData);
  const onErrorRef = useRef(onError);
  const onAudioStallRef = useRef(onAudioStall);
  const onMicDroppedRef = useRef(onMicDropped);
  const onMicReconnectedRef = useRef(onMicReconnected);
  onAudioDataRef.current = onAudioData;
  onErrorRef.current = onError;
  onAudioStallRef.current = onAudioStall;
  onMicDroppedRef.current = onMicDropped;
  onMicReconnectedRef.current = onMicReconnected;

  // Track config for worklet configuration
  const preRecordingBufferMsRef = useRef(preRecordingBufferMs);
  preRecordingBufferMsRef.current = preRecordingBufferMs;

  // ------------------------------------------------------------------
  // Teardown
  // ------------------------------------------------------------------

  const destroySession = useCallback(() => {
    // FIRST, so an open still awaiting getUserMedia abandons its stream instead
    // of installing it into refs this call is about to clear.
    openGenerationRef.current++;
    // A re-open sleeping in its backoff sees the bumped generation and stops;
    // cleared here so the NEXT session's drop is not refused as already handled.
    reacquiringRef.current = false;
    // The microphone is no longer held, so the stream provider may pause a
    // hidden tab again. Idempotent, and null when the session never finished
    // opening.
    micLivenessReleaseRef.current?.();
    micLivenessReleaseRef.current = null;
    // Ending an outage by tearing the session down is not the audio coming back:
    // cleared silently so noteAudioFrame below does not write a false
    // 'mic.audio RECOVERED' -- the capture hook's stall rebuild destroys a
    // stalled session on purpose, and the trace is the owner's only record.
    stalledRef.current = false;
    noteAudioFrame();   // disarm the no-audio watchdog: there is nothing to watch
    stopStallWatch();   // ...and the rolling one, which noteAudioFrame just re-based
    // Remove the iOS visibility auto-resume listener (added per session).
    if (visibilityHandlerRef.current) {
      document.removeEventListener('visibilitychange', visibilityHandlerRef.current);
      visibilityHandlerRef.current = null;
    }
    // Worklet cleanup
    if (workletNodeRef.current) {
      workletNodeRef.current.port.postMessage({ type: 'stop' });
      workletNodeRef.current.disconnect();
      workletNodeRef.current = null;
    }

    if (sourceRef.current) {
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }

    // MediaRecorder fallback cleanup
    if (mediaRecorderRef.current) {
      if (mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          /* ignore */
        }
      }
      mediaRecorderRef.current = null;
    }

    // Stop all tracks (releases mic)
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }

    // Close AudioContext
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }

    audioLevelRef.current = 0;
    // The last frame of a dead microphone is not a reading. A reader polling
    // this buffer would otherwise go on drawing the final 32ms of the previous
    // session forever, which looks exactly like a live silent room.
    waveformRef.current.fill(0);
    actualSampleRateRef.current = undefined;
    usingFallbackRef.current = false;
    fallbackPreBufferRef.current = [];
    fallbackPreBufferSamplesRef.current = 0;
    sessionActiveRef.current = false;
    recordingRef.current = false;

    if (mountedRef.current) {
      setIsSessionActive(false);
      setIsRecording(false);
    }
  }, []);

  // ------------------------------------------------------------------
  // Worklet path (Chrome, Firefox, desktop Safari)
  // ------------------------------------------------------------------

  /** A frame arrived: the pipeline is alive. Disarms the OPEN watchdog for good
   *  and re-bases the rolling one, which is armed for the whole recording. */
  function noteAudioFrame(): void {
    if (firstFrameTimerRef.current) {
      clearTimeout(firstFrameTimerRef.current);
      firstFrameTimerRef.current = null;
    }
    lastFrameAtRef.current = Date.now();
    if (stalledRef.current) {
      stalledRef.current = false;
      voiceLog('mic.audio RECOVERED', { audioContextState: audioContextRef.current?.state });
    }
  }

  /**
   * One check of the rolling guard. Separate from the interval that calls it so
   * the whole decision reads in one place: has this recording ever produced a
   * frame, has it stopped, and have we already said so.
   *
   * It ALWAYS attempts a resume, including on a context that reports 'running'.
   * A resume on a healthy context is a no-op, and the state this code can see is
   * not reliably the state the audio hardware is in -- iOS reports the
   * non-standard 'interrupted' for some of these and plain 'running' for others
   * while delivering nothing.
   */
  function checkAudioStall(): void {
    if (!recordingRef.current) return;
    if (reacquiringRef.current) return;     // the re-open owns this outage
    const last = lastFrameAtRef.current;
    if (last === null) return;              // the OPEN watchdog owns this case
    const sinceMs = Date.now() - last;
    if (sinceMs < AUDIO_STALL_TIMEOUT_MS) return;

    const audioContextState = String(audioContextRef.current?.state ?? '(none)');
    void audioContextRef.current?.resume().catch(() => {});
    if (stalledRef.current) return;         // one outage, one report
    stalledRef.current = true;
    voiceLog('mic.AUDIO STALLED mid-turn', { sinceMs, audioContextState });
    onAudioStallRef.current?.({ sinceMs, audioContextState });
  }

  /** Arm the OPEN watchdog: the next frame must arrive within
   *  FIRST_FRAME_TIMEOUT_MS. Used by a recording's start and by a re-opened
   *  microphone, which is a new open in all but name. */
  function armFirstFrameWatch(): void {
    if (firstFrameTimerRef.current) clearTimeout(firstFrameTimerRef.current);
    firstFrameTimerRef.current = setTimeout(() => {
      firstFrameTimerRef.current = null;
      if (!recordingRef.current) return;      // stopped in the meantime
      if (reacquiringRef.current) return;     // the re-open owns this outage
      voiceLog('mic.NO AUDIO within 3s', { audioContextState: audioContextRef.current?.state });
      onErrorRef.current(new Error(
        'The microphone opened but no audio arrived. Audio may be blocked or interrupted -- try again.',
      ));
    }, FIRST_FRAME_TIMEOUT_MS);
  }

  function stopStallWatch(): void {
    if (stallIntervalRef.current) {
      clearInterval(stallIntervalRef.current);
      stallIntervalRef.current = null;
    }
    lastFrameAtRef.current = null;
    stalledRef.current = false;
  }

  async function initWorkletSession(stream: MediaStream): Promise<void> {
    const audioContext = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
    audioContextRef.current = audioContext;

    const actualRate = audioContext.sampleRate;
    actualSampleRateRef.current =
      actualRate !== TARGET_SAMPLE_RATE ? actualRate : undefined;

    // iOS uses a NON-STANDARD 'interrupted' AudioContext state (after another
    // audio session -- notably our own TTS playback -- takes audio focus, or on
    // backgrounding). The spec only defines 'suspended'; if we don't also
    // resume from 'interrupted', the worklet silently stops delivering mic
    // frames and never recovers (confirmed on iOS 18.5 via the diag beacon:
    // audioState:'interrupted', framesDelta:0). Cast because 'interrupted' is
    // outside the TS AudioContextState union.
    const isPaused = () => {
      const st = audioContext.state as string;
      return st === 'suspended' || st === 'interrupted';
    };
    if (isPaused()) {
      // NEVER await this. When Chrome's autoplay policy has not granted
      // activation, resume() stays PENDING INDEFINITELY -- it does not reject,
      // so the .catch() that used to be here could not help. Awaiting it hung
      // the entire microphone open, which the user saw as a button spinning
      // until the watchdog fired 15 seconds later. addModule works fine on a
      // suspended context, and the context starts as soon as activation
      // arrives, so this must not be a barrier.
      voiceLog('mic.audioContext resume requested', { state: audioContext.state });
      void audioContext
        .resume()
        .then(() => voiceLog('mic.audioContext resumed', { state: audioContext.state }))
        .catch((err) => voiceLog('mic.audioContext resume rejected', { message: String(err) }));
    }

    voiceLog('mic.addModule requested');
    await audioContext.audioWorklet.addModule('/audio-processor.worklet.js');
    voiceLog('mic.addModule loaded', { state: audioContext.state });

    const workletNode = new AudioWorkletNode(audioContext, 'audio-processor');
    workletNodeRef.current = workletNode;

    // Configure ring buffer size based on settings (use actual sample rate,
    // not TARGET_SAMPLE_RATE, since AudioContext may run at 48kHz)
    const ringBufferSamples = Math.round(
      audioContext.sampleRate * (preRecordingBufferMsRef.current / 1000),
    );
    workletNode.port.postMessage({
      type: 'configure',
      ringBufferSamples: Math.max(1600, ringBufferSamples), // min ~100ms
    });

    // Forwarding starts OFF (idle mode)
    workletNode.port.postMessage({ type: 'set-forwarding', forwarding: false });

    workletNode.port.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === 'audio') {
        // Forwarded audio chunk -- only arrives when recording
        noteAudioFrame();
        onAudioDataRef.current(
          new Float32Array(msg.buffer),
          actualSampleRateRef.current,
        );
      } else if (msg.type === 'prebuffer') {
        // Pre-recording buffer flush -- send as first chunk when starting
        const preBuffer = new Float32Array(msg.buffer);
        if (preBuffer.length > 0) {
          noteAudioFrame();
        onAudioDataRef.current(preBuffer, actualSampleRateRef.current);
        }
      } else if (msg.type === 'level') {
        audioLevelRef.current = msg.level;
      } else if (msg.type === 'wave') {
        // Only arrives while setWaveCapture(true). The worklet posts exactly
        // WAVE_FRAME_SAMPLES and posts nothing at all when it has fewer, so
        // this write always replaces the whole buffer and never leaves a tail
        // of the previous frame behind.
        waveformRef.current.set(new Float32Array(msg.buffer));
        waveSeqRef.current++;
      }
    };

    // Auto-resume if the browser suspends OR (iOS) interrupts the AudioContext
    // -- e.g. tab backgrounded, or another audio session / our TTS playback
    // took focus. Without the 'interrupted' case, iOS never recovers the mic.
    const resumeIfPaused = () => {
      if (isPaused() && sessionActiveRef.current) {
        audioContext.resume().catch(() => {});
      }
    };
    audioContext.addEventListener('statechange', resumeIfPaused);
    // iOS often only re-fires a recoverable state on the next visibility/gesture
    // change rather than a statechange, so also retry when the page returns.
    const onVisible = () => { if (document.visibilityState === 'visible') resumeIfPaused(); };
    document.addEventListener('visibilitychange', onVisible);
    visibilityHandlerRef.current = onVisible;

    const source = audioContext.createMediaStreamSource(stream);
    sourceRef.current = source;
    source.connect(workletNode);
  }

  // ------------------------------------------------------------------
  // MediaRecorder fallback path (iOS Safari)
  // ------------------------------------------------------------------

  async function initFallbackSession(stream: MediaStream): Promise<void> {
    usingFallbackRef.current = true;
    let consecutiveDecodeFailures = 0;
    const MAX_DECODE_FAILURES = 5;

    const mimeType =
      ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(
        (t) => MediaRecorder.isTypeSupported(t),
      ) || '';

    const recorder = new MediaRecorder(stream, {
      mimeType: mimeType || undefined,
      audioBitsPerSecond: 64000,
    });
    mediaRecorderRef.current = recorder;

    const maxPreBufferSamples = Math.round(
      TARGET_SAMPLE_RATE * (preRecordingBufferMsRef.current / 1000),
    );

    recorder.ondataavailable = async (event: BlobEvent) => {
      if (event.data.size === 0) return;

      if (consecutiveDecodeFailures >= MAX_DECODE_FAILURES) {
        console.warn(
          '[AudioSession] Too many decode failures, stopping MediaRecorder',
        );
        if (
          mediaRecorderRef.current &&
          mediaRecorderRef.current.state !== 'inactive'
        ) {
          try {
            mediaRecorderRef.current.stop();
          } catch {
            /* ignore */
          }
        }
        onErrorRef.current(
          new Error(
            'Audio decoding failed repeatedly. Please try a different browser.',
          ),
        );
        return;
      }

      let tempCtx: AudioContext | null = null;
      try {
        const arrayBuffer = await event.data.arrayBuffer();
        const WebkitAudioCtx = (window as unknown as Record<string, unknown>).webkitAudioContext as typeof AudioContext | undefined;
        tempCtx = new (window.AudioContext || WebkitAudioCtx!)();
        const audioBuffer = await tempCtx.decodeAudioData(arrayBuffer);

        consecutiveDecodeFailures = 0;

        const channelData = audioBuffer.getChannelData(0);
        const sourceSampleRate = audioBuffer.sampleRate;

        // Compute audio level
        let sumSquares = 0;
        for (let i = 0; i < channelData.length; i++) {
          sumSquares += channelData[i] * channelData[i];
        }
        const rms = Math.sqrt(sumSquares / channelData.length);
        audioLevelRef.current = Math.min(1, rms * 10);

        const rate =
          sourceSampleRate !== TARGET_SAMPLE_RATE
            ? sourceSampleRate
            : undefined;

        if (recordingRef.current) {
          // Forward audio data
          noteAudioFrame();
        onAudioDataRef.current(channelData, rate);
        } else {
          // Fill pre-buffer (circular eviction)
          fallbackPreBufferRef.current.push({ data: channelData, rate });
          fallbackPreBufferSamplesRef.current += channelData.length;
          while (
            fallbackPreBufferSamplesRef.current > maxPreBufferSamples &&
            fallbackPreBufferRef.current.length > 1
          ) {
            const evicted = fallbackPreBufferRef.current.shift()!;
            fallbackPreBufferSamplesRef.current -= evicted.data.length;
          }
        }
      } catch (err) {
        consecutiveDecodeFailures++;
        console.warn('[AudioSession] MediaRecorder decode error:', err);
      } finally {
        if (tempCtx) {
          tempCtx.close().catch(() => {});
        }
      }
    };

    recorder.onerror = (event: Event) => {
      const errorEvent = event as ErrorEvent;
      onErrorRef.current(
        new Error(errorEvent.message || 'MediaRecorder error'),
      );
    };

    recorder.start(500); // 500ms timeslice
  }

  // ------------------------------------------------------------------
  // A track that dies mid-session
  // ------------------------------------------------------------------

  /**
   * A LIVE TRACK CAN DIE MID-SESSION -- a Bluetooth headset switching profiles
   * during long TTS playback, another application taking the device, an OS
   * privacy revoke, Remote Desktop's microphone forwarding blipping. Nothing
   * else reports it: the no-audio watchdog only guards the OPEN and is disarmed
   * for good by the first frame, so without this the session sat "armed" over a
   * dead microphone -- pill green, zero frames reaching the detector, five
   * "hey jarvis" into nothing (owner case, 2026-08-28).
   *
   * An ACTIVE session re-opens the microphone before anything is reported (see
   * MIC_REACQUIRE_BACKOFF_MS); a track that dies while the session is still
   * being built goes straight to onError, as before.
   *
   * 'ended' ONLY, never 'mute': mute is transient by design, and our own
   * destroySession calls track.stop(), which per spec does NOT fire 'ended' --
   * the stale() guard covers the race where an old generation's track dies
   * after a new open began.
   */
  function watchTrackEnd(
    stream: MediaStream,
    constraints: MediaStreamConstraints,
    stale: () => boolean,
  ): void {
    for (const track of stream.getAudioTracks()) {
      track.onended = () => {
        if (stale()) return;
        voiceLog('mic.track ENDED -- the browser or device dropped the stream');
        if (!sessionActiveRef.current) {
          onErrorRef.current(new Error(MIC_ENDED_MESSAGE));
          return;
        }
        if (reacquiringRef.current) return;
        void reacquireMic(constraints, stale);
      };
    }
  }

  /**
   * Re-open a dropped microphone with the constraints it was opened with, up to
   * MIC_REACQUIRE_BACKOFF_MS.length times. The session stays ACTIVE throughout
   * -- the AudioContext, the worklet and the mic-liveness hold are kept, only
   * the source is swapped -- so a consumer sees one abandoned turn
   * (onMicDropped) and then either a reconnect or, after the last attempt, the
   * same onError a drop always produced. A revoked permission is never retried.
   *
   * Every await is followed by the stale() question, as in initSession: a
   * destroy during the backoff stops the loop before another getUserMedia, and
   * a stream that arrives after one is stopped here because nothing else can
   * reach it.
   */
  async function reacquireMic(
    constraints: MediaStreamConstraints,
    stale: () => boolean,
  ): Promise<void> {
    reacquiringRef.current = true;
    onMicDroppedRef.current?.();
    try {
      for (let i = 0; i < MIC_REACQUIRE_BACKOFF_MS.length; i++) {
        const attempt = i + 1;
        await new Promise((resolve) => setTimeout(resolve, MIC_REACQUIRE_BACKOFF_MS[i]));
        if (stale()) {
          voiceLog('mic.reacquire CANCELLED -- session destroyed', { attempt });
          return;
        }
        voiceLog(`mic.reacquire attempt ${attempt}`, { afterMs: MIC_REACQUIRE_BACKOFF_MS[i] });
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
        } catch (err) {
          if (stale()) return;
          const name = err instanceof DOMException ? err.name : '';
          if (name === 'NotAllowedError') {
            voiceLog('mic.reacquire FAILED -- permission revoked, not retrying', { attempt });
            onErrorRef.current(micDeniedError());
            return;
          }
          voiceLog(`mic.reacquire attempt ${attempt} failed`, { name, message: String(err) });
          continue;
        }
        if (stale()) {
          voiceLog('mic.reacquire ABANDONED -- destroyed while re-opening');
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        installReacquiredStream(stream);
        watchTrackEnd(stream, constraints, stale);
        voiceLog('mic.reacquire OK', { attempt });
        onMicReconnectedRef.current?.({ attempt });
        return;
      }
      voiceLog('mic.reacquire FAILED -- giving up', { attempts: MIC_REACQUIRE_BACKOFF_MS.length });
      onErrorRef.current(new Error(MIC_ENDED_MESSAGE));
    } finally {
      // Only this session's flag: a destroy already cleared it, and a NEW
      // session's re-open may own it by now.
      if (!stale()) reacquiringRef.current = false;
    }
  }

  /** Swap a re-opened stream in under the live session. */
  function installReacquiredStream(stream: MediaStream): void {
    const dead = streamRef.current;
    streamRef.current = stream;
    if (dead) for (const track of dead.getTracks()) track.stop();
    if (usingFallbackRef.current) {
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          /* ignore */
        }
      }
      void initFallbackSession(stream);
    } else {
      sourceRef.current?.disconnect();
      const source = audioContextRef.current!.createMediaStreamSource(stream);
      sourceRef.current = source;
      source.connect(workletNodeRef.current!);
    }
    // A re-opened device that delivers nothing is the open's failure again, so
    // the open's watchdog is what guards it.
    if (recordingRef.current) {
      lastFrameAtRef.current = null;
      armFirstFrameWatch();
    }
  }

  // ------------------------------------------------------------------
  // Session initialization
  // ------------------------------------------------------------------

  const initSession = useCallback(async () => {
    if (sessionActiveRef.current) {
      voiceLog('mic.init skipped -- session already active');
      return;
    }
    // An open ALREADY IN FLIGHT must be joined, not raced. sessionActiveRef is
    // only set after the await, so without this a second press during a slow
    // open (which the capture hook's 15s watchdog actively invites) built a
    // second MediaStream and AudioContext, overwrote the refs, and orphaned the
    // first attempt's tracks -- the browser keeps showing "using your
    // microphone" for a stream destroySession can no longer reach, and after a
    // handful of presses Chrome's per-page AudioContext limit kills voice until
    // reload.
    if (initPromiseRef.current) {
      voiceLog('mic.init joined an open already in flight');
      return initPromiseRef.current;
    }
    voiceLog('mic.init start');
    const generation = openGenerationRef.current;
    /** Was this open abandoned while it was awaiting something? */
    const stale = () => openGenerationRef.current !== generation;
    const opening = (async () => {

      // iOS (Safari 17+, W3C Audio Session API): pin the AVAudioSession to
      // play-and-record BEFORE opening the mic, so later audio OUTPUT (our TTS)
      // beside the live input does NOT flip the session category and interrupt
      // capture (the confirmed iOS 'interrupted' failure). Runs inside the mic
      // gesture; no-op on browsers without navigator.audioSession.
      try {
        const nav = navigator as unknown as { audioSession?: { type?: string } };
        if (nav.audioSession) nav.audioSession.type = 'play-and-record';
      } catch {
        /* unsupported / read-only in this browser -- ignore */
      }

      try {
        voiceLog('mic.getUserMedia requested');
        // One object: a dropped track is re-opened with exactly these.
        const constraints: MediaStreamConstraints = {
          audio: {
            channelCount: 1,
            sampleRate: TARGET_SAMPLE_RATE,
            echoCancellation,
            noiseSuppression,
            autoGainControl,
          },
        };
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        voiceLog('mic.getUserMedia granted', { tracks: stream.getAudioTracks().length });
        if (stale()) {
          // Destroyed while the permission prompt was up. Stop the tracks HERE:
          // this stream was never installed, so destroySession cannot reach it.
          voiceLog('mic.init ABANDONED -- destroyed while opening');
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        streamRef.current = stream;

        // Re-opened if it dies mid-session, reported only if that fails -- see
        // watchTrackEnd.
        watchTrackEnd(stream, constraints, stale);

        if (hasAudioWorklet()) {
          voiceLog('mic.worklet session start');
          await initWorkletSession(stream);
          voiceLog('mic.worklet session ready');
        } else {
          voiceLog('mic.fallback session start');
          await initFallbackSession(stream);
          voiceLog('mic.fallback session ready');
        }

        // The same question again: loading the worklet module is a second await,
        // and by now the refs DO hold a live stream and context, so the ordinary
        // teardown is what cleans them up.
        if (stale()) {
          voiceLog('mic.init ABANDONED -- destroyed while the session was building');
          destroySession();
          return;
        }

        sessionActiveRef.current = true;
        // Published for the SSE stream provider: this tab now holds an open
        // microphone, so the connection carrying a remote disarm must not
        // pause on hidden.
        if (!micLivenessReleaseRef.current) {
          micLivenessReleaseRef.current = acquireMicLiveness();
        }
        if (mountedRef.current) {
          setIsSessionActive(true);
        }
      } catch (err) {
        destroySession();
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          voiceLog('mic.init FAILED', { message: MIC_DENIED_MESSAGE });
          onErrorRef.current(micDeniedError());
          return;
        }
        const message = err instanceof Error ? err.message : 'Failed to start microphone';
        voiceLog('mic.init FAILED', { message });
        onErrorRef.current(new Error(message));
      }
    })();
    initPromiseRef.current = opening;
    try {
      await opening;
    } finally {
      // Cleared whether it succeeded or failed, so a later press can retry.
      initPromiseRef.current = null;
    }
  // initWorkletSession and initFallbackSession are plain per-render functions;
  // listing them would change initSession's identity on every render, and
  // consumers put it in effect deps.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [echoCancellation, noiseSuppression, autoGainControl, destroySession]);

  // ------------------------------------------------------------------
  // Start / Stop recording
  // ------------------------------------------------------------------

  const startRecording = useCallback(() => {
    if (recordingRef.current) {
      voiceLog('mic.startRecording ignored -- already recording');
      return;
    }
    if (!sessionActiveRef.current) {
      voiceLog('mic.startRecording REFUSED -- no active session');
      return;
    }
    const ctxState = audioContextRef.current?.state;
    voiceLog('mic.startRecording', { audioContextState: ctxState ?? '(none)' });
    // Nothing else notices a pipeline that opened but delivers no audio.
    armFirstFrameWatch();

    // The rolling guard runs for the WHOLE recording. `lastFrameAtRef` starts
    // null so the two never report the same fault: until a first frame lands,
    // the timeout above owns it.
    stopStallWatch();
    stallIntervalRef.current = setInterval(checkAudioStall, AUDIO_STALL_CHECK_MS);

    if (ctxState && ctxState !== 'running') {
      // Try once more from inside the click that got us here -- this is the
      // moment activation is most likely to be granted. Still non-blocking.
      void audioContextRef.current?.resume()
        .then(() => voiceLog('mic.audioContext resumed at record', { state: audioContextRef.current?.state }))
        .catch(() => {});
    }

    recordingRef.current = true;

    if (workletNodeRef.current && !usingFallbackRef.current) {
      // Worklet path: atomically flush pre-buffer and enable forwarding
      // (single message avoids micro-gap between flush and forwarding enable)
      workletNodeRef.current.port.postMessage({
        type: 'flush-prebuffer',
        enableForwarding: true,
      });
    } else if (usingFallbackRef.current) {
      // Fallback path: flush the JS-side pre-buffer (with sampleRate)
      for (const entry of fallbackPreBufferRef.current) {
        noteAudioFrame();
        onAudioDataRef.current(entry.data, entry.rate);
      }
      fallbackPreBufferRef.current = [];
      fallbackPreBufferSamplesRef.current = 0;
    }

    if (mountedRef.current) {
      setIsRecording(true);
    }
  }, []);

  const stopRecording = useCallback(() => {
    stalledRef.current = false;   // stopping is not a recovery -- see destroySession
    noteAudioFrame();   // disarm the no-audio watchdog
    stopStallWatch();   // between turns there are no frames, and that is normal
    if (!recordingRef.current) return;

    recordingRef.current = false;

    if (workletNodeRef.current && !usingFallbackRef.current) {
      // Stop forwarding but keep the session alive
      workletNodeRef.current.port.postMessage({
        type: 'set-forwarding',
        forwarding: false,
      });
    }
    // Fallback path: recording flag is already false, ondataavailable will
    // start filling the pre-buffer again on the next chunk.

    if (mountedRef.current) {
      setIsRecording(false);
    }
  }, []);

  // ------------------------------------------------------------------
  // Audio level accessor
  // ------------------------------------------------------------------

  const getAudioLevel = useCallback(() => audioLevelRef.current, []);

  const getWaveform = useCallback(
    () => ({ data: waveformRef.current, seq: waveSeqRef.current }),
    [],
  );

  const setWaveCapture = useCallback((enabled: boolean) => {
    // No worklet means no session (or the iOS MediaRecorder fallback, which
    // decodes whole blobs and has no sample window to read). Nothing to tell,
    // and nothing to remember: a new session's worklet starts with frames off,
    // and the caller re-asks on the next state change.
    workletNodeRef.current?.port.postMessage({ type: 'set-wave', enabled });
  }, []);

  const getSampleRate = useCallback(
    () => audioContextRef.current?.sampleRate ?? null,
    [],
  );
  const getState = useCallback(
    () => audioContextRef.current?.state ?? null,
    [],
  );
  const getTrackSettings = useCallback(
    () => streamRef.current?.getAudioTracks()[0]?.getSettings() ?? null,
    [],
  );

  // ------------------------------------------------------------------
  // Lifecycle
  // ------------------------------------------------------------------

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      destroySession();
    };
  }, [destroySession]);

  // Reconfigure ring buffer when preRecordingBufferMs changes
  useEffect(() => {
    if (workletNodeRef.current && !usingFallbackRef.current && audioContextRef.current) {
      const sampleRate = audioContextRef.current.sampleRate;
      const ringBufferSamples = Math.round(
        sampleRate * (preRecordingBufferMs / 1000),
      );
      workletNodeRef.current.port.postMessage({
        type: 'configure',
        ringBufferSamples: Math.max(1600, ringBufferSamples),
      });
    }
  }, [preRecordingBufferMs]);

  return {
    initSession,
    startRecording,
    stopRecording,
    isRecording,
    isSessionActive,
    getAudioLevel,
    getWaveform,
    setWaveCapture,
    destroySession,
    getSampleRate,
    getState,
    getTrackSettings,
  };
}
