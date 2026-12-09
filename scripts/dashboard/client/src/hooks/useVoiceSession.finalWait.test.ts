// @vitest-environment jsdom
/**
 * THE FINAL WAIT IS BOUNDED BY LIVENESS, NOT A 5 s CLOCK (design
 * docs/plans/2026-10-08-voice-turn-limbo-design.md, sections 3.3 and 3.4).
 *
 * `FINAL_TIMEOUT_MS` (5 s) settled the turn SILENTLY when it expired, and the
 * transcript it gave up on was dropped when it landed: an 18.7 s finalize on
 * 2026-10-08 15:11:52Z lost 179 chars that way. The server's own finalize
 * watchdog is 30 s and always answers with a final or an stt_error, so the wait
 * is now FINAL_MAX_WAIT_MS (45 s), ended early by stt_error for the owned turn,
 * and a reconnect while stopping re-sends stt_stop so the server can answer
 * 'no_stream' instead of the client waiting on a stream that died with the link.
 * When it does expire, the last words shown are kept for the composer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { VoiceSocket } from './useVoiceSession';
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
let wakeFires = false;
vi.mock('../lib/wakeWord', () => ({
  loadWakeWordDetector: vi.fn(async () => ({
    feed: async () => ({ score: wakeFires ? 0.9 : 0.1, fired: wakeFires }),
    reset: vi.fn(),
  })),
  WAKE_WORD_MODEL_URLS: { mel: 'm', embedding: 'e', wake: 'w' },
}));
vi.mock('../lib/chime', () => ({ beep: vi.fn(), playChime: vi.fn(), getBeepCtx: () => null, offlineCue: vi.fn() }));

const frame = () => new Float32Array(1280);

interface Wire {
  peek: VoicePeek;
  result: VoiceSocket['sttResult'];
  error: VoiceSocket['sttError'];
  connected: boolean;
}

beforeEach(() => { onAudioData = null; wakeFires = false; vad.onSpeechEnd = undefined; vad.onSpeechStart = undefined; });
afterEach(() => { vi.useRealTimers(); vi.resetModules(); });

/** A wake session with one turn closed on a pause (an AFFIRMATIVE close), its
 *  words on screen, waiting for the final. */
async function closedTurn(words = 'remind me to call the bank') {
  vi.useFakeTimers();
  vi.resetModules();
  const { useVoiceSession, FINAL_MAX_WAIT_MS } = await import('./useVoiceSession');
  const made = makeVoiceSocket();
  const onTurn = vi.fn();
  const onDiscardedTranscript = vi.fn();
  let wire: Wire = { peek: { text: '', turnId: null }, result: null, error: null, connected: true };
  const view = renderHook(() => useVoiceSession({
    socket: {
      ...made.socket, sttPeek: wire.peek, sttResult: wire.result, sttError: wire.error,
      isConnected: wire.connected,
    },
    mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', endpoint: 'vad', cooldownMs: 500,
    onTurn, onDictate: vi.fn(), onDiscardedTranscript,
  }));
  const set = (patch: Partial<Wire>) => act(async () => { wire = { ...wire, ...patch }; view.rerender(); });
  await act(async () => { await view.result.current.start(); });
  wakeFires = true;
  await act(async () => { onAudioData?.(frame(), 16000); });
  wakeFires = false;
  const turnId = (made.startStt.mock.calls[0][0] as { turnId: number }).turnId;
  await act(async () => { vad.onSpeechStart?.(); });
  if (words) await set({ peek: { text: words, turnId } });
  await act(async () => { vad.onSpeechEnd?.(); });
  expect(view.result.current.voiceState).toBe('stopping');
  return { view, ...made, set, turnId, onTurn, onDiscardedTranscript, FINAL_MAX_WAIT_MS };
}

describe('the final wait', () => {
  it('waits for a slow final -- 19 s -- and delivers it', async () => {
    const h = await closedTurn();
    expect(h.FINAL_MAX_WAIT_MS).toBe(45000);
    await act(async () => { await vi.advanceTimersByTimeAsync(19000); });
    expect(h.view.result.current.voiceState).toBe('stopping');

    await h.set({
      peek: { text: '', turnId: h.turnId },
      result: { text: 'remind me to call the bank', chunkId: 'c1', timestamp: 't', turnId: h.turnId },
    });
    expect(h.onTurn).toHaveBeenCalledWith('remind me to call the bank', expect.anything());
    expect(h.view.result.current.voiceState).toBe('speaking');
  });

  it('closes the stream it opened, naming the turn', async () => {
    const h = await closedTurn();
    expect(h.stopStt).toHaveBeenCalledWith({ turnId: h.turnId });
  });

  it('on expiry keeps the last words shown for the composer and re-arms -- never silently', async () => {
    const h = await closedTurn();
    await act(async () => { await vi.advanceTimersByTimeAsync(45100); });
    expect(h.onDiscardedTranscript).toHaveBeenCalledWith('remind me to call the bank');
    expect(h.view.result.current.errorMessage).toMatch(/kept for the composer/);
    expect(h.view.result.current.voiceState).toBe('cooldown');
    expect(h.onTurn).not.toHaveBeenCalled();
  });

  it('stt_error for the owned turn ends the wait at once', async () => {
    const h = await closedTurn();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await h.set({ error: { turnId: h.turnId, message: 'worker crashed', at: 1 } });
    expect(h.view.result.current.voiceState).toBe('cooldown');
    expect(h.onDiscardedTranscript).toHaveBeenCalledWith('remind me to call the bank');
  });

  it('stt_error for some other turn changes nothing', async () => {
    const h = await closedTurn();
    await h.set({ error: { turnId: h.turnId + 999, message: 'not ours', at: 1 } });
    expect(h.view.result.current.voiceState).toBe('stopping');
  });

  it('a reconnect while stopping re-sends stt_stop for the owned turn; no_stream ends it as a loss', async () => {
    const h = await closedTurn();
    h.stopStt.mockClear();
    await h.set({ connected: false });
    await h.set({ connected: true });
    expect(h.stopStt).toHaveBeenCalledWith({ turnId: h.turnId });

    await h.set({
      peek: { text: '', turnId: h.turnId },
      result: { text: '', chunkId: 'stt-1-nostream-1', timestamp: 't', turnId: h.turnId, reason: 'no_stream' },
    });
    expect(h.view.result.current.voiceState).toBe('cooldown');
    expect(h.onDiscardedTranscript).toHaveBeenCalledWith('remind me to call the bank');
    expect(h.onTurn).not.toHaveBeenCalled();
  });
});

describe('a socket with NO result channel (Live Assist)', () => {
  it('settles a stop at once, with no chip: no final will ever come here', async () => {
    // Live Assist's finals are delivered SERVER-side and never reach this hook,
    // so waiting 45 s for one would hold the mic button in 'listening' and then
    // claim a transcript "never came back".
    vi.useFakeTimers();
    vi.resetModules();
    const { useVoiceSession } = await import('./useVoiceSession');
    const { socket } = makeVoiceSocket();
    const { sttResult: _none, ...noChannel } = socket;
    const view = renderHook(() => useVoiceSession({
      socket: noChannel, mode: 'direct', sink: 'turn', onTurn: vi.fn(), onDictate: vi.fn(),
    }));
    await act(async () => { await view.result.current.start(); });
    await act(async () => { view.result.current.stop(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(view.result.current.voiceState).toBe('idle');
    expect(view.result.current.errorMessage).toBeNull();
  });
});

describe('a DEGRADED final (finalize_failed)', () => {
  it('is never delivered, always preserved with its chip, and its trailing stt_error is not handled twice', async () => {
    const h = await closedTurn();
    await h.set({
      peek: { text: '', turnId: h.turnId },
      result: {
        text: 'remind me to call the bank', chunkId: 'c1', timestamp: 't',
        turnId: h.turnId, reason: 'finalize_failed',
      },
    });
    expect(h.onTurn).not.toHaveBeenCalled();
    expect(h.onDiscardedTranscript).toHaveBeenCalledTimes(1);
    expect(h.onDiscardedTranscript).toHaveBeenCalledWith('remind me to call the bank');
    const chip = 'The recogniser failed to finish -- the last words it showed were kept for the composer';
    expect(h.view.result.current.errorMessage).toBe(chip);
    expect(h.view.result.current.voiceState).toBe('cooldown');

    await h.set({ error: { turnId: h.turnId, message: 'finalize timed out', at: 2 } });
    expect(h.onDiscardedTranscript).toHaveBeenCalledTimes(1);
    expect(h.view.result.current.errorMessage).toBe(chip);
  });
});
