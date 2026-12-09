/**
 * useSpeechOutput -- the ONE place that decides which backend speaks a reply
 * (Phase 5 of the voice cleanup).
 *
 *   output.backend: 'browser'  the device's own speechSynthesis. Starts almost
 *                              instantly.
 *   output.backend: a server engine ('pocket', THE DEFAULT since 2026-10-30, or
 *                              'kokoro'): the server synthesizes and streams PCM,
 *                              which the AudioWorklet queue plays. Which engine
 *                              is the server's business (voice.json); this hook
 *                              only asks isServerTts.
 *
 * BROWSER SURFACES ONLY. Telegram voice notes are synthesized server-side and
 * headless (`channels/telegram.js` -> `ttsService.synthesize()`); there is no
 * `speechSynthesis` there, so kokoro remains mandatory on the server and nothing
 * outside the browser may read this setting.
 *
 * The hook deliberately exposes the SAME surface `useTtsPlayback` did, plus
 * `speak()`. That is what lets ChatPanel and AgentLane keep their existing
 * kokoro plumbing (the tts_* window listeners, the stop-signal sender) exactly as
 * it was -- the load-bearing deterministic playback path is untouched -- while
 * the backend decision lives here instead of being duplicated in two 900-line
 * components.
 *
 * On the browser backend `beginSession` and `enqueuePcmChunk` are NO-OPS: there
 * is no PCM, so a stray tts_started must not open an AudioContext for audio that
 * will never arrive.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTtsPlayback, type TtsAudioChunk } from './useTtsPlayback';
import { useOutputPublisher } from './ambient/useOutputPublisher';
import { createBrowserSpeechEngine, type BrowserSpeechEngine } from '../lib/browserSpeech';
import {
  dispatchBrowserTtsEvent, isTtsEventForSource, publishSpeechActivity, subscribeSpeechStop,
  CUE_ACTIVITY_START_REASON, CUE_ACTIVITY_END_REASON,
  type TtsEventSource, type TtsLifecycleEvent,
} from '../lib/tts-event-source';
import { voiceLog } from '../lib/voiceLog';
import { playCueUrl } from '../lib/chime';

export type { TtsBackend } from '../lib/ttsEngines';
import type { TtsBackend } from '../lib/ttsEngines';
import { isServerTts } from '../lib/ttsEngines';

/** The reports a speech session can produce. Only `tts_started` opens the
 *  session; the rest close it. `tts_idle` is kokoro-stream only: the reply is
 *  still being written but nothing is left to synthesize (a tool call is running),
 *  so the surface must stop claiming to talk -- otherwise it would hold the wake
 *  gate and trip the speech watchdog through every long tool call. */
const TTS_LIFECYCLE_EVENTS: TtsLifecycleEvent[] = ['tts_started', 'tts_done', 'tts_error', 'tts_idle'];

export interface UseSpeechOutputOptions {
  /** From CONFIG/voice.json `output.backend`. */
  backend: TtsBackend;
  /** Which surface is speaking; tags every lifecycle event it publishes. */
  source: TtsEventSource;
  /** 0-100, as the Voice panel stores it. */
  volume: number;
  /** 0.5-2.0; the kokoro speed and the browser utterance rate are the same knob. */
  speed: number;
  /** BCP-47; picks the device voice on the browser backend. */
  language: string;
  /** The socket's tts_speak sender (kokoro only). */
  speakMessage: (
    text: string,
    messageId: string,
    ttsSessionId: string,
    options?: { autoPlay?: boolean },
  ) => void;
}

export interface UseSpeechOutputReturn {
  backend: TtsBackend;
  /** Speak text on the active backend. Empty text is ignored. Silences a live
   *  stream first: a replay must not interleave with the reply being read. */
  speak(text: string, messageId: string, options?: { autoPlay?: boolean }): void;
  /**
   * Browser backend, `output.autoplayMode: 'live'`: speak one sentence the
   * server sent as `speech_piece`. Pieces of one `run` queue behind the
   * utterance in progress. A DIFFERENT run number starts a new run and drops
   * whatever the last run still had queued. After `stop()` the rest of the run
   * the user stopped is dropped. Ignored on kokoro (the server speaks there).
   */
  speakPiece(text: string, run: number): void;
  /** Stop speaking now, on whichever backend is active. */
  stop(): void;
  /** Prepare the active backend during a user gesture. */
  warmUp(): void;
  isPlaying: boolean;
  /**
   * This surface is talking: a speech session is open OR audio is draining --
   * the same value the wake gate reads, changed only on transitions. Unlike
   * `isPlaying` it stays true while kokoro synthesizes and across the hand-off
   * between two browser utterances, so a stop control keyed on it does not
   * flicker back to "play" mid-reply.
   */
  speaking: boolean;
  // --- kokoro playback plumbing, no-ops on the browser backend --------------
  beginSession(ttsSessionId: string): void;
  /**
   * Play one pre-rendered cue file, publishing speech activity so the wake
   * agent's reply gate can see it. Resolves false if it could not play, so the
   * caller falls back to the beep.
   */
  playCueFile(url: string): Promise<boolean>;
  enqueuePcmChunk(chunk: TtsAudioChunk): void;
  setStopSignalSender(sender: ((ttsSessionId: string) => void) | null): void;
  getCurrentSessionId(): string | null;
  isSessionStopped(ttsSessionId: string): boolean;
}

function nextTtsSessionId(): string {
  return `tts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * How long this surface may claim to be talking while NOTHING happens.
 *
 * "Is this surface talking" is `sessionOpen || isPlaying`, and BOTH halves close
 * only on an event that can fail to arrive. The server guards its `tts_done` AND
 * its `tts_error` with `if (!signal.aborted)`, so an aborted stream reports
 * nothing at all; and `isPlaying` clears only on a `state` message from the
 * AudioWorklet, which stops posting the moment its AudioContext is not running.
 * Either one sticking latches the flag for the LIFE OF THE PAGE, and the wake
 * agent's reply gate reads exactly this flag to decide when to re-arm the
 * microphone.
 *
 * Measured on the owner's machine 2026-08-27: `speaking=true reason=speak:kokoro`
 * at 23:21:39, no `false` ever published, and the wake session still reporting
 * `stillActive=true` thirteen minutes later -- after which every later turn spent
 * the full reply-wait (4 x 90 s) before the microphone came back.
 *
 * A PCM chunk resets it, so this bounds "nothing is happening" rather than "how
 * long an answer may be" -- a genuinely long reply keeps feeding and never trips.
 * The only cost is on the browser backend, which streams no chunks: a single
 * device utterance longer than this is force-closed. That is the right trade
 * against a microphone that never comes back.
 */
export const SPEECH_WATCHDOG_MS = 120_000;

export function useSpeechOutput(options: UseSpeechOutputOptions): UseSpeechOutputReturn {
  const { backend, source, volume, speed, language, speakMessage } = options;
  const playback = useTtsPlayback(volume);
  const [browserSpeaking, setBrowserSpeaking] = useState(false);
  /**
   * IS THIS SURFACE TALKING -- the signal the wake gate reads (see
   * publishSpeechActivity in lib/tts-event-source). Two halves, because each alone
   * lies in a way that has cost a bug:
   *
   *   sessionOpen -- a speech session was asked for and has not reported finishing.
   *                  Needed because on the kokoro path NOTHING is playing yet
   *                  during synthesis, and a gate that waited for sound re-armed
   *                  the wake detector in that gap and then heard the answer.
   *   isPlaying   -- audio is still draining (the playback worklet, or the device
   *                  actually speaking). Needed because kokoro's `tts_done` means
   *                  the SERVER finished SENDING: a cached 30 s answer arrives in
   *                  about a second with 29 s still queued.
   *
   * Kept in refs and published imperatively rather than derived from state; the
   * combined value is mirrored into `speaking` state only on a TRANSITION, so a
   * stop control can render it without a render per chunk boundary.
   */
  const sessionOpenRef = useRef(false);
  const [speaking, setSpeaking] = useState(false);
  const isPlayingRef = useRef(false);
  const publishedSpeakingRef = useRef(false);

  /**
   * The backstop for the two halves above. Armed whenever this surface starts
   * claiming to talk, reset by every chunk that proves audio is still arriving,
   * and cleared by any real close. On expiry it resets BOTH halves -- either can
   * be the stuck one, and neither is recoverable from here -- and publishes the
   * quiet itself rather than going through publishSpeaking, whose whole job is to
   * derive the value from the two refs this is overriding.
   */
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearWatchdog = useCallback(() => {
    if (watchdogRef.current === null) return;
    clearTimeout(watchdogRef.current);
    watchdogRef.current = null;
  }, []);
  const armWatchdog = useCallback(() => {
    clearWatchdog();
    watchdogRef.current = setTimeout(() => {
      watchdogRef.current = null;
      sessionOpenRef.current = false;
      isPlayingRef.current = false;
      if (publishedSpeakingRef.current === false) return;
      publishedSpeakingRef.current = false;
      setSpeaking(false);
      // LOUD: a fired watchdog means a terminal event was lost, and the trace is
      // the only place that will ever say so.
      voiceLog('speech watchdog FIRED -- forcing this surface quiet', {
        source, ms: SPEECH_WATCHDOG_MS,
      });
      publishSpeechActivity(source, false, 'watchdog');
    }, SPEECH_WATCHDOG_MS);
  }, [clearWatchdog, source]);

  // `source` directly rather than the mirror below: the engine callbacks need the
  // mirror because they are installed once for the hook's lifetime, but this is
  // called from render-scoped callbacks, and reading the mirror here made the ref
  // both captured and reassigned, which the compiler rules reject.
  const publishSpeaking = useCallback((reason: string) => {
    const speaking = sessionOpenRef.current || isPlayingRef.current;
    if (publishedSpeakingRef.current === speaking) return;
    publishedSpeakingRef.current = speaking;
    setSpeaking(speaking);
    publishSpeechActivity(source, speaking, reason);
    if (speaking) armWatchdog();
    else clearWatchdog();
  }, [armWatchdog, clearWatchdog, source]);

  /** A speech session opened or closed. */
  const markSpeechActivity = useCallback((open: boolean, reason: string) => {
    sessionOpenRef.current = open;
    publishSpeaking(reason);
  }, [publishSpeaking]);

  /**
   * useTtsPlayback returns a FRESH object every render (its individual callbacks
   * are memoised, the container is not). Depending on the container would make
   * everything here change identity every render, and the surfaces' window
   * listeners re-register on each one -- which is a window, however small, in
   * which a tts_* event lands on nothing. Depend on the callbacks instead.
   */
  const {
    beginSession: playbackBeginSession,
    enqueuePcmChunk: playbackEnqueuePcmChunk,
    stop: playbackStop,
    warmUp: playbackWarmUp,
    setStopSignalSender,
    getCurrentSessionId,
    isSessionStopped,
  } = playback;

  /**
   * Latest-value mirrors for the engine callbacks, which are installed once and
   * live for the hook's lifetime: reading them from a closure would pin the
   * source/backend of the render that created the engine.
   */
  const sourceRef = useRef(source);
  useEffect(() => { sourceRef.current = source; });

  const engineRef = useRef<BrowserSpeechEngine | null>(null);
  const getEngine = useCallback((): BrowserSpeechEngine => {
    if (!engineRef.current) {
      engineRef.current = createBrowserSpeechEngine({
        onStart: (sessionId) => {
          setBrowserSpeaking(true);
          dispatchBrowserTtsEvent(sourceRef.current, 'tts_started', sessionId);
        },
        onEnd: (sessionId, reason) => {
          setBrowserSpeaking(false);
          voiceLog('browser TTS end', { sessionId, reason });
          dispatchBrowserTtsEvent(sourceRef.current, 'tts_done', sessionId);
          // A live stream's next piece. Never after a cancel: that was a stop or
          // a newer speak, and both silence the stream.
          if (reason !== 'cancelled') speakNextBrowserPieceRef.current();
        },
        onError: (sessionId, message) => {
          setBrowserSpeaking(false);
          // Fail loud and stop, as the server does on a fatal piece: reading on
          // past a hole would present a partial answer as the whole one.
          browserQueueRef.current = [];
          console.error('[Speech] browser synthesis failed:', message);
          dispatchBrowserTtsEvent(sourceRef.current, 'tts_error', sessionId, {
            message: `Browser speech failed: ${message}`,
          });
        },
      });
    }
    return engineRef.current;
  }, []);

  /** The browser-backend live run being spoken, or null. `silenced` is set by a
   *  stop, so the rest of that run is dropped. */
  const runRef = useRef<{ run: number; silenced: boolean } | null>(null);
  /** Browser backend: pieces waiting for the current utterance to finish. The
   *  engine cancels whatever is speaking on a new speak(), so it is fed one at a
   *  time from its own end report. */
  const browserQueueRef = useRef<string[]>([]);
  const silenceStream = useCallback(() => {
    if (runRef.current) runRef.current.silenced = true;
    browserQueueRef.current = [];
  }, []);

  const speakNow = useCallback((
    text: string,
    messageId: string,
    speakOptions?: { autoPlay?: boolean },
  ) => {
    if (!text || !text.trim()) return;
    const ttsSessionId = nextTtsSessionId();
    // From HERE the surface counts as talking: on the kokoro path the first audio
    // is seconds away (synthesis), and a gate that waited for sound would re-arm
    // the wake detector in the gap and then hear the answer.
    markSpeechActivity(true, `speak:${backend}`);

    if (isServerTts(backend)) {
      // Open the playback session BEFORE the request, so the first chunk plays
      // the moment it arrives.
      playbackBeginSession(ttsSessionId);
      speakMessage(text, messageId, ttsSessionId, speakOptions);
      return;
    }

    voiceLog('browser TTS speak', { chars: text.length, ttsSessionId, language });
    try {
      getEngine().speak({
        text,
        sessionId: ttsSessionId,
        lang: language,
        rate: speed,
        volume: Math.max(0, Math.min(1, volume / 100)),
      });
    } catch (err) {
      // Fail LOUD. Silently synthesizing server-side instead would hide a broken
      // device behind a two-second delay the user cannot explain.
      const message = (err as Error).message || 'unknown error';
      setBrowserSpeaking(false);
      console.error('[Speech] browser backend unavailable:', message);
      dispatchBrowserTtsEvent(sourceRef.current, 'tts_error', ttsSessionId, { message });
    }
  }, [backend, getEngine, language, markSpeechActivity, playbackBeginSession, speakMessage, speed, volume]);

  const speak = useCallback((
    text: string,
    messageId: string,
    speakOptions?: { autoPlay?: boolean },
  ) => {
    if (!text || !text.trim()) return;
    silenceStream();
    speakNow(text, messageId, speakOptions);
  }, [silenceStream, speakNow]);

  /** Browser backend: speak the next queued piece, if the device is free. */
  const speakNextBrowserPiece = useCallback(() => {
    const current = runRef.current;
    if (!current || current.silenced) return;
    if (engineRef.current?.isSpeaking()) return;
    const next = browserQueueRef.current.shift();
    if (next) speakNow(next, `live-${current.run}`, { autoPlay: true });
  }, [speakNow]);
  const speakNextBrowserPieceRef = useRef(speakNextBrowserPiece);
  useEffect(() => { speakNextBrowserPieceRef.current = speakNextBrowserPiece; });

  const speakPiece = useCallback((text: string, run: number) => {
    if (backend !== 'browser') {
      voiceLog('speech_piece ignored: backend is not browser', { backend, run });
      return;
    }
    if (!text || !text.trim()) return;
    let current = runRef.current;
    if (!current || current.run !== run) {
      current = { run, silenced: false };
      runRef.current = current;
      browserQueueRef.current = [];
    }
    if (current.silenced) return;
    browserQueueRef.current.push(text);
    speakNextBrowserPiece();
  }, [backend, speakNextBrowserPiece]);

  const stop = useCallback(() => {
    // Stop is the ONLY report an aborted kokoro answer produces: the server guards
    // both its tts_done and its tts_error with `if (!signal.aborted)`, so it sends
    // nothing at all. Without this the wake gate stayed latched "speaking" for the
    // whole page after a single Stop.
    markSpeechActivity(false, 'stop');
    silenceStream();
    if (backend === 'browser') {
      // cancel() reports the end itself: the browser may fire nothing at all.
      engineRef.current?.cancel();
      return;
    }
    playbackStop();
  }, [backend, markSpeechActivity, playbackStop, silenceStream]);

  // Answer a stop aimed at THIS surface. The wake agent raises one when the user
  // interrupts a reply with the wake word: it knows the interruption happened,
  // and this hook is the only thing that can actually silence the answer.
  useEffect(() => subscribeSpeechStop(source, (reason) => {
    voiceLog('speech stop requested', { source, reason });
    stop();
  }), [source, stop]);

  const warmUp = useCallback(() => {
    if (backend === 'browser') {
      getEngine().warmUp();
      return;
    }
    playbackWarmUp();
  }, [backend, getEngine, playbackWarmUp]);

  const beginSession = useCallback((ttsSessionId: string) => {
    if (backend === 'browser') return;   // no PCM to play
    playbackBeginSession(ttsSessionId);
  }, [backend, playbackBeginSession]);

  const enqueuePcmChunk = useCallback((chunk: TtsAudioChunk) => {
    if (backend === 'browser') return;
    // A chunk is the only PROOF the stream is still alive, so it is what the
    // watchdog measures against -- only when already armed, so a stray chunk
    // after a close cannot resurrect the timer.
    if (watchdogRef.current !== null) armWatchdog();
    playbackEnqueuePcmChunk(chunk);
  }, [armWatchdog, backend, playbackEnqueuePcmChunk]);

  // Switching backend mid-answer must silence the one that was talking, or two
  // voices overlap (and on the browser side nothing would ever stop it).
  const prevBackendRef = useRef<TtsBackend | null>(null);
  useEffect(() => {
    const previous = prevBackendRef.current;
    prevBackendRef.current = backend;
    if (previous === null || previous === backend) return;
    markSpeechActivity(false, 'backend-switch');
    silenceStream();
    if (previous === 'browser') engineRef.current?.cancel();
    else playbackStop();
  }, [backend, markSpeechActivity, playbackStop, silenceStream]);

  /**
   * A speech session is CLOSED by whichever end report arrives -- the server's
   * tts_done/tts_error on the kokoro path, or the browser engine's own (published
   * through the same tagged events). Only this surface's events count: both
   * surfaces publish onto the same window.
   *
   * Closing the session is NOT the same as having stopped talking; see the
   * publisher below, which also waits for the audio to drain.
   */
  useEffect(() => {
    const onLifecycle = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!isTtsEventForSource(source, detail)) return;
      if (e.type === 'tts_idle') {
        // The server owns the kokoro stream now; an idle only counts for the
        // session this surface is currently playing.
        if (detail?.ttsSessionId !== getCurrentSessionId()) return;
      }
      markSpeechActivity(e.type === 'tts_started', e.type);
    };
    for (const type of TTS_LIFECYCLE_EVENTS) window.addEventListener(type, onLifecycle);
    return () => {
      for (const type of TTS_LIFECYCLE_EVENTS) window.removeEventListener(type, onLifecycle);
    };
  }, [source, markSpeechActivity, getCurrentSessionId]);

  // An utterance survives the component that started it, so a leaked engine goes
  // on speaking into the next page.
  useEffect(() => () => {
    engineRef.current?.dispose();
    engineRef.current = null;
    // The timer outlives the component too, and its callback publishes onto a
    // window every surface shares.
    if (watchdogRef.current !== null) clearTimeout(watchdogRef.current);
    watchdogRef.current = null;
  }, []);

  const isPlaying = backend === 'browser' ? browserSpeaking : playback.isPlaying;

  // The draining half, tracked from whichever backend is speaking. Only
  // TRANSITIONS are published: a listener re-arming a microphone must not be woken
  // per audio chunk.
  useEffect(() => {
    isPlayingRef.current = isPlaying;
    publishSpeaking(isPlaying ? 'playing' : 'drained');
  }, [isPlaying, publishSpeaking]);

  /**
   * Ambient mode's third publisher, and the only one that is not a microphone.
   *
   * `isPlaying` above already covers BOTH backends, which is what makes the
   * ambient `speaking` state honest on either: kokoro contributes a real
   * waveform off the analyser tap, and `speechSynthesis` contributes the state
   * with no frames at all -- `readOutputFrame` reports `seq: 0` there, the
   * ambient signal leaves `signed` false, and the renderer falls back to a
   * declared gesture rather than drawing a flat line and calling it a voice.
   */
  useOutputPublisher({
    isPlaying,
    readOutputFrame: playback.readOutputFrame,
    readOutputLevel: playback.readOutputLevel,
  });

  /**
   * Play ONE pre-rendered cue file.
   *
   * IT GOES THROUGH THIS HOOK AND NOT `chime.ts`, and that is the whole point of
   * the function. A cue is the app SPEAKING near an armed wake detector: the
   * beep engine publishes no speech activity, so a cue played through it would
   * be audio the reply gate cannot see, and the detector would hear the app's
   * own voice and wake itself. Opening and closing a speech session around the
   * playback holds the detector disarmed exactly as a reply does -- while the
   * SHARED reasons it publishes under (`isCueActivityReason`) let the gate's
   * finished-decision tell the cue from the ANSWER, so the quiet after a cue is
   * not read as the reply ending (2026-08-27).
   *
   * It also SERIALIZES: one spoken thing at a time. Two rostered agents can
   * finish together, and two cues over each other is noise rather than feedback.
   *
   * Resolves false when the file could not be played, so the caller can fall
   * back to the beep. A missing cue must never be a thrown error in the voice
   * path -- it is a feedback sound.
   */
  const cueChainRef = useRef<Promise<void>>(Promise.resolve());
  const playCueFile = useCallback((url: string): Promise<boolean> => {
    const run = cueChainRef.current.then(async () => {
      // The SHARED cue reasons, never inline strings: the wake agent's reply
      // gate tells a cue from an answer by exactly these, so a drifted copy
      // here would make the app's own cue read as the reply starting.
      markSpeechActivity(true, CUE_ACTIVITY_START_REASON);
      try {
        // Through the SHARED, gesture-unlocked AudioContext, never a fresh
        // `new Audio()`. Measured on an iPhone (Brave, iOS 18.5) 2026-08-26:
        // the media element was refused by the autoplay policy outside a user
        // gesture, so every cue reported start and end on the SAME millisecond
        // and nothing was audible -- while the wake word, the routing and the
        // delivery had all worked. `lib/chime.ts` owns that context for exactly
        // this reason.
        return await playCueUrl(url, (options.volume ?? 80) / 100);
      } finally {
        // Always, even on a refusal: one unplayable file must not latch the
        // reply gate open and leave the wake agent deaf for the life of the page.
        markSpeechActivity(false, CUE_ACTIVITY_END_REASON);
      }
    });
    // The chain must survive a failed link: a rejected promise here would stop
    // every later cue on the page.
    cueChainRef.current = run.then(() => {}, () => {});
    return run.catch(() => false);
  }, [markSpeechActivity, options.volume]);

  return useMemo(() => ({
    backend,
    speak,
    speakPiece,
    stop,
    warmUp,
    isPlaying,
    speaking,
    beginSession,
    enqueuePcmChunk,
    setStopSignalSender,
    getCurrentSessionId,
    isSessionStopped,
    playCueFile,
  }), [backend, speak, speakPiece, stop, warmUp, isPlaying, speaking, beginSession, enqueuePcmChunk,
    setStopSignalSender, getCurrentSessionId, isSessionStopped, playCueFile]);
}
