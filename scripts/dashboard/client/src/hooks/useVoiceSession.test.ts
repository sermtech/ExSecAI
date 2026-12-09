// @vitest-environment jsdom
/**
 * useVoiceSession -- the one capture hook (Phase 3c).
 *
 * Most of this file is a PORT of the three useSTT suites, deliberately: those
 * tests encode behavior that was paid for with real bugs (a transcript
 * auto-sent by an idle listener, audio silently dropped after a reconnect,
 * dictation that stopped listening after one phrase). A rewrite that cannot
 * pass them is not a rewrite, it is a regression. The new material is at the
 * bottom: the sink (where a finished transcript goes) and Smart Turn.
 *
 * useAudioSession and useVad are mocked; useVad's double captures the callbacks
 * the hook registers so a test can fire end-of-speech directly.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { VoiceSocket } from './useVoiceSession';
import type { TurnVerdict } from '../lib/voiceTurn';
import { DEFAULT_CHECK_TIMEOUT_MS } from '../lib/voiceSessionMachine';
import { createGate, makeVoiceSocket as makeSocket, type TestGate } from '../lib/voiceTestKit';

const audioStartRecording = vi.fn();
const audioStopRecording = vi.fn();
const audioInitSession = vi.fn();

/**
 * The REAL useAudioSession contract, which this double must not flatter:
 * initSession CATCHES its own failure, calls onError, and RESOLVES. It never
 * throws. A double that throws lets a hook pass tests it would fail in a
 * browser -- that mistake is what made an earlier version of this suite green
 * while the mic button was dead on a denied permission.
 */
let audioInitFails = false;
let audioOnError: ((err: Error) => void) | null = null;
/** Set to hold initSession open, so a test can act mid-permission-prompt. */
let audioInitGate: TestGate | null = null;

function openInitGate() {
  audioInitGate = createGate();
  return audioInitGate;
}

vi.mock('./useAudioSession', () => ({
  useAudioSession: (opts: { onError: (err: Error) => void }) => {
    audioOnError = opts.onError;
    return {
      initSession: async () => {
        audioInitSession();
        if (audioInitGate) await audioInitGate.promise;
        if (audioInitFails) {
          audioOnError?.(new Error('Microphone access denied. Please allow microphone access in browser settings.'));
        }
      },
      startRecording: audioStartRecording,
      stopRecording: audioStopRecording,
      isRecording: false,
      // Always false, as it is before the first successful init: the hook must
      // therefore go through initSession on every start.
      isSessionActive: false,
      getAudioLevel: () => 0,
      destroySession: vi.fn(),
    };
  },
}));

const vadCallbacks: { onSpeechEnd?: () => void; onSpeechStart?: () => void } = {};
const vadReset = vi.fn();
const vadInit = vi.fn(async () => {});
const vadFeed = vi.fn();

vi.mock('./useVad', () => ({
  useVad: (opts: { onSpeechEnd?: () => void; onSpeechStart?: () => void }) => {
    vadCallbacks.onSpeechEnd = opts.onSpeechEnd;
    vadCallbacks.onSpeechStart = opts.onSpeechStart;
    return {
      init: vadInit, feedAudio: vadFeed, flush: vi.fn(async () => {}), reset: vadReset,
      isLoading: false, isReady: true, error: null, destroy: vi.fn(),
      dropBacklog: vi.fn(),
      takeFrameStats: () => ({
        framesEnqueued: 0, framesProcessed: 0, skipped: 0, fallbackChunks: 0,
        maxScore: 0, longestRunMs: 0, misfires: 0,
      }),
    };
  },
}));

const FINAL = { text: 'the first utterance', chunkId: 'chunk-1', timestamp: '2026-07-24T00:00:00.000Z' };

beforeEach(() => {
  audioInitFails = false;
  audioInitGate = null;
  audioOnError = null;
  audioStartRecording.mockClear();
  audioStopRecording.mockClear();
  audioInitSession.mockClear();
  vadReset.mockClear();
  vadInit.mockClear();
  vadFeed.mockClear();
  vadCallbacks.onSpeechEnd = undefined;
  vadCallbacks.onSpeechStart = undefined;
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

async function importHook() {
  vi.resetModules();
  return (await import('./useVoiceSession')).useVoiceSession;
}

// ---------------------------------------------------------------------------
// Ported: the stt_start config (was useSTT.test.ts)
// ---------------------------------------------------------------------------

describe('the server needs a real language and model, always', () => {
  it('sends the configured language', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'ptt', sink: 'dictate', language: 'es-ES', onDictate: vi.fn(), onTurn: vi.fn() }));

    await act(async () => { await result.current.start(); });

    expect(startStt).toHaveBeenCalledTimes(1);
    expect(startStt.mock.calls[0][0]).toMatchObject({ language: 'es-ES' });
  });

  it('falls back to "en" rather than sending an empty language', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'ptt', sink: 'dictate', language: '', onDictate: vi.fn(), onTurn: vi.fn() }));

    await act(async () => { await result.current.start(); });
    expect(startStt.mock.calls[0][0].language).toBe('en');
  });

  it('carries the selected STT model, and falls back when it is blank', async () => {
    const useVoiceSession = await importHook();
    const withModel = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket: withModel.socket, mode: 'ptt', sink: 'dictate', sttModel: 'nemotron-3.5-asr-streaming-0.6b', onDictate: vi.fn(), onTurn: vi.fn() }));
    await act(async () => { await result.current.start(); });
    expect(withModel.startStt.mock.calls[0][0].model).toBe('nemotron-3.5-asr-streaming-0.6b');

    const blank = makeSocket();
    const { result: r2 } = renderHook(() =>
      useVoiceSession({ socket: blank.socket, mode: 'ptt', sink: 'dictate', sttModel: '', onDictate: vi.fn(), onTurn: vi.fn() }));
    await act(async () => { await r2.current.start(); });
    // The fallback must be a real model id the server recognises, not merely
    // "some string": an unknown model makes the worker fail loudly at start.
    expect(blank.startStt.mock.calls[0][0].model).toBe('parakeet-unified-en-0.6b');
  });
});

// ---------------------------------------------------------------------------
// Ported: reconnect re-arm (was useSTT.test.ts, F10a)
// ---------------------------------------------------------------------------

describe('a reconnect re-arms the server session', () => {
  it('re-sends the start config when the socket comes back while capturing', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result, rerender } = renderHook(
      (props: { isConnected: boolean }) =>
        useVoiceSession({
          socket: { ...socket, isConnected: props.isConnected },
          mode: 'ptt', sink: 'dictate', language: 'fr-FR',
          onDictate: vi.fn(), onTurn: vi.fn(),
        }),
      { initialProps: { isConnected: true } },
    );

    await act(async () => { await result.current.start(); });
    expect(startStt).toHaveBeenCalledTimes(1);

    rerender({ isConnected: false });
    expect(startStt).toHaveBeenCalledTimes(1);   // the drop itself re-arms nothing

    rerender({ isConnected: true });
    expect(startStt).toHaveBeenCalledTimes(2);
    expect(startStt.mock.calls[1][0]).toMatchObject({ language: 'fr-FR' });
  });

  it('re-arms with the same wire spelling of the capture mode', async () => {
    // 'push-to-talk' / 'auto' are the exact strings the server and every stored
    // setting already use. They are synthesised from the mode now, so something
    // has to pin them.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result, rerender } = renderHook(
      (props: { isConnected: boolean }) =>
        useVoiceSession({
          socket: { ...socket, isConnected: props.isConnected },
          mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
        }),
      { initialProps: { isConnected: true } },
    );

    await act(async () => { await result.current.start(); });
    rerender({ isConnected: false });
    rerender({ isConnected: true });

    expect(startStt.mock.calls[0][0]).toMatchObject({ vadMode: 'push-to-talk' });
    expect(startStt.mock.calls[1][0]).toMatchObject({ vadMode: 'push-to-talk' });
  });

  it('sends "auto" as the wire spelling for continuous capture', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'direct', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));
    await act(async () => { await result.current.start(); });
    expect(startStt.mock.calls[0][0]).toMatchObject({ vadMode: 'auto' });
  });

  it('is inert for a caller that supplies no connection state', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket({ isConnected: undefined });
    const { result, rerender } = renderHook(() =>
      useVoiceSession({ socket, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));

    await act(async () => { await result.current.start(); });
    rerender();
    rerender();
    expect(startStt).toHaveBeenCalledTimes(1);
  });

  it('does not re-arm when it was not capturing', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { rerender } = renderHook(
      (props: { isConnected: boolean }) =>
        useVoiceSession({
          socket: { ...socket, isConnected: props.isConnected },
          mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
        }),
      { initialProps: { isConnected: true } },
    );

    rerender({ isConnected: false });
    rerender({ isConnected: true });
    expect(startStt).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Ported: session ownership (was useSTT.serverFinal.test.ts)
// ---------------------------------------------------------------------------

describe('only the session that owns the turn consumes the transcript', () => {
  it('an idle instance sharing the same socket state does not deliver', async () => {
    // sttResult is SHARED socket state: every mounted instance sees it. Without
    // this guard a dictation transcript was also delivered to an idle instance
    // whose sink sends immediately -- text the user meant to edit, auto-sent.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const listening = vi.fn();
    const idle = vi.fn();

    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => ({
        listening: useVoiceSession({ socket: s, mode: 'ptt', sink: 'dictate', onDictate: listening, onTurn: vi.fn() }),
        idle: useVoiceSession({ socket: s, mode: 'ptt', sink: 'dictate', onDictate: idle, onTurn: vi.fn() }),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.listening.start(); });
    await act(async () => { rerender({ s: { ...socket, sttResult: FINAL } }); });

    expect(listening).toHaveBeenCalledWith('the first utterance', expect.objectContaining({ chunkId: 'chunk-1' }));
    expect(idle).not.toHaveBeenCalled();
  });

  it('still delivers to the owner after stop(), while the final is in flight', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) =>
        useVoiceSession({ socket: s, mode: 'ptt', sink: 'dictate', onDictate, onTurn: vi.fn() }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    act(() => { result.current.stop(); });
    await act(async () => { rerender({ s: { ...socket, sttResult: FINAL } }); });

    expect(onDictate).toHaveBeenCalledTimes(1);
  });

  it('never delivers to a session that was cancelled with pause()', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) =>
        useVoiceSession({ socket: s, mode: 'ptt', sink: 'dictate', onDictate, onTurn: vi.fn() }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    act(() => { result.current.pause(); });
    await act(async () => { rerender({ s: { ...socket, sttResult: FINAL } }); });

    expect(onDictate).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Ported: continuous dictation (was useSTT.continuous.test.ts)
// ---------------------------------------------------------------------------

describe('continuous dictation keeps listening', () => {
  it('finalizes then immediately re-opens on a pause, in that order', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt, stopStt } = makeSocket();
    const order: string[] = [];
    startStt.mockImplementation(() => order.push('start'));
    stopStt.mockImplementation(() => order.push('stop'));

    const onDictate = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) =>
        useVoiceSession({ socket: s, mode: 'direct', sink: 'dictate', onDictate, onTurn: vi.fn() }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    expect(startStt).toHaveBeenCalledTimes(1);

    await act(async () => { vadCallbacks.onSpeechEnd?.(); });

    expect(stopStt).toHaveBeenCalledTimes(1);
    expect(startStt).toHaveBeenCalledTimes(2);
    expect(order.slice(order.indexOf('stop'))).toEqual(['stop', 'start']);

    // The finalized phrase still reaches the sink; the mic never stopped.
    // `action: null` = unaddressed, which is every non-wake surface by
    // contract -- the hook ignores the routing table outside wake mode.
    await act(async () => { rerender({ s: { ...socket, sttResult: FINAL } }); });
    expect(onDictate).toHaveBeenCalledWith('the first utterance', {
      chunkId: 'chunk-1', timestamp: FINAL.timestamp, action: null,
    });
  });

  it('swallows a duplicate pause until new speech is heard', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt, stopStt } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'direct', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));

    await act(async () => { await result.current.start(); });
    await act(async () => {
      vadCallbacks.onSpeechEnd?.();
      vadCallbacks.onSpeechEnd?.();
    });
    expect(stopStt).toHaveBeenCalledTimes(1);
    expect(startStt).toHaveBeenCalledTimes(2);

    await act(async () => {
      vadCallbacks.onSpeechStart?.();
      vadCallbacks.onSpeechEnd?.();
    });
    expect(stopStt).toHaveBeenCalledTimes(2);
    expect(startStt).toHaveBeenCalledTimes(3);
  });

  it('push-to-talk ignores the pause entirely', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt, stopStt } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));

    await act(async () => { await result.current.start(); });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });

    expect(stopStt).not.toHaveBeenCalled();
    expect(startStt).toHaveBeenCalledTimes(1);
  });

  it('can be started again immediately after stopping, before the transcript lands', async () => {
    // An empty turn produces NO stt_final at all (the server only emits one when
    // there is text), so a session that waits for a transcript to settle would
    // leave the mic button dead for the whole timeout. Speak, pause, stop, click
    // again: it must just work.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'direct', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));

    await act(async () => { await result.current.start(); });
    act(() => { result.current.stop(); });
    await act(async () => { await result.current.start(); });

    expect(startStt).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('listening');
  });

  it('stop() finalizes once and does not revive on a late pause', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt, stopStt } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'direct', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));

    await act(async () => { await result.current.start(); });
    act(() => { result.current.stop(); });

    expect(stopStt).toHaveBeenCalledTimes(1);
    expect(startStt).toHaveBeenCalledTimes(1);

    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    expect(stopStt).toHaveBeenCalledTimes(1);
    expect(startStt).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// New: a session owns MORE THAN ONE turn at a time
//
// Continuous dictation ends a phrase with close-turn AND open-turn in ONE
// dispatch, so the next turn id is minted BEFORE the previous turn's transcript
// comes back (the server finalizes in ~75 ms). Scoping ownership to "the turn
// open right now" therefore rejected every phrase's own transcript, and
// dictation delivered nothing at all -- while every attribution test passed,
// because each drove a single turn and delivered its transcript while that turn
// was still current.
//
// The other half of this is what must NOT change: two sessions share the chat
// socket, and one of the two sinks SENDS what it receives. Widening ownership to
// "any id" would be a worse bug than the one it fixes.
// ---------------------------------------------------------------------------

describe('turn ownership spans the dictation cycle', () => {
  /** The turn id carried by the Nth stt_start on this socket. */
  const turnIdOfStart = (startStt: { mock: { calls: unknown[][] } }, n: number) =>
    (startStt.mock.calls[n][0] as { turnId: number }).turnId;

  it('delivers a phrase whose transcript lands after the next turn has opened', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const onDictate = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) =>
        useVoiceSession({ socket: s, mode: 'direct', sink: 'dictate', onDictate, onTurn: vi.fn() }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const firstTurn = turnIdOfStart(startStt, 0);

    // The pause ends turn 1 and opens turn 2 in the same dispatch.
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    const secondTurn = turnIdOfStart(startStt, 1);
    expect(secondTurn).not.toBe(firstTurn);

    // Only NOW does turn 1's transcript come back, attributed to turn 1.
    await act(async () => {
      rerender({ s: { ...socket, sttResult: { ...FINAL, turnId: firstTurn } } });
    });

    expect(onDictate).toHaveBeenCalledWith('the first utterance', expect.objectContaining({ chunkId: 'chunk-1' }));
  });

  it('still renders the trailing partials of the phrase that just ended', async () => {
    // The last word of every phrase arrives as a partial AFTER the turn cycled.
    // Dropping those is what made the captions look clipped.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) =>
        useVoiceSession({ socket: s, mode: 'direct', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const firstTurn = turnIdOfStart(startStt, 0);
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });

    await act(async () => {
      rerender({ s: { ...socket, sttPeek: { text: 'the last word', turnId: firstTurn } } });
    });

    expect(result.current.currentPeek).toBe('the last word');
  });

  it('keeps delivering a long phrase that the server flushes mid-turn', async () => {
    // The buffered STT path auto-flushes at 15 s and emits a final while the
    // turn is STILL OPEN (stt-service.js _transcribeBuffer). Retiring a turn the
    // moment it delivers would drop everything a long dictation said after the
    // first flush.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const onDictate = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) =>
        useVoiceSession({ socket: s, mode: 'direct', sink: 'dictate', onDictate, onTurn: vi.fn() }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const openTurn = turnIdOfStart(startStt, 0);

    await act(async () => {
      rerender({ s: { ...socket, sttResult: { ...FINAL, text: 'first fifteen seconds', turnId: openTurn } } });
    });
    await act(async () => {
      rerender({ s: { ...socket, sttResult: { ...FINAL, chunkId: 'chunk-2', text: 'and the rest of it', turnId: openTurn } } });
    });

    expect(onDictate).toHaveBeenCalledTimes(2);
    expect(onDictate).toHaveBeenLastCalledWith('and the rest of it', expect.objectContaining({ chunkId: 'chunk-2' }));
  });

  it('still refuses the transcript of a turn another session opened', async () => {
    // The reason attribution exists at all. Two capture sessions ride one
    // socket, sttResult is shared state both of them see, and this one's sink
    // SENDS. Widening ownership must not reopen this.
    const useVoiceSession = await importHook();
    // A socket that arbitrates nothing -- Live Assist and the workspace lane
    // assert a single capture session -- so both instances can hold a turn at
    // once, which is what puts two live ids on one stream of results.
    const { socket, startStt } = makeSocket({ captureClaim: undefined });
    const mine = vi.fn();
    const theirs = vi.fn();

    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => ({
        a: useVoiceSession({ socket: s, mode: 'direct', sink: 'dictate', onDictate: mine, onTurn: vi.fn() }),
        b: useVoiceSession({ socket: s, mode: 'direct', sink: 'turn', onDictate: vi.fn(), onTurn: theirs }),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.a.start(); });
    const aTurn = turnIdOfStart(startStt, 0);
    await act(async () => { await result.current.b.start(); });
    expect(turnIdOfStart(startStt, 1)).not.toBe(aTurn);

    await act(async () => {
      rerender({ s: { ...socket, sttResult: { ...FINAL, turnId: aTurn } } });
    });

    expect(mine).toHaveBeenCalledTimes(1);
    expect(theirs).not.toHaveBeenCalled();
  });

  it('never delivers a turn the user cancelled, even once listening again', async () => {
    // pause() means "discard this". The session then starts a fresh turn, so the
    // state check alone says yes again -- only forgetting the cancelled turn's
    // id keeps its late transcript out of the composer.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const onDictate = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) =>
        useVoiceSession({ socket: s, mode: 'direct', sink: 'dictate', onDictate, onTurn: vi.fn() }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const cancelled = turnIdOfStart(startStt, 0);
    act(() => { result.current.pause(); });
    await act(async () => { await result.current.start(); });

    await act(async () => {
      rerender({ s: { ...socket, sttResult: { ...FINAL, turnId: cancelled } } });
    });

    expect(onDictate).not.toHaveBeenCalled();
  });

  it('hands the microphone back the moment an empty turn is finalized', async () => {
    // The claim is held through 'stopping' on purpose: a competing stt_start
    // would kill the finalize carrying the transcript. But an empty turn used to
    // produce no final at ALL, so the claim stayed held for the whole 5s
    // deferred-final timeout -- and the wake agent, a different owner, was
    // refused with "the microphone is busy" while the mic button showed idle.
    // The server and the chat socket now publish the empty final; this is the
    // hook's end of that contract.
    const useVoiceSession = await importHook();
    const { socket, captureClaim, startStt } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) =>
        useVoiceSession({
          socket: s, mode: 'direct', sink: 'dictate', label: 'the composer microphone',
          onDictate: vi.fn(), onTurn: vi.fn(),
        }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const turn = (startStt.mock.calls[0][0] as { turnId: number }).turnId;
    act(() => { result.current.stop(); });
    expect(captureClaim.heldBy()).toBe('the composer microphone');

    await act(async () => {
      rerender({ s: { ...socket, sttResult: { text: '', chunkId: 'c9', timestamp: 't', turnId: turn } } });
    });

    expect(captureClaim.heldBy()).toBeNull();
    expect(result.current.status).toBe('idle');
  });

  it('cannot accumulate turn ids without bound', async () => {
    // Continuous dictation mints one id per phrase and a SILENT phrase produces
    // no transcript to retire it, so a long session would otherwise grow this
    // set forever.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const onDictate = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) =>
        useVoiceSession({ socket: s, mode: 'direct', sink: 'dictate', onDictate, onTurn: vi.fn() }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const ancient = turnIdOfStart(startStt, 0);
    // 40 silent phrases: each cycles the turn and none produces a transcript.
    for (let i = 0; i < 40; i++) {
      await act(async () => {
        vadCallbacks.onSpeechStart?.();
        vadCallbacks.onSpeechEnd?.();
      });
    }

    await act(async () => {
      rerender({ s: { ...socket, sttResult: { ...FINAL, turnId: ancient } } });
    });

    // Long forgotten: a transcript this old is not arriving, and remembering it
    // would mean remembering every id of the whole session.
    expect(onDictate).not.toHaveBeenCalled();
    // The turn actually open still delivers, which is the point of the bound.
    const current = turnIdOfStart(startStt, startStt.mock.calls.length - 1);
    await act(async () => {
      rerender({ s: { ...socket, sttResult: { ...FINAL, chunkId: 'chunk-9', turnId: current } } });
    });
    expect(onDictate).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// New: the sink -- where a finished transcript goes
// ---------------------------------------------------------------------------

describe('the sink decides what happens to a finished transcript', () => {
  it('dictate types it into the composer, and does not send', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn(); const onTurn = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({ socket: s, mode: 'ptt', sink: 'dictate', onDictate, onTurn }),
      { initialProps: { s: socket } },
    );
    await act(async () => { await result.current.start(); });
    await act(async () => { rerender({ s: { ...socket, sttResult: FINAL } }); });

    expect(onDictate).toHaveBeenCalledTimes(1);
    expect(onTurn).not.toHaveBeenCalled();
  });

  it('turn sends it straight away', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn(); const onTurn = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({ socket: s, mode: 'ptt', sink: 'turn', onDictate, onTurn }),
      { initialProps: { s: socket } },
    );
    await act(async () => { await result.current.start(); });
    await act(async () => { rerender({ s: { ...socket, sttResult: FINAL } }); });

    expect(onTurn).toHaveBeenCalledWith('the first utterance', expect.objectContaining({ chunkId: 'chunk-1' }));
    expect(onDictate).not.toHaveBeenCalled();
  });

  it('stop({ sink }) overrides for that one transcript -- the long-press send', async () => {
    // Hold the mic, release: that gesture sends even though the surface is
    // configured for dictation.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn(); const onTurn = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({ socket: s, mode: 'ptt', sink: 'dictate', onDictate, onTurn }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    act(() => { result.current.stop({ sink: 'turn' }); });
    await act(async () => { rerender({ s: { ...socket, sttResult: FINAL } }); });

    expect(onTurn).toHaveBeenCalledTimes(1);
    expect(onDictate).not.toHaveBeenCalled();
  });

  it('the override applies to one transcript only', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn(); const onTurn = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({ socket: s, mode: 'ptt', sink: 'dictate', onDictate, onTurn }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    act(() => { result.current.stop({ sink: 'turn' }); });
    await act(async () => { rerender({ s: { ...socket, sttResult: FINAL } }); });

    // A second session, stopped normally, goes back to the configured sink.
    await act(async () => { await result.current.start(); });
    act(() => { result.current.stop(); });
    await act(async () => {
      rerender({ s: { ...socket, sttResult: { ...FINAL, chunkId: 'chunk-2', text: 'second' } } });
    });

    expect(onTurn).toHaveBeenCalledTimes(1);
    expect(onDictate).toHaveBeenCalledWith('second', expect.objectContaining({ chunkId: 'chunk-2' }));
  });

  it('a send override does not leak into the next session when no transcript arrives', async () => {
    // Hold-to-talk on silence produces no transcript, so nothing consumes the
    // override. It must not then send the user's NEXT dictation to the agent.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn(); const onTurn = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({ socket: s, mode: 'ptt', sink: 'dictate', onDictate, onTurn }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    act(() => { result.current.stop({ sink: 'turn' }); });   // silence: no final ever comes
    await act(async () => { await result.current.start(); });
    act(() => { result.current.stop(); });
    await act(async () => { rerender({ s: { ...socket, sttResult: FINAL } }); });

    expect(onDictate).toHaveBeenCalledTimes(1);
    expect(onTurn).not.toHaveBeenCalled();
  });

  it('a hold-to-talk send still SENDS when the mic is pressed again before it lands', async () => {
    // Release ends the turn but the transcript takes a round trip. Pressing
    // again inside that window is routine for a short utterance, and it used to
    // silently downgrade the send to composer text -- the spoken message was
    // never sent, and rode along with whatever was typed next.
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn(); const onTurn = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({ socket: s, mode: 'ptt', sink: 'dictate', onDictate, onTurn }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    act(() => { result.current.stop({ sink: 'turn' }); });
    await act(async () => { await result.current.start(); });   // pressed again, transcript still in flight
    await act(async () => { rerender({ s: { ...socket, sttResult: FINAL } }); });

    expect(onTurn).toHaveBeenCalledWith('the first utterance', expect.anything());
    expect(onDictate).not.toHaveBeenCalled();
  });

  it('an empty transcript is delivered to nobody', async () => {
    const useVoiceSession = await importHook();
    const { socket } = makeSocket();
    const onDictate = vi.fn(); const onTurn = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({ socket: s, mode: 'ptt', sink: 'turn', onDictate, onTurn }),
      { initialProps: { s: socket } },
    );
    await act(async () => { await result.current.start(); });
    await act(async () => { rerender({ s: { ...socket, sttResult: { ...FINAL, text: '' } } }); });

    expect(onTurn).not.toHaveBeenCalled();
    expect(onDictate).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// New: Smart Turn endpointing
// ---------------------------------------------------------------------------

describe('Smart Turn endpointing', () => {
  it('asks the server at the pause instead of cutting the turn', async () => {
    const useVoiceSession = await importHook();
    const { socket, checkTurn, stopStt } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({
        socket, mode: 'direct', sink: 'dictate', endpoint: 'smartturn',
        onDictate: vi.fn(), onTurn: vi.fn(),
      }));

    await act(async () => { await result.current.start(); });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });

    expect(checkTurn).toHaveBeenCalledTimes(1);
    expect(stopStt).not.toHaveBeenCalled();   // the turn is still open
  });

  it('ends the turn when the verdict says the utterance is finished', async () => {
    const useVoiceSession = await importHook();
    const { socket, checkTurn, stopStt, startStt } = makeSocket();
    const { result, rerender } = renderHook(
      ({ v }: { v: TurnVerdict | null }) =>
        useVoiceSession({
          socket: { ...socket, turnVerdict: v }, mode: 'direct', sink: 'dictate',
          endpoint: 'smartturn', onDictate: vi.fn(), onTurn: vi.fn(),
        }),
      { initialProps: { v: null as TurnVerdict | null } },
    );

    await act(async () => { await result.current.start(); });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    const askedId = checkTurn.mock.calls[0][0] as number;

    await act(async () => { rerender({ v: { id: askedId, complete: true, p: 0.9 } }); });

    expect(stopStt).toHaveBeenCalledTimes(1);
    expect(startStt).toHaveBeenCalledTimes(2);   // re-opened: still listening
  });

  it('keeps the turn open when the verdict says the thought is unfinished', async () => {
    const useVoiceSession = await importHook();
    const { socket, checkTurn, stopStt } = makeSocket();
    const { result, rerender } = renderHook(
      ({ v }: { v: TurnVerdict | null }) =>
        useVoiceSession({
          socket: { ...socket, turnVerdict: v }, mode: 'direct', sink: 'dictate',
          endpoint: 'smartturn', onDictate: vi.fn(), onTurn: vi.fn(),
        }),
      { initialProps: { v: null as TurnVerdict | null } },
    );

    await act(async () => { await result.current.start(); });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    const askedId = checkTurn.mock.calls[0][0] as number;

    await act(async () => { rerender({ v: { id: askedId, complete: false, p: 0.1 } }); });
    expect(stopStt).not.toHaveBeenCalled();
  });

  it('ends the turn on the hard cap when no verdict ever completes it', async () => {
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket, stopStt } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({
        socket, mode: 'direct', sink: 'dictate', endpoint: 'smartturn', maxWaitMs: 1000,
        onDictate: vi.fn(), onTurn: vi.fn(),
      }));

    await act(async () => { await result.current.start(); });
    act(() => { vadCallbacks.onSpeechEnd?.(); });
    expect(stopStt).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(stopStt).toHaveBeenCalledTimes(1);
  });

  /**
   * THE REGRESSION GUARD, at the level that actually sends the question.
   *
   * This test used to advance 450 ms and assert that MORE than one check had
   * gone out -- i.e. it pinned the defect. The re-ask ran on a blind timer, so a
   * server that had not answered still collected a fresh question every
   * `recheckMs`: 831 checks for 149 pauses in the 2026-08-23 trace, each one
   * superseding the last, so every verdict that came back failed the id test and
   * was discarded. Twelve consecutive "the turn is over" verdicts were thrown
   * away on a turn that then ran 107 seconds.
   */
  it('does not re-ask while a check is still in flight', async () => {
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket, checkTurn } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({
        socket, mode: 'direct', sink: 'dictate', endpoint: 'smartturn',
        recheckMs: 200, maxWaitMs: 10000, onDictate: vi.fn(), onTurn: vi.fn(),
      }));

    await act(async () => { await result.current.start(); });
    act(() => { vadCallbacks.onSpeechEnd?.(); });
    expect(checkTurn).toHaveBeenCalledTimes(1);

    // Well past `recheckMs`, still inside the in-flight deadline. Silence from
    // the server is not a reason to ask a second question.
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(checkTurn).toHaveBeenCalledTimes(1);
  });

  it('re-asks once the in-flight check misses its deadline', async () => {
    // The other half of single flight: a verdict that never arrives must not
    // strand the decision either. One supersedes it, under a fresh id.
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket, checkTurn } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({
        socket, mode: 'direct', sink: 'dictate', endpoint: 'smartturn',
        recheckMs: 200, maxWaitMs: 30000, onDictate: vi.fn(), onTurn: vi.fn(),
      }));

    await act(async () => { await result.current.start(); });
    act(() => { vadCallbacks.onSpeechEnd?.(); });

    await act(async () => { await vi.advanceTimersByTimeAsync(DEFAULT_CHECK_TIMEOUT_MS + 100); });
    expect(checkTurn).toHaveBeenCalledTimes(2);
    const ids = checkTurn.mock.calls.map((c) => c[0]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('re-asks a gap after a "not done" verdict, under a fresh id', async () => {
    // The normal path: the previous check RETURNING is what schedules the next.
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    const { socket, checkTurn } = makeSocket();
    const { result, rerender } = renderHook(
      ({ v }: { v: TurnVerdict | null }) =>
        useVoiceSession({
          socket: { ...socket, turnVerdict: v }, mode: 'direct', sink: 'dictate',
          endpoint: 'smartturn', recheckMs: 200, maxWaitMs: 30000,
          onDictate: vi.fn(), onTurn: vi.fn(),
        }),
      { initialProps: { v: null as TurnVerdict | null } },
    );

    await act(async () => { await result.current.start(); });
    act(() => { vadCallbacks.onSpeechEnd?.(); });
    const askedId = checkTurn.mock.calls[0][0] as number;

    await act(async () => { rerender({ v: { id: askedId, complete: false, p: 0.1 } }); });
    expect(checkTurn).toHaveBeenCalledTimes(1);   // the verdict releases the gap, it does not ask

    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(checkTurn).toHaveBeenCalledTimes(2);
    const ids = checkTurn.mock.calls.map((c) => c[0]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('falls back to the fixed pause when the socket cannot ask', async () => {
    // A surface whose socket predates the protocol must still endpoint, or
    // dictation would simply stop working there.
    const useVoiceSession = await importHook();
    const { socket, stopStt } = makeSocket({ checkTurn: undefined });
    const { result } = renderHook(() =>
      useVoiceSession({
        socket, mode: 'direct', sink: 'dictate', endpoint: 'smartturn',
        onDictate: vi.fn(), onTurn: vi.fn(),
      }));

    await act(async () => { await result.current.start(); });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    expect(stopStt).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// New: the microphone can fail
// ---------------------------------------------------------------------------

describe('a microphone that will not open', () => {
  it('reports the error and closes the turn it had already opened', async () => {
    const useVoiceSession = await importHook();
    audioInitFails = true;
    const { socket, stopStt } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));

    await act(async () => { await result.current.start(); });

    expect(result.current.status).toBe('error');
    expect(result.current.errorMessage).toContain('Microphone');
    // The server had a stream open for audio that will never arrive.
    expect(stopStt).toHaveBeenCalledTimes(1);
  });

  it('lets the user try again after a denied microphone', async () => {
    // The permission prompt is the common case: deny, allow, click again. A
    // session left stuck in 'capturing' makes the mic button dead for good.
    const useVoiceSession = await importHook();
    audioInitFails = true;
    const { socket, startStt } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));

    await act(async () => { await result.current.start(); });
    expect(result.current.status).toBe('error');

    audioInitFails = false;
    await act(async () => { await result.current.start(); });
    expect(result.current.status).toBe('listening');
    expect(startStt).toHaveBeenCalledTimes(2);
  });

  it('does not leave the microphone hot when released while it is still opening', async () => {
    // Hold-to-talk on the very first use: the permission prompt is up when the
    // user releases. startRecording must not land after the turn closed, or the
    // mic streams into a closed stream with no way to stop it.
    const useVoiceSession = await importHook();
    const gate = openInitGate();
    const { socket } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));

    let starting!: Promise<void>;
    act(() => { starting = result.current.start(); });
    act(() => { result.current.stop(); });        // released before the mic opened
    await act(async () => { gate.release(); await starting; });

    expect(audioStartRecording).not.toHaveBeenCalled();
  });

  it('gives up loudly when the microphone never opens at all', async () => {
    // getUserMedia and AudioWorklet.addModule can both stall forever with no
    // error. Before the watchdog that showed as a mic button spinning for good.
    vi.useFakeTimers();
    const useVoiceSession = await importHook();
    openInitGate();                                   // never released
    const { socket } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));

    let starting!: Promise<void>;
    act(() => { starting = result.current.start(); });
    expect(result.current.status).toBe('loading');

    await act(async () => { await vi.advanceTimersByTimeAsync(15100); await starting; });

    expect(result.current.status).toBe('error');
    expect(result.current.errorMessage).toContain('did not open');
  });

  it('never leaves the button spinning when the session ends mid-open', async () => {
    const useVoiceSession = await importHook();
    const gate = openInitGate();
    const { socket } = makeSocket();
    const { result } = renderHook(() =>
      useVoiceSession({ socket, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));

    let starting!: Promise<void>;
    act(() => { starting = result.current.start(); });
    act(() => { result.current.stop(); });
    await act(async () => { gate.release(); await starting; });

    // 'loading' here would be a spinner with no way to clear it.
    expect(result.current.status).not.toBe('loading');
  });

  it('reports an error when the surface has no socket to stream to', async () => {
    const useVoiceSession = await importHook();
    const { result } = renderHook(() =>
      useVoiceSession({ socket: null, mode: 'ptt', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn() }));

    await act(async () => { await result.current.start(); });
    expect(result.current.status).toBe('error');
  });
});

// ---------------------------------------------------------------------------
// New: a LOST transcript is not the same thing as silence
//
// A server-side defect can finalize a turn with EMPTY text even though its
// partials carried a correct transcript. The empty final consumes the turn,
// routes to no sink, and re-arms -- with no chirp, no chat row and no error, so
// the agent simply appears to ignore the user, repeatedly, in silence.
//
// This does not change what the turn DOES. It only makes the failure visible,
// through the error surface that already exists for "the microphone is busy".
// The distinction that has to survive: a genuinely silent turn is a legitimate
// outcome and must stay clean, or every pause becomes an error.
// ---------------------------------------------------------------------------

describe('an empty final that should not have been empty is reported', () => {
  const turnIdOfStart = (startStt: { mock: { calls: unknown[][] } }, n: number) =>
    (startStt.mock.calls[n][0] as { turnId: number }).turnId;

  it('names the lost transcript when this turn had shown live text', async () => {
    const useVoiceSession = await importHook();
    const { socket, startStt, captureClaim } = makeSocket();
    const onDictate = vi.fn(); const onTurn = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'ptt', sink: 'turn', label: 'the composer microphone', onDictate, onTurn,
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const turn = turnIdOfStart(startStt, 0);

    // The user watches the words appear.
    await act(async () => {
      rerender({ s: { ...socket, sttPeek: { text: 'what time is it', turnId: turn } } });
    });
    expect(result.current.currentPeek).toBe('what time is it');

    act(() => { result.current.stop(); });
    // The final comes back EMPTY -- carrying the CLEARING peek in the same socket
    // message, exactly as useChatSocket's stt_final case sets both. That ordering
    // is the trap: the partial effect runs first and erases the evidence, so a
    // single "did we see text" flag cannot answer this question.
    await act(async () => {
      rerender({ s: {
        ...socket,
        sttPeek: { text: '', turnId: turn },
        sttResult: { text: '', chunkId: 'c1', timestamp: 't', turnId: turn },
      } });
    });

    expect(result.current.errorMessage).toEqual(expect.stringMatching(/transcript was lost/i));
    // ...and the turn settles exactly as it did before: nothing delivered, the
    // capture stream handed back, the session idle and startable again.
    expect(onTurn).not.toHaveBeenCalled();
    expect(onDictate).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
    expect(captureClaim.heldBy()).toBeNull();
  });

  it('reports a reason the server sent, even with no partial to go on', async () => {
    // The other half of the signal: the server can say WHY the final was empty,
    // and a turn whose partials never rendered would otherwise still be silent.
    const useVoiceSession = await importHook();
    const { socket, startStt, captureClaim } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'ptt', sink: 'turn', onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const turn = turnIdOfStart(startStt, 0);
    act(() => { result.current.stop(); });

    await act(async () => {
      rerender({ s: { ...socket, sttResult: {
        text: '', chunkId: 'c1', timestamp: 't', turnId: turn, reason: 'the worker dropped the buffer',
      } } });
    });

    expect(result.current.errorMessage).toEqual(expect.stringMatching(/transcript was lost/i));
    expect(result.current.errorMessage).toContain('the worker dropped the buffer');
    expect(result.current.status).toBe('idle');
    expect(captureClaim.heldBy()).toBeNull();
  });

  it('translates the wire codes instead of showing them raw', async () => {
    // 'no_stream' is stt-worker.py's vocabulary, not a sentence. The one person
    // who cannot read the source is the one being shown this string.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'ptt', sink: 'turn', onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const turn = turnIdOfStart(startStt, 0);
    act(() => { result.current.stop(); });

    await act(async () => {
      rerender({ s: { ...socket, sttResult: {
        text: '', chunkId: 'c1', timestamp: 't', turnId: turn, reason: 'no_stream',
      } } });
    });

    expect(result.current.errorMessage).not.toContain('no_stream');
    expect(result.current.errorMessage).toEqual(expect.stringMatching(/no live stream/i));
  });

  it('stays completely quiet for a genuinely silent turn', async () => {
    // No partial was ever shown and the server named no reason: the user said
    // nothing. That is a normal outcome -- pressing the mic and changing your
    // mind -- and reporting it would make the error surface worthless.
    const useVoiceSession = await importHook();
    const { socket, startStt, captureClaim } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'ptt', sink: 'turn', onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const turn = turnIdOfStart(startStt, 0);
    act(() => { result.current.stop(); });

    await act(async () => {
      rerender({ s: { ...socket, sttResult: { text: '', chunkId: 'c1', timestamp: 't', turnId: turn } } });
    });

    expect(result.current.errorMessage).toBeNull();
    expect(result.current.status).toBe('idle');
    expect(captureClaim.heldBy()).toBeNull();
  });

  it('does not blame this session for another turn losing its transcript', async () => {
    // Attribution applies here like everywhere else on this socket: one surface's
    // failure must not light up the other surface's error chip.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'ptt', sink: 'turn', onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    void turnIdOfStart(startStt, 0);
    act(() => { result.current.stop(); });

    await act(async () => {
      rerender({ s: { ...socket, sttResult: {
        text: '', chunkId: 'c1', timestamp: 't', turnId: 987654, reason: 'somebody else lost theirs',
      } } });
    });

    expect(result.current.errorMessage).toBeNull();
  });

  it('a new attempt clears the report', async () => {
    // The error must not outlive the failure it describes, or the mic button
    // stays red through a perfectly good next turn.
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceSocket }) => useVoiceSession({
        socket: s, mode: 'ptt', sink: 'turn', onDictate: vi.fn(), onTurn: vi.fn(),
      }),
      { initialProps: { s: socket } },
    );

    await act(async () => { await result.current.start(); });
    const turn = turnIdOfStart(startStt, 0);
    act(() => { result.current.stop(); });
    await act(async () => {
      rerender({ s: { ...socket, sttResult: {
        text: '', chunkId: 'c1', timestamp: 't', turnId: turn, reason: 'no text produced',
      } } });
    });
    expect(result.current.errorMessage).not.toBeNull();

    await act(async () => { await result.current.start(); });
    expect(result.current.errorMessage).toBeNull();
  });
});
