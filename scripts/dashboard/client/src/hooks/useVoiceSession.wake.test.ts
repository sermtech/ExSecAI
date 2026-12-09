// @vitest-environment jsdom
/**
 * Wake mode IO (Phase 4a, second half): the real wake detector wired into the
 * capture hook.
 *
 * The behaviour that matters most here is NEGATIVE: while armed, audio must go to
 * the wake detector and NOT to the server. That is what keeps speech local until
 * the user addresses the app, and it is invisible in the reducer -- the reducer
 * only says "no turn is open", and it is this file that has to not stream into
 * one anyway.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { VoiceSocket } from './useVoiceSession';
import { createGate, makeVoiceSocket as makeSocket, type TestGate } from '../lib/voiceTestKit';
import { ALL_TTS_SOURCES, subscribeSpeechStop, type TtsEventSource } from '../lib/tts-event-source';

/**
 * Every "stop talking" the session raises, by surface. The REAL contract
 * (`subscribeSpeechStop`, what `useSpeechOutput` answers), not a callback prop:
 * the hook performs the stop itself since 2026-10-18, so a consumer cannot forget
 * to wire it -- which is exactly what the composer microphone had done.
 */
function recordSpeechStops() {
  const stops: Array<{ source: TtsEventSource; reason: string }> = [];
  const unsubscribes = ALL_TTS_SOURCES.map((source) =>
    subscribeSpeechStop(source, (reason) => stops.push({ source, reason })));
  return { stops, release: () => { for (const u of unsubscribes) u(); } };
}

// --- microphone: capture the audio callback so a test can push frames --------
let onAudioData: ((data: Float32Array, rate?: number) => void) | null = null;
/**
 * The recorder. Asserted rather than ignored: the wake suite drives frames by
 * calling onAudioData directly, so nothing here noticed that the real hook never
 * started the microphone in wake mode at all -- a double flattering its
 * collaborator, for the second time in this cleanup.
 */
const audioStartRecording = vi.fn();
/** Stopping FORWARDING and releasing the DEVICE are different things, and the
 *  difference is the whole of "the browser still holds the microphone after the
 *  agent is off" -- so both are spied, and asserted against each other. */
const audioStopRecording = vi.fn();
const audioDestroySession = vi.fn();

vi.mock('./useAudioSession', () => ({
  useAudioSession: (opts: { onAudioData: (d: Float32Array, r?: number) => void }) => {
    onAudioData = opts.onAudioData;
    return {
      initSession: vi.fn(async () => {}),
      startRecording: audioStartRecording,
      stopRecording: audioStopRecording,
      isRecording: false,
      isSessionActive: true,
      getAudioLevel: () => 0,
      destroySession: audioDestroySession,
    };
  },
}));

const vadCallbacks: { onSpeechEnd?: () => void; onSpeechStart?: () => void } = {};
vi.mock('./useVad', () => ({
  useVad: (opts: { onSpeechEnd?: () => void; onSpeechStart?: () => void }) => {
    vadCallbacks.onSpeechEnd = opts.onSpeechEnd;
    vadCallbacks.onSpeechStart = opts.onSpeechStart;
    return {
      init: vi.fn(async () => {}), feedAudio: vi.fn(), flush: vi.fn(async () => {}),
      reset: vi.fn(), isLoading: false, isReady: true, error: null, destroy: vi.fn(),
      dropBacklog: vi.fn(),
      takeFrameStats: () => ({
        framesEnqueued: 0, framesProcessed: 0, skipped: 0, fallbackChunks: 0,
        maxScore: 0, longestRunMs: 0, misfires: 0,
      }),
    };
  },
}));

// --- wake detector: controllable, and records what it was fed ---------------
let wakeFires = false;
let wakeFedFrames = 0;
/** Force the next feeds to report this score. Barge-in gates on the SCORE
 *  rather than the detector's own `fired`, so a test must be able to set it. */
let wakeScoreOverride: number | null = null;
let wakeLoadFails = false;
const wakeReset = vi.fn();
/**
 * Set to hold a load open, so a test can change the threshold DURING it. The real
 * loader fetches three ONNX models, which takes long enough for a slider drag to
 * land inside that window -- and the code recorded the threshold it finished with
 * rather than the one it built with, so every later comparison said "already
 * correct" and the new value was ignored for the life of the page.
 */
let loadGate: TestGate | null = null;
function holdLoad() {
  loadGate = createGate();
  return loadGate;
}
/** The threshold each built detector was actually constructed with, in order. */
const builtThresholds: number[] = [];
const loadWakeWordDetector = vi.fn(async (_urls: unknown, opts?: { heads?: { threshold: number }[] }) => {
  if (loadGate) await loadGate.promise;
  if (wakeLoadFails) throw new Error('wake model failed to load');
  const built = opts?.heads?.[0]?.threshold ?? -1;
  builtThresholds.push(built);
  return {
    feed: async () => {
      wakeFedFrames++;
      if (wakeScoreOverride !== null) return { score: wakeScoreOverride, fired: false };
      return { score: wakeFires ? 0.9 : 0.1, fired: wakeFires };
    },
    reset: wakeReset,
  };
});

vi.mock('../lib/wakeWord', () => ({
  loadWakeWordDetector: (urls: unknown, opts: unknown) =>
    loadWakeWordDetector(urls, opts as { heads?: { threshold: number }[] }),
  WAKE_WORD_MODEL_URLS: { mel: 'm', embedding: 'e', wake: 'w' },
}));

// --- the sherpa engine double: a 'hit' detector (score 1 or 0, no score bar) --
/** The phrases each sherpa detector was built with, in order. */
const sherpaBuilt: string[][] = [];
/** When set, the sherpa load rejects with this message. */
let sherpaLoadError: string | null = null;
/** When set, every fed frame reports a hit on this phrase. */
let sherpaHit: string | null = null;
const loadSherpaWakeDetector = vi.fn(async ({ phrases }: { phrases: readonly string[] }) => {
  if (sherpaLoadError) throw new Error(sherpaLoadError);
  sherpaBuilt.push([...phrases]);
  return {
    kind: 'hit' as const,
    feed: async () => {
      wakeFedFrames++;
      return sherpaHit ? { score: 1, fired: true, phrase: sherpaHit } : { score: 0, fired: false };
    },
    reset: wakeReset,
  };
});
vi.mock('../lib/sherpaWake', () => ({
  loadSherpaWakeDetector: (opts: { phrases: readonly string[] }) => loadSherpaWakeDetector(opts),
}));

vi.mock('../lib/chime', () => ({ beep: vi.fn(), playChime: vi.fn(), getBeepCtx: () => null }));

const frame = () => new Float32Array(1280);

beforeEach(() => {
  onAudioData = null;
  audioStartRecording.mockClear();
  audioStopRecording.mockClear();
  audioDestroySession.mockClear();
  wakeFires = false;
  wakeFedFrames = 0;
  wakeScoreOverride = null;
  wakeLoadFails = false;
  loadGate = null;
  builtThresholds.length = 0;
  wakeReset.mockClear();
  loadWakeWordDetector.mockClear();
  loadSherpaWakeDetector.mockClear();
  sherpaBuilt.length = 0;
  sherpaLoadError = null;
  sherpaHit = null;
  vadCallbacks.onSpeechEnd = undefined;
  vadCallbacks.onSpeechStart = undefined;
});

afterEach(() => { vi.useRealTimers(); vi.resetModules(); });

async function importHook() {
  vi.resetModules();
  return (await import('./useVoiceSession')).useVoiceSession;
}

describe('the microphone actually runs', () => {
  it('starts the recorder when armed, before any wake word', async () => {
    // Wake mode opens the mic WITHOUT opening a turn. If the recorder is not
    // started, no audio frame is ever produced, the detector is never fed, and
    // the wake word can never fire -- the whole feature is inert.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    expect(audioStartRecording).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('listening');
  });

  it('still starts it for dictation, which opens a turn first', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'direct', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    expect(audioStartRecording).toHaveBeenCalledTimes(1);
  });
});

describe('switching a wake session off', () => {
  it('RELEASES the microphone rather than only muting it', async () => {
    // stopRecording stops FORWARDING; the MediaStream tracks stay live, so the
    // browser goes on showing "this tab is using your microphone" after the user
    // switched the agent off. Only destroySession stops the tracks, and until
    // this test nothing but an unmount ever called it -- and the wake agent is
    // mounted in Layout, which outlives every navigation.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    expect(audioDestroySession).not.toHaveBeenCalled();

    act(() => { result.current.pause(); });

    expect(audioStopRecording).toHaveBeenCalled();
    expect(audioDestroySession).toHaveBeenCalledTimes(1);
  });

  it('keeps it open when the caller is only re-arming', async () => {
    // The reducer sees one PAUSE for two different intentions, and only the
    // caller can tell them apart: the threshold re-arm in useWakeAgent pauses and
    // immediately starts again, and closing the device in between would cost a
    // second getUserMedia -- outside a user gesture, which is where iOS starts
    // AudioContexts suspended and the no-audio watchdog then fires.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    act(() => { result.current.pause({ keepMic: true }); });

    expect(audioStopRecording).toHaveBeenCalled();
    expect(audioDestroySession).not.toHaveBeenCalled();
  });

  it('leaves the composer microphone alone', async () => {
    // Scope guard. A cancelled dictation press holds the device the same way, but
    // that surface is not what this change is about and its lifetime is its
    // panel's -- widening this quietly would change every mic in the app.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'direct', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    act(() => { result.current.pause(); });

    expect(audioDestroySession).not.toHaveBeenCalled();
  });
});

describe('while armed', () => {
  it('feeds the wake detector and sends NOTHING to the server', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt, sendAudioBinary } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    // No turn was opened: nothing is streamed before the wake word.
    expect(startStt).not.toHaveBeenCalled();

    await act(async () => { onAudioData?.(frame(), 16000); });

    expect(wakeFedFrames).toBeGreaterThan(0);
    expect(sendAudioBinary).not.toHaveBeenCalled();
  });

  it('opens a turn once the wake word fires, and then streams', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt, sendAudioBinary } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });

    expect(startStt).toHaveBeenCalledTimes(1);

    // Now capturing: the same frames go to the server.
    wakeFires = false;
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(sendAudioBinary).toHaveBeenCalled();
  });

  it('keeps feeding the detector while capturing -- but only the STRICT gate can re-wake', async () => {
    // FLIPPED 2026-10-08 (design section 3.2): a detector fed nothing while
    // capturing is why "Hey Jarvis" could not rescue a turn that missed its end
    // phrase. It is fed now, under the barge-in gate, so the user's own speech
    // -- the loudest thing in the room -- still cannot restart the turn: the
    // detector's own verdict is NOT enough, the raised bar and the onset grace
    // apply.
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket, startStt, sendAudioBinary } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    const fedAtWake = wakeFedFrames;

    // Inside the onset grace, even a detector that says "fired" is ignored.
    await act(async () => { onAudioData?.(frame(), 16000); onAudioData?.(frame(), 16000); });
    wakeFires = false;
    expect(wakeFedFrames).toBeGreaterThan(fedAtWake);
    expect(startStt).toHaveBeenCalledTimes(1);
    // ...and the frames still reach the server: feeding is not diverting.
    expect(sendAudioBinary).toHaveBeenCalled();
    expect(result.current.voiceState).toBe('capturing');
  });
});

describe('a wake turn end to end', () => {
  it('ends the turn on a pause and re-arms the detector after the cooldown', async () => {
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket, startStt, stopStt } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(startStt).toHaveBeenCalledTimes(1);
    wakeFires = false;

    // The utterance ends.
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    expect(stopStt).toHaveBeenCalledTimes(1);
    // NOT re-opened -- a wake turn is one utterance, not continuous dictation.
    expect(startStt).toHaveBeenCalledTimes(1);

    // Its transcript arrives -- where it goes is the next test's business; this one
    // is about what happens AFTER it lands.
    await act(async () => {
      rerender({ s: { ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't' } } });
    });

    // THE SELF-WAKE GUARD. The transcript landing is when the AGENT starts
    // working, and its answer is then read aloud into the same room the
    // microphone is in. Waiting out the cooldown here is NOT enough to re-arm:
    // the detector stays off until the answer is reported finished.
    const fedAfterTranscript = wakeFedFrames;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames).toBe(fedAfterTranscript);

    // The reply is over: now the cooldown runs, and then it listens again.
    act(() => { result.current.notifyReplyFinished(); });
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames, 'still cooling down').toBe(fedAfterTranscript);

    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames).toBeGreaterThan(fedAfterTranscript);
  });

  it('re-arms on its own if nothing ever reports the reply finishing', async () => {
    // The consumer signal is the normal path; without a backstop a wedged reply
    // (or a consumer that forgets) would leave the agent deaf indefinitely.
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500, replyTimeoutMs: 3000,
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await act(async () => {
      rerender({ s: { ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't' } } });
    });

    const fedAfterTranscript = wakeFedFrames;
    // Nobody calls notifyReplyFinished. The reply-wait timeout plus the cooldown
    // is what brings it back.
    await act(async () => { await vi.advanceTimersByTimeAsync(3600); });
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames).toBeGreaterThan(fedAfterTranscript);
  });

  it('EXTENDS the reply wait while the consumer says the answer is still going', async () => {
    // The backstop used to fire REPLY_FINISHED unconditionally, so an answer that
    // outlived the window re-armed the detector into the app's own voice -- the
    // exact thing the 'speaking' state exists to prevent.
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    let replyActive = true;
    // A long cooldown so "it left 'speaking'" cannot be confused with "it has
    // already cooled down and re-armed".
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 5000, replyTimeoutMs: 1000,
        isReplyActive: () => replyActive,
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await act(async () => {
      rerender({ s: { ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't' } } });
    });
    expect(result.current.voiceState).toBe('speaking');

    // Two windows past the timeout, and still speaking.
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(result.current.voiceState).toBe('speaking');
    const fedWhileAnswering = wakeFedFrames;
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames).toBe(fedWhileAnswering);

    // The answer really ends: the next window expires and it re-arms.
    replyActive = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(result.current.voiceState).toBe('cooldown');
  });

  it('gives up extending after a bounded number of windows', async () => {
    // A "still speaking" signal that latches must not leave the agent deaf for the
    // life of the page. 1 window + 4 extensions, then it re-arms regardless.
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 5000, replyTimeoutMs: 1000,
        isReplyActive: () => true,                     // never clears
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await act(async () => {
      rerender({ s: { ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't' } } });
    });

    // Windows expire at 1 s..5 s; the four extensions are used up by 4 s.
    await act(async () => { await vi.advanceTimersByTimeAsync(4500); });
    expect(result.current.voiceState, 'still extending').toBe('speaking');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(result.current.voiceState, 'gave up and moved on').toBe('cooldown');
  });

  it('sends the transcript as a turn, not into a composer', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn(); const onTurn = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500, onDictate, onTurn,
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await act(async () => {
      rerender({ s: { ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't' } } });
    });

    expect(onTurn).toHaveBeenCalledWith('what time is it', expect.anything());
    expect(onDictate).not.toHaveBeenCalled();
  });
});

describe('between turns the microphone keeps running', () => {
  it('streams nothing while waiting for the transcript or cooling down', async () => {
    // Wake mode does NOT stop the microphone between turns -- it has to stay open
    // to hear the next wake word. So frames keep arriving with no turn open, and
    // they must not be sent into a closed one.
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket, sendAudioBinary } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });   // turn closed

    sendAudioBinary.mockClear();
    await act(async () => { onAudioData?.(frame(), 16000); });   // 'stopping'
    expect(sendAudioBinary).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    await act(async () => { onAudioData?.(frame(), 16000); });   // 'cooldown'
    expect(sendAudioBinary).not.toHaveBeenCalled();
  });
});

describe('two sessions on ONE socket', () => {
  it('a transcript reaches only the session whose turn it was', async () => {
    // The topology Phase 4 creates: the composer microphone and the hands-free
    // agent share the visible chat socket, and sttResult is broadcast on it. One
    // of those sinks SENDS what it receives, so mis-delivery is not cosmetic.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const dictated = vi.fn();
    const spoken = vi.fn();

    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => ({
        composer: useVoiceSession({
          socket: s, mode: 'ptt', sink: 'dictate', onDictate: dictated, onTurn: vi.fn(),
        }),
        agent: useVoiceSession({
          socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
          onDictate: vi.fn(), onTurn: spoken,
        }),
      }),
      { initialProps: { s: socket } },
    );

    // The composer opens a turn; the server echoes the id it was given.
    await act(async () => { await result.current.composer.start(); });
    const composerTurnId = startStt.mock.calls[0][0].turnId as number;
    expect(typeof composerTurnId).toBe('number');

    await act(async () => {
      rerender({ s: {
        ...socket,
        sttResult: { text: 'note to self', chunkId: 'c1', timestamp: 't', turnId: composerTurnId },
      } });
    });

    expect(dictated).toHaveBeenCalledWith('note to self', expect.anything());
    expect(spoken).not.toHaveBeenCalled();
  });

  it('shows only its OWN live captions', async () => {
    // The server attributes partials too, and it always has. The client used to
    // keep the text alone, so the hands-free agent's pill could display what the
    // composer's microphone was hearing, and vice versa.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();

    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => ({
        composer: useVoiceSession({
          socket: s, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
        }),
        agent: useVoiceSession({
          socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
          onDictate: vi.fn(), onTurn: vi.fn(),
        }),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.agent.start(); });      // armed, owns no turn
    await act(async () => { await result.current.composer.start(); });
    const composerTurnId = startStt.mock.calls[0][0].turnId as number;

    await act(async () => {
      rerender({ s: { ...socket, sttPeek: { text: 'half a sen', turnId: composerTurnId } } });
    });

    expect(result.current.composer.currentPeek).toBe('half a sen');
    expect(result.current.agent.currentPeek).toBe('');
  });

  it('does not let another turn FINALIZING wipe its own captions', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const mine = startStt.mock.calls[0][0].turnId as number;
    await act(async () => {
      rerender({ s: { ...socket, sttPeek: { text: 'mine', turnId: mine } } });
    });
    expect(result.current.currentPeek).toBe('mine');

    // THE SHAPE THE SOCKET ACTUALLY EMITS when another session's turn finalizes:
    // an EMPTY peek carrying THAT turn's id (see clearedPeekFor in lib/voiceTurn).
    // The version of this test that shipped used `{ text:'', turnId: mine + 5000 }`
    // -- a shape nothing emits -- and so passed against a socket that cleared
    // captions for everybody with `{ text:'', turnId: null }`.
    const { clearedPeekFor } = await import('../lib/voiceTurn');
    await act(async () => {
      rerender({ s: { ...socket, sttPeek: clearedPeekFor(mine + 5000) } });
    });
    expect(result.current.currentPeek).toBe('mine');
  });

  it('a session owning NO turn shows no captions at all, attributed or not', async () => {
    // 'armed' is not 'idle', and an unattributed partial (turnId null) is accepted
    // by whoever owns a turn -- so without this the hands-free pill could display
    // what the composer's microphone was hearing after a reconnect dropped the
    // attribution.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });   // armed, owns no turn
    await act(async () => {
      rerender({ s: { ...socket, sttPeek: { text: 'somebody else is dictating', turnId: null } } });
    });
    expect(result.current.currentPeek).toBe('');
  });

  it('ignores a transcript belonging to somebody else entirely', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'ptt', sink: 'dictate', onDictate, onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    await act(async () => {
      rerender({ s: {
        ...socket,
        sttResult: { text: 'not mine', chunkId: 'c9', timestamp: 't', turnId: 999999 },
      } });
    });

    expect(onDictate).not.toHaveBeenCalled();
  });

  it('ignores an end-of-turn verdict asked for by another session', async () => {
    const useVoiceSession = await importHook();
    const { socket, stopStt } = makeSocket();
    const { result, rerender } = renderHook(
      ({ v }: { v: { id: number; complete: boolean; p: number; turnId?: number } | null }) =>
        useVoiceSession({
          socket: { ...socket, turnVerdict: v }, mode: 'direct', sink: 'dictate',
          endpoint: 'smartturn', onDictate: vi.fn(), onTurn: vi.fn(),
        }),
      { initialProps: { v: null as { id: number; complete: boolean; p: number; turnId?: number } | null } },
    );

    await act(async () => { await result.current.start(); });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });

    // A "complete" verdict for a DIFFERENT turn must not end this one.
    await act(async () => { rerender({ v: { id: 1, complete: true, p: 0.99, turnId: 888888 } }); });
    expect(stopStt).not.toHaveBeenCalled();
  });
});

describe('two sessions cannot hold the ONE server stream at once', () => {
  /**
   * The connection has exactly one streaming session (server/lib/realtime-av.js),
   * so two client sessions capturing at once is not a race to tidy up -- it
   * mis-delivers. With matching configs the server no-ops the second stt_start
   * and keeps the first session's ownership, so the wake turn's audio landed in
   * the composer's stream and the spoken command was TYPED INTO THE COMPOSER.
   * FIRST-WINS: the holder keeps it and the loser is told, loudly.
   */
  it('a wake word firing while the composer dictates does NOT open a second turn', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const dictated = vi.fn();
    const spoken = vi.fn();

    const { result } = renderHook(() => ({
      composer: useVoiceSession({
        socket, mode: 'direct', sink: 'dictate', onDictate: dictated, onTurn: vi.fn(),
      }),
      agent: useVoiceSession({
        socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
        onDictate: vi.fn(), onTurn: spoken,
      }),
    }));

    // The hands-free agent is armed (no turn), then the user starts dictating.
    await act(async () => { await result.current.agent.start(); });
    await act(async () => { await result.current.composer.start(); });
    expect(startStt).toHaveBeenCalledTimes(1);

    // The user's own dictated speech trips the wake detector.
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;

    // No second turn: the composer's stream is untouched.
    expect(startStt).toHaveBeenCalledTimes(1);
    expect(result.current.agent.voiceState).toBe('armed');
    // LOUD, not silent: the losing session says why.
    expect(result.current.agent.errorMessage).toMatch(/busy/i);
  });

  it('and the composer still gets its own transcript afterwards', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const dictated = vi.fn();
    const spoken = vi.fn();

    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => ({
        composer: useVoiceSession({
          socket: s, mode: 'direct', sink: 'dictate', onDictate: dictated, onTurn: vi.fn(),
        }),
        agent: useVoiceSession({
          socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
          onDictate: vi.fn(), onTurn: spoken,
        }),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.agent.start(); });
    await act(async () => { await result.current.composer.start(); });
    const composerTurnId = startStt.mock.calls[0][0].turnId as number;
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;

    await act(async () => {
      rerender({ s: {
        ...socket,
        sttResult: { text: 'note to self', chunkId: 'c1', timestamp: 't', turnId: composerTurnId },
      } });
    });

    expect(dictated).toHaveBeenCalledWith('note to self', expect.anything());
    expect(spoken).not.toHaveBeenCalled();
  });

  it('the composer pressing its mic DURING a wake turn fails loudly instead of killing it', async () => {
    // The other ordering. In push-to-talk the composer's stt_start carries a
    // DIFFERENT config key, so the server replaced the live stream and the
    // finalize carrying the wake turn's transcript was destroyed.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();

    const { result } = renderHook(() => ({
      composer: useVoiceSession({
        socket, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      agent: useVoiceSession({
        socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
    }));

    await act(async () => { await result.current.agent.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    expect(result.current.agent.voiceState).toBe('capturing');
    expect(startStt).toHaveBeenCalledTimes(1);

    await act(async () => { await result.current.composer.start(); });

    // The wake turn's stream survives, and the mic button says why it did nothing.
    expect(startStt).toHaveBeenCalledTimes(1);
    expect(result.current.agent.voiceState).toBe('capturing');
    expect(result.current.composer.status).toBe('error');
    expect(result.current.composer.errorMessage).toMatch(/busy/i);
    expect(result.current.composer.isListening).toBe(false);
  });

  it('releases the stream when the wake turn ends, so the composer can then record', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();

    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => ({
        composer: useVoiceSession({
          socket: s, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
        }),
        agent: useVoiceSession({
          socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
          onDictate: vi.fn(), onTurn: vi.fn(),
        }),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.agent.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    const wakeTurnId = startStt.mock.calls[0][0].turnId as number;
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await act(async () => {
      rerender({ s: {
        ...socket,
        sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId: wakeTurnId },
      } });
    });
    // The wake session is now waiting out its reply: it owns no turn.
    expect(result.current.agent.voiceState).toBe('speaking');

    await act(async () => { await result.current.composer.start(); });
    expect(startStt).toHaveBeenCalledTimes(2);
    expect(result.current.composer.status).toBe('listening');
  });

  it('releases the stream when a session is switched off', async () => {
    const useVoiceSession = await importHook();
    const { socket, captureClaim } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    expect(captureClaim.heldBy()).not.toBe(null);
    act(() => { result.current.pause(); });
    expect(captureClaim.heldBy()).toBe(null);
  });

  it('releases the stream on unmount, so a navigation cannot wedge the microphone', async () => {
    const useVoiceSession = await importHook();
    const { socket, captureClaim } = makeSocket();
    const view = renderHook(() => useVoiceSession({
      socket, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await view.result.current.start(); });
    expect(captureClaim.heldBy()).not.toBe(null);
    view.unmount();
    expect(captureClaim.heldBy()).toBe(null);
  });

  it('a socket with no claim keeps working (one capture session, nothing to arbitrate)', async () => {
    // Live Assist and the workspace agent lane have exactly one microphone each.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket({ captureClaim: undefined });
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    expect(startStt).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('listening');
  });
});

describe('a session that owns no turn claims nothing', () => {
  it('an ARMED wake session does not consume an unattributed transcript', async () => {
    // The reconnect path can leave a stream unattributed, and 'armed' is not
    // 'idle', so the old guard let a wake session claim a result it never asked
    // for -- and its sink SENDS. This is the composer's dictation being spoken to
    // the agent while the composer gets nothing.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onTurn = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
        onDictate: vi.fn(), onTurn,
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });   // armed, no turn open
    await act(async () => {
      rerender({ s: {
        ...socket,
        sttResult: { text: 'note to self', chunkId: 'c1', timestamp: 't', turnId: null },
      } });
    });

    expect(onTurn).not.toHaveBeenCalled();
  });

  it('but a capturing session still accepts an unattributed one', async () => {
    // Live Assist opens turns with no id on purpose, and a surface that owns the
    // open turn is the legitimate consumer.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'ptt', sink: 'dictate', onDictate, onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    await act(async () => {
      rerender({ s: {
        ...socket,
        sttResult: { text: 'hello', chunkId: 'c2', timestamp: 't', turnId: null },
      } });
    });

    expect(onDictate).toHaveBeenCalledWith('hello', expect.anything());
  });
});

describe('the tuning threshold reaches the detector', () => {
  it('rebuilds at the new threshold when it changed DURING the load', async () => {
    // The threshold is baked into the detector's closure at build time; reset()
    // does not re-read it. The code recorded `wakeThresholdRef.current` AFTER the
    // await -- i.e. the NEW value against a detector built with the OLD one -- so
    // the "did the threshold change?" comparison never fired again and the slider
    // was dead for the life of the page.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const gate = holdLoad();
    const { result, rerender } = renderHook(
      ({ threshold }: { threshold: number }) => useVoiceSession({
        socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500, wakeThreshold: threshold,
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { threshold: 0.5 } },
    );

    const starting = result.current.start();
    await act(async () => { await Promise.resolve(); });
    // The user drags the slider while the three models are still downloading.
    await act(async () => { rerender({ threshold: 0.8 }); });
    await act(async () => { gate.release(); loadGate = null; await starting; });
    await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

    expect(builtThresholds[0]).toBeCloseTo(0.5);
    expect(
      builtThresholds[builtThresholds.length - 1],
      'the live detector must be the one built with the threshold the user chose',
    ).toBeCloseTo(0.8);
    // And it is armed, not left deaf behind a "loading" flag.
    expect(result.current.voiceState).toBe('armed');
    const fedBefore = wakeFedFrames;
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames).toBeGreaterThan(fedBefore);
  });

  it('does not rebuild when the threshold is unchanged', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500, wakeThreshold: 0.5,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    act(() => { result.current.pause(); });
    await act(async () => { await result.current.start(); });
    expect(builtThresholds).toEqual([0.5]);
  });
});

describe('switching it off and failing to load', () => {
  it('pause() works while merely armed, with no turn open', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    act(() => { result.current.pause(); });
    expect(result.current.status).toBe('idle');

    // Frames after switching off must not reach the detector.
    const fedBefore = wakeFedFrames;
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames).toBe(fedBefore);
  });

  it('lets the user try again after the detector failed to load', async () => {
    const useVoiceSession = await importHook();
    wakeLoadFails = true;
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    await act(async () => { await Promise.resolve(); });
    expect(result.current.status).toBe('error');

    // Left armed with no detector, the agent would be deaf for good: START from
    // 'armed' is ignored, so nothing could recover it.
    wakeLoadFails = false;
    await act(async () => { await result.current.start(); });
    expect(result.current.status).toBe('listening');
  });

  it('reports a detector that will not load instead of listening forever', async () => {
    const useVoiceSession = await importHook();
    wakeLoadFails = true;
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    await act(async () => { await Promise.resolve(); });

    expect(result.current.status).toBe('error');
    expect(result.current.errorMessage).toMatch(/wake/i);
  });
});

// ---------------------------------------------------------------------------
// Quick re-arm
//
// The reducer decides WHEN to warm the detector; this is the half that has to
// actually feed it without letting it fire, and without sending anything to the
// server while it does. Both halves are needed: a warm detector that streams the
// room to the socket would be a worse bug than the delay it removes.
// ---------------------------------------------------------------------------

describe('quick re-arm', () => {
  /** Drive a full wake turn and stop at the cooldown. */
  async function toCooldown(quickRearm: boolean, onWakeScore?: (s: number | null, f: boolean) => void) {
    const useVoiceSession = await importHook();
    const { socket, startStt, sendAudioBinary } = makeSocket();
    const view = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', quickRearm,
        onWakeScore, onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await view.result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await act(async () => {
      view.rerender({ s: { ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't' } } });
    });
    act(() => { view.result.current.notifyReplyFinished(); });

    return { view, startStt, sendAudioBinary };
  }

  it('feeds the detector through the cooldown, so it is warm when it arms', async () => {
    vi.useFakeTimers();
    const { sendAudioBinary } = await toCooldown(true);

    const before = wakeFedFrames;
    await act(async () => { onAudioData?.(frame(), 16000); });

    expect(wakeFedFrames, 'the context refills DURING the wait').toBeGreaterThan(before);
    // And the containment guard still holds: warming is not an excuse to stream.
    expect(sendAudioBinary).not.toHaveBeenCalled();
  });

  it('does not act on a wake word heard during the cooldown', async () => {
    // The point of the wait: the tail of the app's own reply is still in the room.
    // TRUTHFULLY: the REDUCER is what enforces this -- WAKE_FIRED is ignored
    // outside 'armed' -- so this stays green even if the hook's firing gate is
    // removed. Two layers, deliberately. What the hook's gate uniquely buys is
    // honest telemetry (the test below) and not churning the capture claim for a
    // fire that was never going to be acted on.
    vi.useFakeTimers();
    const { startStt } = await toCooldown(true);
    const openedTurns = startStt.mock.calls.length;

    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });

    expect(startStt.mock.calls.length).toBe(openedTurns);
  });

  it('reports a suppressed fire as NOT fired', async () => {
    // The tuning readout is how the threshold gets set. Telling it the app fired
    // when it deliberately ignored the fire would make that readout lie.
    vi.useFakeTimers();
    const onWakeScore = vi.fn();
    await toCooldown(true, onWakeScore);
    onWakeScore.mockClear();

    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });

    expect(onWakeScore).toHaveBeenCalled();
    expect(onWakeScore.mock.calls.every(([, fired]) => fired === false)).toBe(true);
  });

  it('does not throw the warmed context away when it finally arms', async () => {
    // reset() clears 16 x 80 ms of history. Calling it at arm time is exactly the
    // ~2s refill this feature moves off the critical path -- doing both would
    // warm the detector and then discard the warmth.
    vi.useFakeTimers();
    await toCooldown(true);
    const resetsBeforeArming = wakeReset.mock.calls.length;

    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });

    expect(wakeReset.mock.calls.length).toBe(resetsBeforeArming);
  });

  it('leaves the detector cold through the cooldown when the setting is off', async () => {
    vi.useFakeTimers();
    await toCooldown(false);

    const before = wakeFedFrames;
    await act(async () => { onAudioData?.(frame(), 16000); });

    expect(wakeFedFrames).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// Barge-in: interrupting the reply with the wake word
//
// The gate here is deliberately STRICTER than normal arming, because the app's
// own voice is in the room: a raised score bar, two consecutive qualifying
// frames, and a grace window over the reply's onset where the echo canceller has
// not converged. The reducer decides that an interruption is allowed; this half
// decides that one actually happened.
// ---------------------------------------------------------------------------

describe('barge-in', () => {
  /** Drive a wake turn to the point where the app is answering. */
  async function toSpeaking(opts: { bargeIn: boolean; wakeThreshold?: number }) {
    const useVoiceSession = await importHook();
    const { socket, startStt, sendAudioBinary } = makeSocket();
    const view = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn',
        bargeIn: opts.bargeIn, wakeThreshold: opts.wakeThreshold ?? 0.5,
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await view.result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await act(async () => {
      view.rerender({ s: { ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't' } } });
    });
    expect(view.result.current.voiceState).toBe('speaking');

    // Recorded only from here: the wake that opened this turn stopped the room
    // too, and that stop is not the interruption under test.
    const recorder = recordSpeechStops();
    return { view, startStt, sendAudioBinary, stops: recorder.stops, release: recorder.release };
  }

  /** Push frames past the onset grace, then N more that the detector scores. */
  async function speakOver(score: number, frames = 2) {
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    wakeScoreOverride = score;
    for (let i = 0; i < frames; i++) {
      await act(async () => { onAudioData?.(frame(), 16000); });
    }
    wakeScoreOverride = null;
  }

  it('stops EVERY surface and opens a turn when the wake word is clear', async () => {
    vi.useFakeTimers();
    const { view, startStt, stops, release } = await toSpeaking({ bargeIn: true });
    const turnsBefore = startStt.mock.calls.length;

    await speakOver(0.95);

    // All five sources, not the chat surface alone: the owner wants whatever
    // was speaking stopped, a workspace agent's answer included (2026-10-18).
    expect(stops.map((s) => s.source)).toEqual([...ALL_TTS_SOURCES]);
    expect(stops.every((s) => s.reason === 'wake word')).toBe(true);
    expect(view.result.current.voiceState).toBe('capturing');
    expect(startStt.mock.calls.length).toBe(turnsBefore + 1);
    release();
  });

  it('ignores a score that would have been enough when merely armed', async () => {
    // The normal threshold is 0.5. Over the app's own voice that is not enough:
    // the bar is raised precisely because the echo residual scores.
    vi.useFakeTimers();
    const { view, stops, release } = await toSpeaking({ bargeIn: true, wakeThreshold: 0.5 });

    await speakOver(0.55);

    expect(stops).toEqual([]);
    expect(view.result.current.voiceState).toBe('speaking');
    release();
  });

  it('needs more than one qualifying frame', async () => {
    // A single spike is what an echo residual looks like.
    vi.useFakeTimers();
    const { view, stops, release } = await toSpeaking({ bargeIn: true });

    await speakOver(0.95, 1);

    expect(stops).toEqual([]);
    expect(view.result.current.voiceState).toBe('speaking');
    release();
  });

  it('ignores the first moments of the reply entirely', async () => {
    // The onset is when the echo canceller has converged least.
    vi.useFakeTimers();
    const { view, stops, release } = await toSpeaking({ bargeIn: true });

    wakeScoreOverride = 0.99;
    for (let i = 0; i < 4; i++) {
      await act(async () => { onAudioData?.(frame(), 16000); });
    }
    wakeScoreOverride = null;

    expect(stops).toEqual([]);
    expect(view.result.current.voiceState).toBe('speaking');
    release();
  });

  it('does not feed the detector at all while speaking when it is off', async () => {
    vi.useFakeTimers();
    await toSpeaking({ bargeIn: false });
    const before = wakeFedFrames;

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => { onAudioData?.(frame(), 16000); });

    expect(wakeFedFrames).toBe(before);
  });

  it('stops every surface on an ORDINARY wake from armed as well', async () => {
    // Until 2026-10-18 this asserted the opposite. Measured that day: replies
    // kept playing 2-15 s after the session re-armed, so the wake word fired
    // from `armed` and the new turn recorded the tail of the answer.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', bargeIn: true,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    const { stops, release } = recordSpeechStops();
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });

    expect(result.current.voiceState).toBe('capturing');
    expect(stops.map((s) => s.source)).toEqual([...ALL_TTS_SOURCES]);
    expect(stops.every((s) => s.reason === 'wake word')).toBe(true);
    release();
  });
});

// ---------------------------------------------------------------------------
// The composer microphone (non-wake START) silences the room first
//
// A tap or a hold on the mic button while the agent's answer was still playing
// opened the microphone on top of it, and the dictation captured the app's own
// voice (owner, 2026-10-18). The stop goes out BEFORE the turn opens, from the
// hook itself -- not a prop a surface has to remember to pass.
// ---------------------------------------------------------------------------

describe('a non-wake START', () => {
  it('stops every surface, with reason dictation, before the turn is opened', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const order: string[] = [];
    startStt.mockImplementation(() => { order.push('open-turn'); });
    const { stops, release } = recordSpeechStops();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'direct', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });

    expect(stops.map((s) => s.source)).toEqual([...ALL_TTS_SOURCES]);
    expect(stops.every((s) => s.reason === 'dictation')).toBe(true);
    expect(order).toEqual(['open-turn']);
    release();
  });
});

// ---------------------------------------------------------------------------
// A LOST transcript in wake mode: reported, and STILL settled
//
// The hands-free agent is where this failure cost a morning: the chirp came, the
// user spoke, the server transcribed correctly, and nothing happened at all.
// Two things have to be true at once here, and the second is the delicate one --
// `useWakeAgent` switches Phoenix OFF when the session is 'idle' WITH an error,
// so a report that also dropped the session to idle would silently disarm the
// agent every time this defect fired.
// ---------------------------------------------------------------------------

describe('a wake turn whose transcript is lost', () => {
  it('reports it and re-arms through the cooldown -- nothing was delivered, so no reply wait', async () => {
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const onTurn = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
        onDictate: vi.fn(), onTurn,
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    const turn = (startStt.mock.calls[0][0] as { turnId: number }).turnId;

    // The words appear on the listening indicator...
    await act(async () => {
      rerender({ s: { ...socket, sttPeek: { text: 'what time is it', turnId: turn } } });
    });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });

    // ...and the final comes back empty.
    await act(async () => {
      rerender({ s: {
        ...socket,
        sttPeek: { text: '', turnId: turn },
        sttResult: { text: '', chunkId: 'c1', timestamp: 't', turnId: turn },
      } });
    });

    expect(result.current.errorMessage).toEqual(expect.stringMatching(/transcript was lost/i));
    expect(onTurn).not.toHaveBeenCalled();
    // NOT 'idle': that combination is what useWakeAgent reads as a dead session
    // and answers by switching the agent off. And NOT 'speaking' (2026-10-08):
    // a turn that delivered nothing has no reply to wait out.
    expect(result.current.voiceState).toBe('cooldown');
  });

  it('says nothing when a woken turn simply heard nothing', async () => {
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    const turn = (startStt.mock.calls[0][0] as { turnId: number }).turnId;

    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await act(async () => {
      rerender({ s: { ...socket, sttResult: { text: '', chunkId: 'c1', timestamp: 't', turnId: turn } } });
    });

    expect(result.current.errorMessage).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The engine switch (docs/plans/2026-10-22-sherpa-wake-engine.md, Contracts)
//
// Two detectors behind one seam. The one in use must be the one the CURRENT
// settings describe, rebuilt at the next arm when engine, phrases or (for
// openWakeWord only) the threshold differ from what it was BUILT with.
// ---------------------------------------------------------------------------

describe('the wake engine switch', () => {
  async function traceLines() {
    const { voiceLogDump } = await import('../lib/voiceLog');
    return voiceLogDump().split('\n');
  }

  it('loads the sherpa detector on the typed phrases, and logs the engine', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', sink: 'turn', cooldownMs: 500,
      wakeEngine: 'sherpa', wakePhrases: ['hey jarvis', 'hello phoenix'],
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });

    expect(sherpaBuilt).toEqual([['hey jarvis', 'hello phoenix']]);
    expect(loadWakeWordDetector).not.toHaveBeenCalled();
    expect(result.current.voiceState).toBe('armed');
    const lines = await traceLines();
    expect(lines.some((l) => l.includes('wake.load start') && l.includes('engine=sherpa')
      && l.includes('phrases=["hey jarvis","hello phoenix"]'))).toBe(true);
    expect(lines.some((l) => l.includes('wake.load ready') && l.includes('engine=sherpa'))).toBe(true);
  });

  it('defaults to the config default engine (sherpa, "hey jarvis") when none is passed', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });

    expect(sherpaBuilt).toEqual([['hey jarvis']]);
    expect(loadWakeWordDetector).not.toHaveBeenCalled();
  });

  it('switching to openWakeWord rebuilds at the next arm, with no reload', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result, rerender } = renderHook(
      ({ engine }: { engine: 'sherpa' | 'openwakeword' }) => useVoiceSession({
        socket, mode: 'wake', sink: 'turn', cooldownMs: 500,
        wakeEngine: engine, wakePhrases: ['hey jarvis'], wakeThreshold: 0.6,
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { engine: 'sherpa' as 'sherpa' | 'openwakeword' } },
    );

    await act(async () => { await result.current.start(); });
    expect(sherpaBuilt.length).toBe(1);

    act(() => { result.current.pause({ keepMic: true }); });
    rerender({ engine: 'openwakeword' });
    await act(async () => { await result.current.start(); });

    expect(builtThresholds).toEqual([0.6]);
    expect(result.current.voiceState).toBe('armed');
    // The live detector is the openWakeWord one: its score drives a fire.
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    expect(result.current.voiceState).toBe('capturing');
    const lines = await traceLines();
    expect(lines.some((l) => l.includes('wake.load ready') && l.includes('engine=openwakeword'))).toBe(true);
  });

  it('rebuilds when the phrases change, and NOT when the threshold changes under sherpa', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result, rerender } = renderHook(
      ({ phrases, threshold }: { phrases: string[]; threshold: number }) => useVoiceSession({
        socket, mode: 'wake', sink: 'turn', cooldownMs: 500,
        wakeEngine: 'sherpa', wakePhrases: phrases, wakeThreshold: threshold,
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { phrases: ['hey jarvis'], threshold: 0.5 } },
    );

    await act(async () => { await result.current.start(); });
    // The threshold is openWakeWord's alone: a sherpa detector is not rebuilt for it.
    act(() => { result.current.pause({ keepMic: true }); });
    rerender({ phrases: ['hey jarvis'], threshold: 0.8 });
    await act(async () => { await result.current.start(); });
    expect(sherpaBuilt).toEqual([['hey jarvis']]);

    // A NEW array holding the same phrases is the same detector.
    act(() => { result.current.pause({ keepMic: true }); });
    rerender({ phrases: ['hey jarvis'], threshold: 0.8 });
    await act(async () => { await result.current.start(); });
    expect(sherpaBuilt).toEqual([['hey jarvis']]);

    act(() => { result.current.pause({ keepMic: true }); });
    rerender({ phrases: ['hey jarvis', 'computer'], threshold: 0.8 });
    await act(async () => { await result.current.start(); });
    expect(sherpaBuilt).toEqual([['hey jarvis'], ['hey jarvis', 'computer']]);
    expect(result.current.voiceState).toBe('armed');
  });

  it('a word missing from the dictionary fails loudly, releases the session, and falls back to NOTHING', async () => {
    const useVoiceSession = await importHook();
    sherpaLoadError = 'not in the wake-word dictionary: ZORBLAX';
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', sink: 'turn', cooldownMs: 500,
      wakeEngine: 'sherpa', wakePhrases: ['hey zorblax'],
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    await act(async () => { await Promise.resolve(); });

    expect(result.current.status).toBe('error');
    expect(result.current.errorMessage).toBe('Wake word unavailable: not in the wake-word dictionary: ZORBLAX');
    expect(loadWakeWordDetector).not.toHaveBeenCalled();
  });

  it('logs the engine and the phrase on every fire', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', sink: 'turn', cooldownMs: 500,
      wakeEngine: 'sherpa', wakePhrases: ['hey jarvis'],
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    sherpaHit = 'hey jarvis';
    await act(async () => { onAudioData?.(frame(), 16000); });
    sherpaHit = null;

    expect(result.current.voiceState).toBe('capturing');
    const lines = await traceLines();
    expect(lines.some((l) => l.includes('wake.fired') && l.includes('engine=sherpa')
      && l.includes('phrase=hey jarvis'))).toBe(true);
  });

  it('openWakeWord fires are logged with their engine too', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const { result } = renderHook(() => useVoiceSession({
      socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500,
      onDictate: vi.fn(), onTurn: vi.fn(),
    }));

    await act(async () => { await result.current.start(); });
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;

    expect(result.current.voiceState).toBe('capturing');
    const lines = await traceLines();
    expect(lines.some((l) => l.includes('wake.fired') && l.includes('engine=openwakeword'))).toBe(true);
  });
});

describe('barge-in with a hit detector (sherpa)', () => {
  /** A sherpa wake turn driven to the point where the app is answering. */
  async function sherpaToSpeaking() {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const view = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'wake', sink: 'turn', bargeIn: true,
        wakeEngine: 'sherpa', wakePhrases: ['hey jarvis'],
        onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );
    await act(async () => { await view.result.current.start(); });
    sherpaHit = 'hey jarvis';
    await act(async () => { onAudioData?.(frame(), 16000); });
    sherpaHit = null;
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await act(async () => {
      view.rerender({ s: { ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't' } } });
    });
    expect(view.result.current.voiceState).toBe('speaking');
    const recorder = recordSpeechStops();
    return { view, stops: recorder.stops, release: recorder.release };
  }

  async function hitOnce() {
    sherpaHit = 'hey jarvis';
    await act(async () => { onAudioData?.(frame(), 16000); });
    sherpaHit = null;
  }

  it('ignores a hit inside the onset grace, then interrupts on ONE hit after it', async () => {
    vi.useFakeTimers();
    const { view, stops, release } = await sherpaToSpeaking();

    // 300 ms into the reply: the onset grace (700 ms) still holds.
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    await hitOnce();
    expect(stops).toEqual([]);
    expect(view.result.current.voiceState).toBe('speaking');
    // Audio keeps flowing between hits: an ordinary frame, so the hit below is
    // ONE frame on its own, not the second of a streak.
    await act(async () => { onAudioData?.(frame(), 16000); });

    // 900 ms: a single hit is the whole signal -- there is no score to stack.
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    await hitOnce();
    expect(stops.map((s) => s.source)).toEqual([...ALL_TTS_SOURCES]);
    expect(view.result.current.voiceState).toBe('capturing');
    release();
  });

  it('a frame with no hit never interrupts, however long the reply runs', async () => {
    vi.useFakeTimers();
    const { view, stops, release } = await sherpaToSpeaking();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    for (let i = 0; i < 4; i++) await act(async () => { onAudioData?.(frame(), 16000); });
    expect(stops).toEqual([]);
    expect(view.result.current.voiceState).toBe('speaking');
    release();
  });
});
