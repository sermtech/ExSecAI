// @vitest-environment jsdom
/**
 * Rebindable wake words through the REAL capture hook
 * (docs/plans/2026-10-25-rebindable-wake-words.md, phase 4a).
 *
 *  - the openWakeWord detector loads every non-off word from the head CATALOG,
 *    and does not arm before the catalog exists (no guessed catalog);
 *  - a word's ROLE is read at FIRE time, so re-pointing a word does not rebuild
 *    the detector, while turning a word on or off (the loaded SET) does, at the
 *    next arm;
 *  - a bound fire opens a turn addressed to its target (pill + earcon at wake)
 *    and the final routes there, unless the transcript head names an agent;
 *  - the binding reaches the final BY TURN ID, never from live state.
 *
 * Scaffolding matches useVoiceSession.routing.test.ts; the detector double
 * reports WHICH head fired, as the real multi-head detector does.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { VoicePeek } from '../lib/voiceTurn';
import { makeVoiceSocket as makeSocket } from '../lib/voiceTestKit';
import type { UseVoiceSessionOptions } from './useVoiceSession';
import { BUILTIN_WAKE_HEADS, type WakeHead, type WakeWords } from '../lib/voiceWakeSet';

let onAudioData: ((data: Float32Array, rate?: number) => void) | null = null;
vi.mock('./useAudioSession', () => ({
  useAudioSession: (opts: { onAudioData: (d: Float32Array, r?: number) => void }) => {
    onAudioData = opts.onAudioData;
    return {
      initSession: vi.fn(async () => {}),
      startRecording: vi.fn(),
      stopRecording: vi.fn(),
      isRecording: false,
      isSessionActive: true,
      getAudioLevel: () => 0,
      destroySession: vi.fn(),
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

/** When set, the next fed frame fires on this head. */
let fireHead: string | null = null;
let fedFrames = 0;
const loadWakeWordDetector = vi.fn(async (_urls: unknown, _config: unknown) => ({
  kind: 'score' as const,
  feed: async () => {
    fedFrames++;
    if (fireHead === null) return { score: 0.1, fired: false };
    return { score: 0.9, fired: true, head: fireHead };
  },
  reset: vi.fn(),
}));
vi.mock('../lib/wakeWord', () => ({
  loadWakeWordDetector: (urls: unknown, config: unknown) => loadWakeWordDetector(urls, config),
  WAKE_WORD_MODEL_URLS: { mel: '/models/mel.onnx', embedding: '/models/emb.onnx', wake: '/models/hey_jarvis_v0.1.onnx' },
}));
vi.mock('../lib/chime', () => ({ beep: vi.fn(), playChime: vi.fn(), getBeepCtx: () => null }));

const frame = () => new Float32Array(1280);
const PHOENIX: WakeHead = { id: 'hey_phoenix', phrase: 'hey phoenix', names: [], url: '/api/voice/wake-heads/hey_phoenix.onnx?v=abc' };
const NOVA: WakeHead = { id: 'hey_nova', phrase: 'hey nova', names: [], url: '/api/voice/wake-heads/hey_nova.onnx?v=def' };
const CATALOG: readonly WakeHead[] = [...BUILTIN_WAKE_HEADS, PHOENIX, NOVA];
const ROUTING = {
  mode: 'multi',
  unaddressed: 'cancel',
  agents: [
    { phrase: 'agent work', workspaceId: 'ws-work' },
    { phrase: 'agent church', workspaceId: 'ws-church' },
  ],
} as const;
const BOUND: WakeWords = { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-work' } };

beforeEach(() => {
  onAudioData = null;
  fireHead = null;
  fedFrames = 0;
  loadWakeWordDetector.mockClear();
  vadCallbacks.onSpeechEnd = undefined;
  vadCallbacks.onSpeechStart = undefined;
});
afterEach(() => { vi.useRealTimers(); vi.resetModules(); });

type SttResult = { text: string; chunkId: string; timestamp: string; turnId?: number | null } | null;
type Props = { peek: VoicePeek; result: SttResult; opts: Partial<UseVoiceSessionOptions> };

async function mount(opts: Partial<UseVoiceSessionOptions> = {}) {
  vi.resetModules();
  const { useVoiceSession } = await import('./useVoiceSession');
  const { socket, startStt } = makeSocket();
  const onTurn = vi.fn();
  const onAddressCue = vi.fn();
  const onCueBoundary = vi.fn();
  const onDiscardedTranscript = vi.fn();
  const view = renderHook(
    ({ peek, result, opts: o }: Props) => useVoiceSession({
      socket: { ...socket, sttPeek: peek, sttResult: result },
      mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', endpoint: 'vad',
      routing: ROUTING, wakeHeads: CATALOG, wakeWords: BOUND,
      onTurn, onDictate: vi.fn(), onAddressCue, onCueBoundary, onDiscardedTranscript,
      ...o,
    }),
    { initialProps: { peek: { text: '', turnId: null }, result: null, opts } as Props },
  );
  await act(async () => { await view.result.current.start(); });
  return { view, startStt, onTurn, onAddressCue, onCueBoundary, onDiscardedTranscript, opts };
}
type Mounted = Awaited<ReturnType<typeof mount>>;

/** Fire `head` and return the turn id the woken turn opened. */
async function fire(h: Mounted, head: string): Promise<number> {
  const before = h.startStt.mock.calls.length;
  fireHead = head;
  await act(async () => { onAudioData?.(frame(), 16000); });
  fireHead = null;
  expect(h.startStt.mock.calls.length).toBe(before + 1);
  return (h.startStt.mock.calls[before][0] as { turnId: number }).turnId;
}

async function finish(h: Mounted, turnId: number, text: string) {
  await act(async () => { vadCallbacks.onSpeechStart?.(); });
  await act(async () => { vadCallbacks.onSpeechEnd?.(); });
  await act(async () => {
    h.view.rerender({ peek: { text: '', turnId }, result: { text, chunkId: `c${turnId}`, timestamp: 't', turnId }, opts: h.opts });
  });
}

describe('what the detector loads', () => {
  it('default config: only the built-in jarvis head, at the shared threshold', async () => {
    await mount({ wakeWords: undefined, wakeHeads: undefined, wakeThreshold: 0.6 });
    expect(loadWakeWordDetector).toHaveBeenCalledTimes(1);
    expect(loadWakeWordDetector.mock.calls[0]).toEqual([
      { mel: '/models/mel.onnx', embedding: '/models/emb.onnx', heads: { hey_jarvis: '/models/hey_jarvis_v0.1.onnx' } },
      expect.objectContaining({ heads: [{ id: 'hey_jarvis', threshold: 0.6 }] }),
    ]);
  });

  it('every non-off word from the catalog, catalog order, one shared threshold; an off word is not loaded', async () => {
    await mount({ wakeThreshold: 0.55 });
    expect(loadWakeWordDetector.mock.calls[0]).toEqual([
      { mel: '/models/mel.onnx', embedding: '/models/emb.onnx', heads: {
        hey_jarvis: '/models/hey_jarvis_v0.1.onnx', hey_phoenix: PHOENIX.url,
      } },
      expect.objectContaining({ heads: [{ id: 'hey_jarvis', threshold: 0.55 }, { id: 'hey_phoenix', threshold: 0.55 }] }),
    ]);
  });

  it('does not arm before the catalog has loaded -- nothing loaded, nothing fed, no error', async () => {
    const h = await mount({ wakeHeads: null });
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(loadWakeWordDetector).not.toHaveBeenCalled();
    expect(fedFrames).toBe(0);
    expect(h.view.result.current.errorMessage).toBeNull();
  });

  it('a catalog that failed to load is reported like any wake load failure, and the session pauses', async () => {
    const h = await mount({ wakeHeads: null, wakeHeadsError: 'GET /api/voice/wake-heads 500' });
    expect(loadWakeWordDetector).not.toHaveBeenCalled();
    expect(h.view.result.current.errorMessage).toBe('Wake word unavailable: GET /api/voice/wake-heads 500');
    expect(h.view.result.current.voiceState).toBe('idle');
  });

  it('a word naming a head the catalog lacks fails loudly, naming it', async () => {
    const h = await mount({ wakeWords: { hey_jarvis: 'general', hey_ghost: 'general' } });
    expect(h.view.result.current.errorMessage).toBe('Wake word unavailable: wake word "hey_ghost" is not installed');
  });

  it('the sherpa engine path is unchanged: no catalog needed', async () => {
    vi.doMock('../lib/sherpaWake', () => ({
      loadSherpaWakeDetector: vi.fn(async () => ({ kind: 'hit' as const, feed: async () => ({ score: 0, fired: false }), reset: vi.fn() })),
    }));
    const h = await mount({ wakeEngine: 'sherpa', wakeHeads: null });
    expect(h.view.result.current.errorMessage).toBeNull();
    expect(loadWakeWordDetector).not.toHaveBeenCalled();
    vi.doUnmock('../lib/sherpaWake');
  });
});

describe('a general fire is today\'s path', () => {
  it('no pill at wake, and the unaddressed policy still applies', async () => {
    const h = await mount();
    const turn = await fire(h, 'hey_jarvis');
    expect(h.view.result.current.addressHeard).toBeNull();
    expect(h.onAddressCue).not.toHaveBeenCalled();
    await finish(h, turn, 'jarvis fix the build');
    expect(h.onTurn).not.toHaveBeenCalled();
    expect(h.onCueBoundary).toHaveBeenCalledWith('cancelled', { reason: 'no_address' });
    expect(h.onDiscardedTranscript).toHaveBeenCalledWith('jarvis fix the build');
  });

  it('a general fire that names an agent routes exactly as before', async () => {
    const h = await mount();
    const turn = await fire(h, 'hey_jarvis');
    await finish(h, turn, 'jarvis agent church open the bulletin');
    expect(h.onTurn).toHaveBeenCalledWith('open the bulletin', expect.objectContaining({
      action: { type: 'route', workspaceId: 'ws-church', phrase: 'agent church' },
    }));
  });
});

describe('a bound fire', () => {
  it('lights the pill and the earcon AT WAKE and routes the final to its target', async () => {
    const h = await mount();
    const turn = await fire(h, 'hey_phoenix');
    expect(h.view.result.current.addressHeard).toBe('agent work');
    expect(h.onAddressCue).toHaveBeenCalledWith('agent work', 'ws-work');
    await finish(h, turn, 'Phoenix, fix the build');
    expect(h.onTurn).toHaveBeenCalledWith('fix the build', expect.objectContaining({
      action: { type: 'route', workspaceId: 'ws-work', phrase: 'agent work' },
    }));
  });

  it('a transcript head naming another agent overrides the binding', async () => {
    const h = await mount();
    const turn = await fire(h, 'hey_phoenix');
    await finish(h, turn, 'phoenix agent church open the bulletin');
    expect(h.onTurn).toHaveBeenCalledWith('open the bulletin', expect.objectContaining({
      action: { type: 'route', workspaceId: 'ws-church', phrase: 'agent church' },
    }));
  });

  it('strips the FIRED word\'s tail from the payload, never another word\'s', async () => {
    const h = await mount();
    const turn = await fire(h, 'hey_phoenix');
    await finish(h, turn, 'phoenix jarvis is the other word');
    expect(h.onTurn).toHaveBeenCalledWith('jarvis is the other word', expect.anything());
  });

  it('a binding whose workspace left the roster is cancelled loudly, words kept', async () => {
    const h = await mount({ wakeWords: { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-gone' } } });
    const turn = await fire(h, 'hey_phoenix');
    expect(h.view.result.current.addressHeard).toBeNull();
    await finish(h, turn, 'phoenix fix the build');
    expect(h.onTurn).not.toHaveBeenCalled();
    expect(h.onCueBoundary).toHaveBeenCalledWith('cancelled', { reason: 'dangling_binding' });
    expect(h.onDiscardedTranscript).toHaveBeenCalledWith('phoenix fix the build');
    expect(h.view.result.current.errorMessage).toMatch(/no longer in the roster/);
  });

  it('the binding rides the TURN: a re-bind while the final is in flight does not move it', async () => {
    const h = await mount();
    const turn = await fire(h, 'hey_phoenix');
    await act(async () => { vadCallbacks.onSpeechStart?.(); });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    // The owner re-points the word before this turn's final lands.
    h.opts.wakeWords = { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-church' } };
    await act(async () => {
      h.view.rerender({ peek: { text: '', turnId: turn }, result: { text: 'phoenix fix the build', chunkId: 'c', timestamp: 't', turnId: turn }, opts: h.opts });
    });
    expect(h.onTurn).toHaveBeenCalledWith('fix the build', expect.objectContaining({
      action: { type: 'route', workspaceId: 'ws-work', phrase: 'agent work' },
    }));
  });
});

describe('rebinding and the detector', () => {
  it('a role-only change is read at FIRE time and rebuilds nothing', async () => {
    const h = await mount();
    h.opts.wakeWords = { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-church' } };
    await act(async () => { h.view.rerender({ peek: { text: '', turnId: null }, result: null, opts: h.opts }); });
    act(() => { h.view.result.current.pause({ keepMic: true }); });
    await act(async () => { await h.view.result.current.start(); });
    expect(loadWakeWordDetector).toHaveBeenCalledTimes(1);
    await fire(h, 'hey_phoenix');
    expect(h.view.result.current.addressHeard).toBe('agent church');
  });

  it('a SET change (a word turned on) rebuilds the detector at the next arm', async () => {
    const h = await mount();
    h.opts.wakeWords = { ...BOUND, hey_nova: 'general' };
    await act(async () => { h.view.rerender({ peek: { text: '', turnId: null }, result: null, opts: h.opts }); });
    act(() => { h.view.result.current.pause({ keepMic: true }); });
    await act(async () => { await h.view.result.current.start(); });
    expect(loadWakeWordDetector).toHaveBeenCalledTimes(2);
    expect((loadWakeWordDetector.mock.calls[1][0] as { heads: object }).heads).toEqual({
      hey_jarvis: '/models/hey_jarvis_v0.1.onnx', hey_phoenix: PHOENIX.url, hey_nova: NOVA.url,
    });
  });

  it('a fire from a word turned OFF since the detector was built is ignored', async () => {
    const h = await mount();
    h.opts.wakeWords = { hey_jarvis: 'general' };
    await act(async () => { h.view.rerender({ peek: { text: '', turnId: null }, result: null, opts: h.opts }); });
    fireHead = 'hey_phoenix';
    await act(async () => { onAudioData?.(frame(), 16000); });
    fireHead = null;
    expect(h.startStt).not.toHaveBeenCalled();
    expect(h.view.result.current.voiceState).toBe('armed');
  });
});
