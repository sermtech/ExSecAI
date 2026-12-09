// @vitest-environment jsdom
/**
 * `endpoint: 'endword'` through the real hook: the partial transcripts that
 * arrive on the socket, the timer behind the long-form ceiling, and the strip
 * that runs before a transcript reaches the agent.
 *
 * The reducer suite proves the DECISION; this proves it is WIRED. butler shipped
 * the ceiling with nothing reading it, so "the reducer emits an effect" is
 * explicitly not enough here -- these drive real timers and real socket state.
 *
 * The doubles match `useVoiceSession.test.ts`: useAudioSession never throws
 * (the real one catches and calls onError), and useVad's double captures the
 * callbacks so end-of-speech can be fired directly.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { VoicePeek } from '../lib/voiceTurn';
import { makeVoiceSocket as makeSocket } from '../lib/voiceTestKit';

const audioStartRecording = vi.fn();
const audioStopRecording = vi.fn();

vi.mock('./useAudioSession', () => ({
  useAudioSession: () => ({
    initSession: async () => {},
    startRecording: audioStartRecording,
    stopRecording: audioStopRecording,
    isRecording: false,
    isSessionActive: false,
    getAudioLevel: () => 0,
    destroySession: vi.fn(),
  }),
}));

const vadCallbacks: { onSpeechEnd?: () => void; onSpeechStart?: () => void } = {};

vi.mock('./useVad', () => ({
  useVad: (opts: { onSpeechEnd?: () => void; onSpeechStart?: () => void }) => {
    vadCallbacks.onSpeechEnd = opts.onSpeechEnd;
    vadCallbacks.onSpeechStart = opts.onSpeechStart;
    return {
      init: async () => {}, feedAudio: vi.fn(), flush: async () => {}, reset: vi.fn(),
      isLoading: false, isReady: true, error: null, destroy: vi.fn(),
      dropBacklog: vi.fn(),
      takeFrameStats: () => ({
        framesEnqueued: 0, framesProcessed: 0, skipped: 0, fallbackChunks: 0,
        maxScore: 0, longestRunMs: 0, misfires: 0,
      }),
    };
  },
}));

const PHRASES = ['over to you', 'send it', 'go ahead', 'over'];

beforeEach(() => {
  audioStartRecording.mockClear();
  audioStopRecording.mockClear();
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

type SttResult = { text: string; chunkId: string; timestamp: string; turnId?: number | null } | null;

/**
 * Stand a session up with the socket state a test drives: the live partial and
 * the finished transcript, both of which arrive as props on the real socket.
 */
async function mountSession(opts: {
  endpoint?: 'vad' | 'smartturn' | 'endword';
  endwordMaxTurnMs?: number;
  onTurn?: (text: string) => void;
  sink?: 'dictate' | 'turn';
}) {
  const useVoiceSession = await importHook();
  const { socket, startStt, stopStt } = makeSocket();
  const onTurn = opts.onTurn ?? vi.fn();
  const onDictate = vi.fn();
  const view = renderHook(
    ({ peek, result }: { peek: VoicePeek; result: SttResult }) =>
      useVoiceSession({
        socket: { ...socket, sttPeek: peek, sttResult: result },
        mode: 'direct',
        sink: opts.sink ?? 'turn',
        endpoint: opts.endpoint ?? 'endword',
        endPhrases: PHRASES,
        endwordMaxTurnMs: opts.endwordMaxTurnMs,
        onDictate,
        onTurn,
      }),
    { initialProps: { peek: { text: '', turnId: null } as VoicePeek, result: null as SttResult } },
  );
  return { ...view, startStt, stopStt, onTurn, onDictate };
}

/** The id of the turn the session has open, so a partial can be attributed to it. */
function openTurnId(startStt: ReturnType<typeof vi.fn>): number {
  const calls = startStt.mock.calls;
  return (calls[calls.length - 1][0] as { turnId: number }).turnId;
}

describe('endword: a pause alone never ends a turn', () => {
  it('ignores end-of-speech when nothing like the phrase has been said', async () => {
    const { result, rerender, startStt, stopStt } = await mountSession({});
    await act(async () => { await result.current.start(); });
    const turnId = openTurnId(startStt);

    await act(async () => {
      rerender({ peek: { text: 'i am still thinking about this', turnId }, result: null });
    });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });

    expect(stopStt).not.toHaveBeenCalled();
    expect(startStt).toHaveBeenCalledTimes(1);   // still the same turn
  });

  it('survives many pauses, so a long instruction can be composed out loud', async () => {
    const { result, rerender, startStt, stopStt } = await mountSession({});
    await act(async () => { await result.current.start(); });
    const turnId = openTurnId(startStt);

    for (const text of ['first', 'first second', 'first second third']) {
      await act(async () => { rerender({ peek: { text, turnId }, result: null }); });
      await act(async () => { vadCallbacks.onSpeechStart?.(); });
      await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    }
    expect(stopStt).not.toHaveBeenCalled();
  });
});

describe('endword: the phrase plus a pause ends the turn', () => {
  it('ends and re-opens the turn once the partial ends with the phrase', async () => {
    const { result, rerender, startStt, stopStt } = await mountSession({});
    await act(async () => { await result.current.start(); });
    const turnId = openTurnId(startStt);

    await act(async () => {
      rerender({ peek: { text: 'add a retry to the fetch helper send it', turnId }, result: null });
    });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });

    expect(stopStt).toHaveBeenCalledTimes(1);
    expect(startStt).toHaveBeenCalledTimes(2);   // still listening
  });

  it('keeps listening when the phrase turned out to be mid-sentence', async () => {
    const { result, rerender, startStt, stopStt } = await mountSession({});
    await act(async () => { await result.current.start(); });
    const turnId = openTurnId(startStt);

    await act(async () => { rerender({ peek: { text: 'send it', turnId }, result: null }); });
    await act(async () => {
      rerender({ peek: { text: 'send it back to the previous version', turnId }, result: null });
    });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });

    expect(stopStt).not.toHaveBeenCalled();
  });

  it('publishes that the phrase was heard, before the pause', async () => {
    const { result, rerender, startStt } = await mountSession({});
    await act(async () => { await result.current.start(); });
    const turnId = openTurnId(startStt);
    expect(result.current.endPhraseHeard).toBe(false);

    await act(async () => {
      rerender({ peek: { text: 'run the tests send it', turnId }, result: null });
    });
    expect(result.current.endPhraseHeard).toBe(true);

    // Talking past a misfire puts it back down.
    await act(async () => {
      rerender({ peek: { text: 'run the tests send it to staging', turnId }, result: null });
    });
    expect(result.current.endPhraseHeard).toBe(false);
  });
});

/**
 * THE CEILING, driven through the hook's real timer. A reducer effect nothing
 * arms is exactly the failure butler shipped, and only this level can tell the
 * difference.
 */
describe('endword: the long-form ceiling is really armed', () => {
  it('ends a turn that never hears the phrase, once the ceiling elapses', async () => {
    vi.useFakeTimers();
    const { result, rerender, startStt, stopStt } = await mountSession({ endwordMaxTurnMs: 1000 });
    await act(async () => { await result.current.start(); });
    const turnId = openTurnId(startStt);

    await act(async () => {
      rerender({ peek: { text: 'talking and talking with no end phrase', turnId }, result: null });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(stopStt).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(stopStt).toHaveBeenCalledTimes(1);
    expect(startStt).toHaveBeenCalledTimes(2);   // the next turn is open
  });

  it('re-arms for the turn that follows, so the ceiling is per turn', async () => {
    vi.useFakeTimers();
    const { result, stopStt } = await mountSession({ endwordMaxTurnMs: 1000 });
    await act(async () => { await result.current.start(); });

    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(stopStt).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(stopStt).toHaveBeenCalledTimes(2);
  });

  it('is NOT armed in the other endpoint modes', async () => {
    vi.useFakeTimers();
    const { result, stopStt } = await mountSession({ endpoint: 'vad', endwordMaxTurnMs: 1000 });
    await act(async () => { await result.current.start(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(stopStt).not.toHaveBeenCalled();
  });
});

/**
 * THE STRIP, end to end. The phrase was addressed to the app, not to the agent:
 * leaving it in means the model reads "...and run the tests over", which degrades
 * the answer in the way that reads as a wrong answer rather than an error.
 */
describe('endword: the phrase never reaches the agent', () => {
  it('strips the phrase from the finished transcript', async () => {
    const onTurn = vi.fn();
    const { result, rerender, startStt } = await mountSession({ onTurn });
    await act(async () => { await result.current.start(); });
    const turnId = openTurnId(startStt);

    await act(async () => {
      rerender({
        peek: { text: '', turnId },
        result: { text: 'add a retry and run the tests. send it.', chunkId: 'c1', timestamp: 't', turnId },
      });
    });

    expect(onTurn).toHaveBeenCalledTimes(1);
    expect(onTurn.mock.calls[0][0]).toBe('add a retry and run the tests.');
  });

  it('strips the LONGEST phrase, leaving no dangling "to you"', async () => {
    const onTurn = vi.fn();
    const { result, rerender, startStt } = await mountSession({ onTurn });
    await act(async () => { await result.current.start(); });
    const turnId = openTurnId(startStt);

    await act(async () => {
      rerender({
        peek: { text: '', turnId },
        result: { text: 'ship the branch over to you', chunkId: 'c1', timestamp: 't', turnId },
      });
    });
    expect(onTurn.mock.calls[0][0]).toBe('ship the branch');
  });

  it('sends NOTHING when the whole utterance was the phrase', async () => {
    const onTurn = vi.fn();
    const { result, rerender, startStt } = await mountSession({ onTurn });
    await act(async () => { await result.current.start(); });
    const turnId = openTurnId(startStt);

    await act(async () => {
      rerender({
        peek: { text: '', turnId },
        result: { text: 'send it', chunkId: 'c1', timestamp: 't', turnId },
      });
    });
    expect(onTurn).not.toHaveBeenCalled();
  });

  it('strips on the dictation sink too, not just the turn sink', async () => {
    const { result, rerender, startStt, onDictate } = await mountSession({ sink: 'dictate' });
    await act(async () => { await result.current.start(); });
    const turnId = openTurnId(startStt);

    await act(async () => {
      rerender({
        peek: { text: '', turnId },
        result: { text: 'note this down go ahead', chunkId: 'c1', timestamp: 't', turnId },
      });
    });
    expect(onDictate.mock.calls[0][0]).toBe('note this down');
  });

  it('leaves the transcript ALONE in the other endpoint modes', async () => {
    // The guard for every existing user: "send it" is ordinary dictation there.
    const onTurn = vi.fn();
    const { result, rerender, startStt } = await mountSession({ endpoint: 'vad', onTurn });
    await act(async () => { await result.current.start(); });
    const turnId = openTurnId(startStt);

    await act(async () => {
      rerender({
        peek: { text: '', turnId },
        result: { text: 'add a retry and run the tests. send it.', chunkId: 'c1', timestamp: 't', turnId },
      });
    });
    expect(onTurn.mock.calls[0][0]).toBe('add a retry and run the tests. send it.');
  });
});
