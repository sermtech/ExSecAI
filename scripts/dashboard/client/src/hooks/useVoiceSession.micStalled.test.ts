// @vitest-environment jsdom
/**
 * A DEAF ARMED SESSION SAYS SO AND REPAIRS ITSELF (design
 * docs/plans/2026-10-08-voice-turn-limbo-design.md, section 3.6).
 *
 * Measured in the owner's trace: 2026-10-07 21:04:49Z `mic.AUDIO STALLED`
 * (audioContextState=suspended) while ARMED, and `mic.audio RECOVERED` only at
 * 21:16:17Z -- 11.5 minutes in which "Hey Jarvis" reached nothing and the pill
 * said ON. 2026-10-08 17:53:45Z the same stall and NO recovery before the next
 * page load. The stall guard reported both; the hook ignored any stall outside
 * `capturing`, after logging a misleading "turn ABANDONED" for a turn that did
 * not exist.
 *
 * Only the browser leaves are doubled (the audio session, the VAD, the ONNX
 * detector, the beeps); the reducer and the hook are real.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { makeVoiceSocket as makeSocket } from '../lib/voiceTestKit';

// --- microphone double: hands every callback to the test --------------------
interface AudioOpts {
  onAudioData: (d: Float32Array, r?: number) => void;
  onError: (err: Error) => void;
  onAudioStall?: (detail: { sinceMs: number; audioContextState: string }) => void;
  onMicDropped?: () => void;
  onMicReconnected?: (detail: { attempt: number }) => void;
}
let audio: AudioOpts | null = null;
const audioStartRecording = vi.fn();
const audioStopRecording = vi.fn();
const audioDestroySession = vi.fn();

vi.mock('./useAudioSession', () => ({
  useAudioSession: (opts: AudioOpts) => {
    audio = opts;
    return {
      initSession: vi.fn(async () => {}),
      startRecording: audioStartRecording,
      stopRecording: audioStopRecording,
      isRecording: false,
      isSessionActive: true,
      getAudioLevel: () => 0,
      getWaveform: () => ({ data: new Float32Array(0), seq: 0 }),
      setWaveCapture: vi.fn(),
      destroySession: audioDestroySession,
      getSampleRate: () => 48000,
      getState: () => 'suspended' as AudioContextState,
      getTrackSettings: () => null,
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

let wakeFires = false;
vi.mock('../lib/wakeWord', () => ({
  loadWakeWordDetector: vi.fn(async () => ({
    feed: async () => ({ score: wakeFires ? 0.9 : 0.1, fired: wakeFires }),
    reset: vi.fn(),
  })),
  WAKE_WORD_MODEL_URLS: { mel: 'm', embedding: 'e', wake: 'w' },
}));

vi.mock('../lib/chime', () => ({
  beep: vi.fn(), playChime: vi.fn(), offlineCue: vi.fn(), getBeepCtx: () => null,
}));

/** Every trace stage, in order. The trace IS the contract here: it is the only
 *  record the owner has of what the session did while nobody was looking. */
const trace: string[] = [];
vi.mock('../lib/voiceLog', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/voiceLog')>();
  return {
    ...real,
    voiceLog: (stage: string, detail?: Record<string, unknown>) => {
      trace.push(stage);
      real.voiceLog(stage, detail);
    },
  };
});

const frame = () => new Float32Array(1280);
const NO_AUDIO = new Error(
  'The microphone opened but no audio arrived. Audio may be blocked or interrupted -- try again.',
);

/** RDP audio endpoints come and go as DEVICES; jsdom has no mediaDevices. */
let mediaDevices: EventTarget;

beforeEach(() => {
  audio = null;
  audioStartRecording.mockClear();
  audioStopRecording.mockClear();
  audioDestroySession.mockClear();
  wakeFires = false;
  trace.length = 0;
  mediaDevices = new EventTarget();
  Object.defineProperty(navigator, 'mediaDevices', { value: mediaDevices, configurable: true });
  vi.useFakeTimers();
});

afterEach(() => { vi.useRealTimers(); vi.resetModules(); });

async function importHook() {
  vi.resetModules();
  return await import('./useVoiceSession');
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

/** Enabled, armed, microphone open, nothing streamed. */
async function renderArmed() {
  const mod = await importHook();
  const { socket } = makeSocket();
  const onNotice = vi.fn();
  const view = renderHook(() => mod.useVoiceSession({
    socket, mode: 'wake', wakeEngine: 'openwakeword', sink: 'turn', cooldownMs: 500, onNotice,
    onDictate: vi.fn(), onTurn: vi.fn(),
  }));
  await act(async () => { await view.result.current.start(); });
  expect(view.result.current.voiceState).toBe('armed');
  audioStartRecording.mockClear();
  return { view, onNotice, mod };
}

function stall() {
  act(() => { audio?.onAudioStall?.({ sinceMs: 2143, audioContextState: 'suspended' }); });
}

describe('a microphone that stalls while ARMED', () => {
  it('publishes micState stalled and tells the user ONCE -- no phantom "turn ABANDONED"', async () => {
    const { view, onNotice } = await renderArmed();
    expect(view.result.current.micState).toBe('ok');

    stall();

    expect(view.result.current.micState).toBe('stalled');
    expect(onNotice).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenCalledWith('Mic paused -- reconnecting');
    expect(trace).toContain('mic.stalled while armed');
    // There was no turn to abandon; that line sent the reader hunting for one.
    expect(trace.some((l) => l.startsWith('turn ABANDONED'))).toBe(false);
    // Nothing about the session changed: it is still armed, nothing is an error.
    expect(view.result.current.voiceState).toBe('armed');
    expect(view.result.current.errorMessage).toBe(null);

    // A second report of the same outage is not a second notice.
    stall();
    expect(onNotice).toHaveBeenCalledTimes(1);
  });

  it('rebuilds the audio session after 10 s still stalled: pause WITHOUT keepMic, then start', async () => {
    const { view, mod } = await renderArmed();
    stall();

    await advance(mod.MIC_STALL_REBUILD_MS - 100);
    expect(audioDestroySession).not.toHaveBeenCalled();

    await advance(100);
    // The device is RELEASED (a resume() on the dead context is what has not
    // worked) and opened again, outside any gesture.
    expect(audioDestroySession).toHaveBeenCalledTimes(1);
    expect(audioStartRecording).toHaveBeenCalledTimes(1);
    expect(trace).toContain('mic.rebuild attempt 1');
    expect(view.result.current.voiceState).toBe('armed');
    expect(view.result.current.micState).toBe('stalled');

    // The rebuilt session delivers frames: repaired.
    await act(async () => { audio?.onAudioData(frame(), 16000); });
    expect(view.result.current.micState).toBe('ok');
    expect(trace).toContain('mic.rebuild OK');
  });

  it('a stall that recovers before 10 s clears micState and cancels the rebuild', async () => {
    const { view, mod } = await renderArmed();
    stall();
    await advance(3000);

    // `mic.audio RECOVERED`: frames are flowing again.
    await act(async () => { audio?.onAudioData(frame(), 16000); });
    expect(view.result.current.micState).toBe('ok');

    await advance(mod.MIC_STALL_REBUILD_MS * 10);
    expect(audioDestroySession).not.toHaveBeenCalled();
    expect(trace.some((l) => l.startsWith('mic.rebuild'))).toBe(false);
  });

  it('three rebuilds that stay silent end in the self-off error, at 10 s / 30 s / 60 s', async () => {
    const { view, mod } = await renderArmed();
    stall();

    // Attempt 1 at 10 s; the reopened mic delivers nothing (the open watchdog).
    await advance(mod.MIC_STALL_REBUILD_MS);
    expect(audioDestroySession).toHaveBeenCalledTimes(1);
    await act(async () => { audio?.onError(NO_AUDIO); });
    // NOT the failed-session path yet: still armed, still no error, still trying.
    expect(view.result.current.errorMessage).toBe(null);
    expect(view.result.current.voiceState).toBe('armed');
    expect(view.result.current.micState).toBe('stalled');

    await advance(30000 - 1);
    expect(audioDestroySession).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(audioDestroySession).toHaveBeenCalledTimes(2);
    expect(trace).toContain('mic.rebuild attempt 2');
    await act(async () => { audio?.onError(NO_AUDIO); });
    expect(view.result.current.errorMessage).toBe(null);

    await advance(60000);
    expect(audioDestroySession).toHaveBeenCalledTimes(3);
    expect(trace).toContain('mic.rebuild attempt 3');
    await act(async () => { audio?.onError(NO_AUDIO); });

    // NOW the existing failed-session path: idle + an error naming the cause,
    // which is what makes the wake agent switch itself off (one click back on).
    expect(trace).toContain('mic.rebuild FAILED');
    expect(view.result.current.voiceState).toBe('idle');
    expect(view.result.current.errorMessage).toBe(
      'The microphone went silent and could not be reopened -- switch it back on',
    );
    expect(view.result.current.micState).toBe('ok');
    // And the device is released, not left open behind an OFF switch.
    expect(audioDestroySession).toHaveBeenCalledTimes(4);

    // Nothing is left scheduled.
    await advance(120000);
    expect(audioDestroySession).toHaveBeenCalledTimes(4);
  });

  it('a revoked permission during a rebuild fails straight away, it is never retried', async () => {
    const { view, mod } = await renderArmed();
    stall();
    await advance(mod.MIC_STALL_REBUILD_MS);
    // useAudioSession names a refused permission after the DOMException.
    const denied = new Error('Microphone access denied. Please allow microphone access in browser settings.');
    denied.name = 'NotAllowedError';
    await act(async () => { audio?.onError(denied); });
    expect(trace).not.toContain('mic.rebuild attempt 1 failed');
    expect(view.result.current.voiceState).toBe('idle');
    expect(view.result.current.errorMessage).toMatch(/access denied/);
  });

  it('a devicechange while stalled rebuilds IMMEDIATELY', async () => {
    const { view } = await renderArmed();
    stall();
    await advance(1000);
    expect(audioDestroySession).not.toHaveBeenCalled();

    await act(async () => { mediaDevices.dispatchEvent(new Event('devicechange')); });

    expect(audioDestroySession).toHaveBeenCalledTimes(1);
    expect(trace).toContain('mic.rebuild attempt 1');
    expect(view.result.current.voiceState).toBe('armed');
  });

  it('a devicechange with a healthy microphone does nothing', async () => {
    await renderArmed();
    await act(async () => { mediaDevices.dispatchEvent(new Event('devicechange')); });
    expect(audioDestroySession).not.toHaveBeenCalled();
  });

  it('switching the session off while stalled cancels the rebuild', async () => {
    const { view, mod } = await renderArmed();
    stall();
    act(() => { view.result.current.pause(); });
    expect(view.result.current.micState).toBe('ok');
    audioDestroySession.mockClear();

    await advance(mod.MIC_STALL_REBUILD_MS * 20);
    expect(audioDestroySession).not.toHaveBeenCalled();
    expect(audioStartRecording).not.toHaveBeenCalled();
  });
});

describe('the track-ended re-acquire owns ITS outage', () => {
  it('no rebuild runs while useAudioSession is re-opening a dropped track', async () => {
    const { view, mod } = await renderArmed();
    stall();
    // The track then ENDS: useAudioSession's own re-open loop begins.
    act(() => { audio?.onMicDropped?.(); });

    await advance(mod.MIC_STALL_REBUILD_MS * 3);
    expect(audioDestroySession).not.toHaveBeenCalled();
    expect(trace.some((l) => l.startsWith('mic.rebuild'))).toBe(false);

    // ...and its success clears the pill.
    act(() => { audio?.onMicReconnected?.({ attempt: 1 }); });
    expect(view.result.current.micState).toBe('ok');
  });

  it('a dropped track while armed does not itself publish a stall', async () => {
    const { view } = await renderArmed();
    act(() => { audio?.onMicDropped?.(); });
    expect(view.result.current.micState).toBe('ok');
  });
});

describe('a stall INSIDE capturing is the existing AUDIO_STALL path', () => {
  it('closes the turn as audioStall with its chip, exactly as before', async () => {
    const { view } = await renderArmed();
    wakeFires = true;
    await act(async () => { audio?.onAudioData(frame(), 16000); });
    wakeFires = false;
    await act(async () => { await Promise.resolve(); });
    expect(view.result.current.voiceState).toBe('capturing');

    stall();

    expect(view.result.current.voiceState).toBe('stopping');
    expect(view.result.current.errorMessage).toMatch(/stopped sending audio mid-turn/);
    expect(trace.some((l) => l.startsWith('turn ABANDONED'))).toBe(true);
  });

  it('never rebuilds while a turn is still owed its final -- it waits for armed', async () => {
    const { view, mod } = await renderArmed();
    wakeFires = true;
    await act(async () => { audio?.onAudioData(frame(), 16000); });
    wakeFires = false;
    await act(async () => { await Promise.resolve(); });
    stall();
    expect(view.result.current.voiceState).toBe('stopping');

    // Pausing here would forget the turn and drop its final unannounced.
    await advance(mod.MIC_STALL_REBUILD_MS + 2000);
    expect(audioDestroySession).not.toHaveBeenCalled();
  });
});
