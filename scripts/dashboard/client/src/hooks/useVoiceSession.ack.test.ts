// @vitest-environment jsdom
/**
 * stt_accepted gating: a turn sends NO audio until the server acknowledges its
 * stt_start; buffered audio is flushed in order on the ack, replayed whole after
 * a reconnect. A missing ack is a NOTICE, not a close: the buffer is kept to the
 * ceiling, and only the ceiling with no ack ever seen is unreachable.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { VoiceSocket } from './useVoiceSession';
import { makeVoiceSocket } from '../lib/voiceTestKit';
import { ABSOLUTE_MAX_TURN_MS } from '../lib/voiceSessionMachine';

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
vi.mock('./useVad', () => ({
  useVad: () => ({
    init: vi.fn(async () => {}), feedAudio: vi.fn(), flush: vi.fn(async () => {}),
    reset: vi.fn(), isLoading: false, isReady: true, error: null, destroy: vi.fn(),
    dropBacklog: vi.fn(),
    takeFrameStats: () => ({
      framesEnqueued: 0, framesProcessed: 0, skipped: 0, fallbackChunks: 0, maxScore: 0, longestRunMs: 0, misfires: 0,
    }),
  }),
}));
const offlineCue = vi.fn();
vi.mock('../lib/chime', () => ({
  beep: vi.fn(), playChime: vi.fn(), getBeepCtx: () => null, offlineCue: () => offlineCue(),
}));

const frame = (v: number) => new Float32Array(1280).fill(v);

beforeEach(() => { onAudioData = null; offlineCue.mockClear(); });
afterEach(() => { vi.useRealTimers(); vi.resetModules(); });

async function setup(initial: Partial<VoiceSocket> = {}) {
  vi.resetModules();
  const mod = await import('./useVoiceSession');
  const made = makeVoiceSocket({ sttAccepted: null, ...initial });
  let sock: VoiceSocket = made.socket;
  const onNotice = vi.fn();
  const hook = renderHook(() => mod.useVoiceSession({
    socket: sock, mode: 'direct', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(), onNotice,
  }));
  await act(async () => { await hook.result.current.start(); });
  const update = (patch: Partial<VoiceSocket>) => {
    sock = { ...sock, ...patch };
    hook.rerender();
  };
  const turnId = () => made.startStt.mock.calls.at(-1)![0].turnId as number;
  return { ...made, hook, update, turnId, mod, onNotice };
}

describe('stt_accepted gating', () => {
  it('sends no frames before the ack, then flushes them in order and streams live', async () => {
    const t = await setup();
    act(() => { onAudioData!(frame(0.1)); onAudioData!(frame(0.2)); });
    expect(t.sendAudioBinary).not.toHaveBeenCalled();

    act(() => { t.update({ sttAccepted: { turnId: t.turnId(), at: 1 } }); });
    expect(t.sendAudioBinary).toHaveBeenCalledTimes(2);
    const first = new Int16Array(t.sendAudioBinary.mock.calls[0][0] as ArrayBuffer)[0];
    const second = new Int16Array(t.sendAudioBinary.mock.calls[1][0] as ArrayBuffer)[0];
    expect(first).toBeLessThan(second);

    act(() => { onAudioData!(frame(0.3)); });
    expect(t.sendAudioBinary).toHaveBeenCalledTimes(3);
  });

  it('ignores an ack for a different turn', async () => {
    const t = await setup();
    act(() => { onAudioData!(frame(0.1)); });
    act(() => { t.update({ sttAccepted: { turnId: t.turnId() + 99, at: 1 } }); });
    expect(t.sendAudioBinary).not.toHaveBeenCalled();
  });

  it('no ack within 3 s: a notice and the offline cue ONCE, the buffer KEPT; an ack at 10 s flushes it all', async () => {
    // 2026-10-08 15:01:16Z: the server's main thread was blocked 74 s, the link
    // was up, and the old 3 s timeout called it unreachable and DISCARDED ~3 s
    // of the owner's speech. A stall costs latency now, never words.
    vi.useFakeTimers();
    const t = await setup();
    act(() => { onAudioData!(frame(0.1)); });
    await act(async () => { vi.advanceTimersByTime(t.mod.STT_ACK_NOTICE_MS + 10); });
    expect(offlineCue).toHaveBeenCalledTimes(1);
    expect(t.onNotice).toHaveBeenCalledWith('Still connecting to the server -- keep talking, nothing is lost');
    expect(t.stopStt).not.toHaveBeenCalled();
    expect(t.hook.result.current.errorMessage).toBeNull();

    act(() => { onAudioData!(frame(0.2)); });
    await act(async () => { vi.advanceTimersByTime(7000); });   // 10 s in, still no ack
    expect(offlineCue).toHaveBeenCalledTimes(1);                 // once per turn, not per window
    act(() => { onAudioData!(frame(0.3)); });
    expect(t.sendAudioBinary).not.toHaveBeenCalled();

    act(() => { t.update({ sttAccepted: { turnId: t.turnId(), at: 1 } }); });
    expect(t.sendAudioBinary).toHaveBeenCalledTimes(3);
    const sent = t.sendAudioBinary.mock.calls.map((c) => new Int16Array(c[0] as ArrayBuffer)[0]);
    expect(sent[0]).toBeLessThan(sent[1]);
    expect(sent[1]).toBeLessThan(sent[2]);
  });

  it('only the CEILING with no ack ever seen is unreachable', async () => {
    vi.useFakeTimers();
    const t = await setup();
    act(() => { onAudioData!(frame(0.1)); });
    await act(async () => { vi.advanceTimersByTime(ABSOLUTE_MAX_TURN_MS + 10); });
    expect(t.hook.result.current.errorMessage).toBe("Can't reach the server -- nothing was sent");
    expect(t.stopStt).toHaveBeenCalled();
  });

  it('the buffer holds a whole turn up to the ceiling', () => {
    // 60 s used to be the cap, so a turn longer than that lost its head on a
    // reconnect replay. The ceiling is the bound now: 120 s = 3.84 MB.
    return import('./useVoiceSession').then((mod) => {
      expect(mod.TURN_PCM_BUFFER_MAX_BYTES).toBe((ABSOLUTE_MAX_TURN_MS / 1000) * 16000 * 2);
    });
  });

  it('no notice once acked', async () => {
    vi.useFakeTimers();
    const t = await setup();
    act(() => { t.update({ sttAccepted: { turnId: t.turnId(), at: 1 } }); });
    await act(async () => { vi.advanceTimersByTime(t.mod.STT_ACK_NOTICE_MS * 2); });
    expect(offlineCue).not.toHaveBeenCalled();
    expect(t.onNotice).not.toHaveBeenCalled();
  });

  it('a reconnect mid-turn re-sends stt_start and replays the WHOLE buffer after the new ack', async () => {
    const t = await setup();
    const id = t.turnId();
    act(() => { onAudioData!(frame(0.1)); });
    act(() => { t.update({ sttAccepted: { turnId: id, at: 1 } }); });
    act(() => { onAudioData!(frame(0.2)); });
    expect(t.sendAudioBinary).toHaveBeenCalledTimes(2);
    t.sendAudioBinary.mockClear();
    t.startStt.mockClear();

    act(() => { t.update({ isConnected: false }); });
    act(() => { onAudioData!(frame(0.3)); });          // spoken during the gap (real sendBinary drops it)
    t.sendAudioBinary.mockClear();
    act(() => { t.update({ isConnected: true }); });
    expect(t.startStt).toHaveBeenCalledTimes(1);
    expect(t.startStt.mock.calls[0][0].turnId).toBe(id);
    expect(t.sendAudioBinary).not.toHaveBeenCalled();  // not until re-acked

    act(() => { t.update({ sttAccepted: { turnId: id, at: 2 } }); });
    expect(t.sendAudioBinary).toHaveBeenCalledTimes(3);
  });

  it('a socket without the field is not gated', async () => {
    vi.resetModules();
    const mod = await import('./useVoiceSession');
    const { socket, sendAudioBinary } = makeVoiceSocket();
    const hook = renderHook(() => mod.useVoiceSession({
      socket, mode: 'direct', sink: 'dictate', onDictate: vi.fn(), onTurn: vi.fn(),
    }));
    await act(async () => { await hook.result.current.start(); });
    act(() => { onAudioData!(frame(0.1)); });
    expect(sendAudioBinary).toHaveBeenCalledTimes(1);
  });
});
