// @vitest-environment jsdom
/**
 * THE CLOSE REASON TRAVELS WITH THE TURN (design
 * docs/plans/2026-10-08-voice-turn-limbo-design.md, sections 3.1, 3.2 and 3.4).
 *
 * The hook used to read HOW a turn was closed off the machine's own state, which
 * holds it only while the machine sits in that one turn's 'stopping'. So a final
 * that landed any later -- after a re-wake opened the next turn, after the wait
 * gave up, after a dictation phrase cycled -- could not be classified, and the
 * hook dropped it. Measured 2026-10-08 15:11:52Z: the client settled turn 4 at
 * 15:11:58 on its 5 s timer, the server's 18.7 s finalize emitted 179 chars at
 * 15:12:11, and those words vanished with no trace line on the client.
 *
 * Now `close-turn` carries the reason and the hook keys it by turn id.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { VoiceSocket, UseVoiceSessionOptions } from './useVoiceSession';
import type { VoicePeek } from '../lib/voiceTurn';
import { makeVoiceSocket } from '../lib/voiceTestKit';

let onAudioData: ((data: Float32Array, rate?: number) => void) | null = null;
vi.mock('./useAudioSession', () => ({
  useAudioSession: (opts: { onAudioData: (d: Float32Array, r?: number) => void }) => {
    onAudioData = opts.onAudioData;
    return {
      initSession: vi.fn(async () => {}), startRecording: vi.fn(), stopRecording: vi.fn(),
      isRecording: false, isSessionActive: true, getAudioLevel: () => 0, destroySession: vi.fn(),
    };
  },
}));

const vad: { onSpeechEnd?: () => void; onSpeechStart?: () => void } = {};
vi.mock('./useVad', () => ({
  useVad: (opts: { onSpeechEnd?: () => void; onSpeechStart?: () => void }) => {
    vad.onSpeechEnd = opts.onSpeechEnd;
    vad.onSpeechStart = opts.onSpeechStart;
    return {
      init: vi.fn(async () => {}), feedAudio: vi.fn(), flush: vi.fn(async () => {}),
      reset: vi.fn(), isLoading: false, isReady: true, error: null, destroy: vi.fn(),
      dropBacklog: vi.fn(),
      takeFrameStats: () => ({
        framesEnqueued: 0, framesProcessed: 0, skipped: 0, fallbackChunks: 0, maxScore: 0, longestRunMs: 0, misfires: 0,
      }),
    };
  },
}));

/** The detector's score for the next frames. Armed listening trusts `fired`;
 *  the rewake gate (like barge-in) reads the raw score against a raised bar. */
let wakeScore = 0.1;
let wakeFires = false;
vi.mock('../lib/wakeWord', () => ({
  loadWakeWordDetector: vi.fn(async () => ({
    feed: async () => ({ score: wakeScore, fired: wakeFires }),
    reset: vi.fn(),
  })),
  WAKE_WORD_MODEL_URLS: { mel: 'm', embedding: 'e', wake: 'w' },
}));
const beep = vi.fn();
vi.mock('../lib/chime', () => ({ beep: (...a: unknown[]) => beep(...a), playChime: vi.fn(), getBeepCtx: () => null, offlineCue: vi.fn() }));

const frame = () => new Float32Array(1280);
type SttResult = VoiceSocket['sttResult'];

beforeEach(() => {
  onAudioData = null; wakeScore = 0.1; wakeFires = false; beep.mockClear();
  vad.onSpeechEnd = undefined; vad.onSpeechStart = undefined;
});
afterEach(() => { vi.useRealTimers(); vi.resetModules(); });

async function mount(opts: Partial<UseVoiceSessionOptions> & Pick<UseVoiceSessionOptions, 'mode' | 'sink'>) {
  vi.resetModules();
  const { useVoiceSession } = await import('./useVoiceSession');
  const { voiceLogDump } = await import('../lib/voiceLog');
  const made = makeVoiceSocket();
  const onTurn = vi.fn();
  const onDictate = vi.fn();
  const onDiscardedTranscript = vi.fn();
  const view = renderHook(
    ({ peek, result }: { peek: VoicePeek; result: SttResult }) => useVoiceSession({
      socket: { ...made.socket, sttPeek: peek, sttResult: result },
      onTurn, onDictate, onDiscardedTranscript, ...opts,
    }),
    { initialProps: { peek: { text: '', turnId: null } as VoicePeek, result: null as SttResult } },
  );
  await act(async () => { await view.result.current.start(); });
  const turnIds = () => made.startStt.mock.calls.map((c) => (c[0] as { turnId: number }).turnId);
  const peek = (text: string, turnId: number) =>
    act(async () => { view.rerender({ peek: { text, turnId }, result: null }); });
  const final = (text: string, turnId: number, extra: Partial<NonNullable<SttResult>> = {}) =>
    act(async () => {
      view.rerender({
        peek: { text: '', turnId },
        result: { text, chunkId: `c${turnId}`, timestamp: 't', turnId, ...extra },
      });
    });
  return { view, ...made, onTurn, onDictate, onDiscardedTranscript, turnIds, peek, final, voiceLogDump };
}

/** Fire the wake word from armed. */
async function wake() {
  wakeFires = true;
  await act(async () => { onAudioData?.(frame(), 16000); });
  wakeFires = false;
}

/** Say the wake word INTO an open turn: past the onset grace, two frames over
 *  the raised bar -- the gate built for "the loudest thing is not the wake word". */
async function rewake() {
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  wakeScore = 0.9;
  await act(async () => { onAudioData?.(frame(), 16000); });
  await act(async () => { onAudioData?.(frame(), 16000); });
  wakeScore = 0.1;
}

describe('the wake word re-wakes an open turn (3.2)', () => {
  it('closes the open turn, opens a fresh one, chirps, and says the words were kept', async () => {
    vi.useFakeTimers();
    const h = await mount({ mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', endpoint: 'endword', endPhrases: ['send it'] });
    await wake();
    const first = h.turnIds()[0];
    await h.peek('buy milk and eggs', first);
    beep.mockClear();

    await rewake();

    expect(h.turnIds()).toHaveLength(2);
    expect(h.turnIds()[1]).not.toBe(first);
    expect(h.stopStt).toHaveBeenCalledWith({ turnId: first });
    expect(beep).toHaveBeenCalledWith(880, 120);          // the ordinary wake chirp
    expect(h.view.result.current.voiceState).toBe('capturing');
    expect(h.view.result.current.errorMessage)
      .toBe('Started over -- what you said before was kept for the composer');
  });

  it('a LATE final of the re-woken turn is PRESERVED by its own reason, never delivered', async () => {
    vi.useFakeTimers();
    const h = await mount({ mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', endpoint: 'endword', endPhrases: ['send it'] });
    await wake();
    const first = h.turnIds()[0];
    await h.peek('check the deploy send it', first);     // end phrase LATCHED: owner decision says keep
    await rewake();
    const second = h.turnIds()[1];

    // The old turn's final lands while the NEW turn is open.
    await h.final('check the deploy send it', first);

    expect(h.onTurn).not.toHaveBeenCalled();
    expect(h.onDiscardedTranscript).toHaveBeenCalledWith('check the deploy');
    expect(h.voiceLogDump()).toMatch(/turn PRESERVED -- watchdog close, nothing delivered.*rewake/);
    // ...and the new turn is untouched by it.
    expect(h.view.result.current.voiceState).toBe('capturing');
    await h.peek('what time is it send it', second);
    await act(async () => { vad.onSpeechEnd?.(); });
    await h.final('what time is it send it', second);
    expect(h.onTurn).toHaveBeenCalledTimes(1);
    expect(h.onTurn.mock.calls[0][0]).toBe('what time is it');
  });
});

describe('a final for a turn that already SETTLED (3.4)', () => {
  it('is preserved with the trace line, never delivered -- the 15:12:11 loss', async () => {
    vi.useFakeTimers();
    const h = await mount({ mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', endpoint: 'vad', cooldownMs: 500 });
    await wake();
    const turn = h.turnIds()[0];
    await act(async () => { vad.onSpeechStart?.(); vad.onSpeechEnd?.(); });   // affirmative close
    // No final, no words on screen: the wait gives up and the session re-arms.
    await act(async () => { await vi.advanceTimersByTimeAsync(46000); });
    expect(h.view.result.current.voiceState).toBe('armed');

    await h.final('a long dictation that took the server eighteen seconds', turn);

    expect(h.onTurn).not.toHaveBeenCalled();
    expect(h.onDiscardedTranscript)
      .toHaveBeenCalledWith('a long dictation that took the server eighteen seconds');
    expect(h.voiceLogDump()).toMatch(/late final PRESERVED/);
    expect(h.view.result.current.errorMessage).toMatch(/NOT sent/);
  });

  it('an empty no_stream answer for a settled turn is ignored quietly', async () => {
    vi.useFakeTimers();
    const h = await mount({ mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', endpoint: 'vad', cooldownMs: 500 });
    await wake();
    const turn = h.turnIds()[0];
    await act(async () => { vad.onSpeechStart?.(); vad.onSpeechEnd?.(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(46000); });
    const chip = h.view.result.current.errorMessage;

    await h.final('', turn, { reason: 'no_stream' });

    expect(h.onDiscardedTranscript).not.toHaveBeenCalled();
    expect(h.view.result.current.errorMessage).toBe(chip);
    expect(h.voiceLogDump()).toMatch(/late final ignored/);
  });
});

describe('dictation cycles are attributed per turn (3.1)', () => {
  it('a phrase final landing after the next phrase opened still knows it closed on a phrase', async () => {
    // The drifted-final reconcile needs "this turn was closed by an end phrase
    // heard in a partial". Before 3.1 only a wake turn could say so; a cycled
    // dictation phrase read null and the drift went to the composer verbatim.
    const h = await mount({ mode: 'direct', sink: 'dictate', endpoint: 'endword', endPhrases: ['send it'] });
    const first = h.turnIds()[0];
    await act(async () => { vad.onSpeechStart?.(); });
    await h.peek('check the deploy send it', first);
    await act(async () => { vad.onSpeechEnd?.(); });
    expect(h.turnIds()).toHaveLength(2);                  // cycled: the next phrase is open

    await h.final('check the deploy send it up just in shop', first);

    expect(h.onDictate).toHaveBeenCalledTimes(1);
    expect(h.onDictate.mock.calls[0][0]).toBe('check the deploy');
  });
});
