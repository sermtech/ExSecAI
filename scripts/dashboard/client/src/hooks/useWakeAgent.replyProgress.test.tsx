// @vitest-environment jsdom
/**
 * THE REPLY WAIT EXTENDS ON EVIDENCE, NOT ON A LATCHED BOOLEAN
 * (docs/plans/2026-10-08-voice-turn-limbo-design.md, section 3.5).
 *
 * The capture session's reply-wait backstop asks `isReplyActive()` at every
 * `replyTimeoutMs` boundary and extends while it reads true. It used to read
 * `isStreaming || appTalking` -- two flags either of which can latch (isStreaming
 * is never reset on a socket drop). Measured 2026-10-08 15:01:24Z-15:08:01Z: six
 * minutes forty seconds in `speaking`, `reply wait EXTENDED` x4, after a turn
 * that delivered NOTHING. Now an extension also needs PROGRESS inside the last
 * window: a speech-activity event, an isStreaming edge, or a stream delta.
 *
 * Same doubles as useWakeAgent.test.tsx (mic, VAD, wake detector, config API),
 * cut down to what a speaking-state test needs; the hook, useVoiceSession and the
 * reducer are real. Fake timers are installed BEFORE the turn, because the reply
 * wait is armed during it and a timer on the real clock never fires here.
 */
import { mergeWakeWords } from '../lib/voiceWakeSet';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { publishCaptureDeviceId } from '../lib/captureDeviceId';
import { getVoiceConfig, updateVoiceConfig } from '../lib/api/voice';
import type { VoiceConfig, VoiceConfigPatch } from '../lib/api/voice';
import { MIGRATION_MARKER } from '../lib/voiceSettingsMigration';
import { defaultVoiceConfig } from '../lib/voiceTestKit';
import { CHAT_TTS_SOURCE, publishSpeechActivity } from '../lib/tts-event-source';
import { __resetVoiceBus } from '../lib/ambient/voice-bus';
import type { WakeAgentSocket } from './useWakeAgent';

vi.mock('../lib/api/voice', () => ({
  getVoiceConfig: vi.fn(),
  updateVoiceConfig: vi.fn(),
  fetchWakeHeads: vi.fn(async () => [
    { id: 'hey_jarvis', phrase: 'hey jarvis', names: ['jarvis'], url: '/models/hey_jarvis_v0.1.onnx', builtIn: true },
  ]),
}));
vi.mock('../lib/api/captures', () => ({
  listCaptureDevices: vi.fn(async () => []),
  updateCaptureDeviceSettings: vi.fn(async () => undefined),
}));
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

let onAudioData: ((data: Float32Array, rate?: number) => void) | null = null;
const audioStartRecording = vi.fn();
vi.mock('./useAudioSession', () => ({
  useAudioSession: (opts: { onAudioData: (d: Float32Array, r?: number) => void }) => {
    onAudioData = opts.onAudioData;
    return {
      initSession: vi.fn(async () => {}),
      startRecording: audioStartRecording,
      stopRecording: vi.fn(),
      isRecording: false,
      isSessionActive: true,
      getAudioLevel: () => 0,
      getWaveform: () => ({ data: new Float32Array([0]), seq: 1 }),
      setWaveCapture: vi.fn(),
      destroySession: vi.fn(),
      getSampleRate: () => 48000,
      getState: () => 'running' as AudioContextState,
      getTrackSettings: () => null,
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
        framesEnqueued: 0, framesProcessed: 0, skipped: 0, fallbackChunks: 0,
        maxScore: 0, longestRunMs: 0, misfires: 0,
      }),
    };
  },
}));

let wakeFires = false;
vi.mock('../lib/wakeWord', () => ({
  loadWakeWordDetector: vi.fn(async () => ({
    feed: async () => ({ score: wakeFires ? 0.93 : 0.1, fired: wakeFires }),
    reset: vi.fn(),
  })),
  WAKE_WORD_MODEL_URLS: { mel: 'm', embedding: 'e', wake: 'w' },
}));
vi.mock('../lib/chime', () => ({ beep: vi.fn(), playChime: vi.fn(), getBeepCtx: () => null, playEarcon: vi.fn() }));

/** The reply-wait window. Mirrors the hook's constant deliberately: a test that
 *  imports the value it is timing against cannot notice it changing. */
const WINDOW_MS = 90_000;
const THIS_DEVICE = 'dev-desktop';

let serverConfig: VoiceConfig;
let qc: QueryClient;
let infoSpy: { mock: { calls: unknown[][] }; mockRestore: () => void };
const mounted: Array<{ unmount: () => void }> = [];

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

/** Every trace line written so far. voiceLog echoes each one to console.info. */
const traceLines = (): string[] => infoSpy.mock.calls.map((c) => String(c[0]));
const countLines = (needle: string) => traceLines().filter((l) => l.includes(needle)).length;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(MIGRATION_MARKER, '1');
  publishCaptureDeviceId(THIS_DEVICE);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  serverConfig = defaultVoiceConfig();
  // These tests drive the openWakeWord double above; sherpa is the shipped default.
  serverConfig.wake = { ...serverConfig.wake, engine: 'openwakeword' };
  vi.mocked(getVoiceConfig).mockReset().mockImplementation(async () => structuredClone(serverConfig));
  vi.mocked(updateVoiceConfig).mockReset().mockImplementation(async (patch: VoiceConfigPatch) => {
    if (patch.wake) {
      const { words, ...rest } = patch.wake;
      serverConfig.wake = { ...serverConfig.wake, ...rest,
        ...(words ? { words: mergeWakeWords(serverConfig.wake.words, words) } : {}) };
    }
    return structuredClone(serverConfig);
  });
  onAudioData = null;
  audioStartRecording.mockClear();
  __resetVoiceBus();
  wakeFires = false;
  vad.onSpeechEnd = undefined;
  vad.onSpeechStart = undefined;
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
  // Leave the room quiet for the next test: the aggregate subscriber is per hook,
  // but a lingering 'speaking' from this test must not be anyone's first event.
  publishSpeechActivity(CHAT_TTS_SOURCE, false, 'test-cleanup');
  infoSpy.mockRestore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function makeSocket(overrides: Partial<WakeAgentSocket> = {}): { socket: WakeAgentSocket; startStt: ReturnType<typeof vi.fn> } {
  const startStt = vi.fn();
  const socket: WakeAgentSocket = {
    startStt, stopStt: vi.fn(), sendAudioBinary: vi.fn(), sendPrompt: vi.fn(),
    sttPeek: { text: '', turnId: null },
    sttResult: null,
    turnVerdict: null,
    isConnected: true,
    isStreaming: false,
    ...overrides,
  };
  return { socket, startStt };
}

async function settle() {
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

/**
 * Armed, woken, spoken, transcribed -- and `speaking` with isStreaming TRUE, the
 * flag that latches in the measured incident. Returns a rerender helper that
 * keeps the turn's transcript in place so only the named fields change.
 */
async function intoSpeakingWithStreamLatched() {
  const { socket, startStt } = makeSocket();
  const { useWakeAgent } = await import('./useWakeAgent');
  const view = renderHook(
    ({ s }: { s: WakeAgentSocket }) => useWakeAgent(s),
    { initialProps: { s: socket }, wrapper },
  );
  mounted.push(view);
  act(() => { view.result.current.setEnabled(true); });
  await waitFor(() => expect(view.result.current.state).toBe('armed'));
  await waitFor(() => expect(audioStartRecording).toHaveBeenCalled());

  vi.useFakeTimers();
  wakeFires = true;
  await act(async () => { onAudioData?.(new Float32Array(1280), 16000); });
  wakeFires = false;
  await settle();
  expect(view.result.current.state).toBe('capturing');
  await act(async () => { vad.onSpeechStart?.(); });
  await act(async () => { vad.onSpeechEnd?.(); });
  await settle();
  expect(view.result.current.state).toBe('stopping');

  const turnId = startStt.mock.calls[0][0].turnId as number;
  const sttResult = { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId };
  const update = async (patch: Partial<WakeAgentSocket>) => {
    await act(async () => { view.rerender({ s: { ...socket, sttResult, isStreaming: true, ...patch } }); });
  };
  await update({});
  await settle();
  expect(view.result.current.state).toBe('speaking');
  return { view, update };
}

describe('the reply wait extends only on PROGRESS', () => {
  it('(a) a latched isStreaming with no progress re-arms at the FIRST boundary, loudly', async () => {
    const { view } = await intoSpeakingWithStreamLatched();

    // Nothing moves for a whole window: no delta, no edge, no speech.
    await advance(WINDOW_MS + 100);

    expect(countLines('reply wait EXTENDED')).toBe(0);
    expect(countLines('reply STALLED')).toBe(1);
    expect(countLines('reply wait over -- re-arming')).toBe(1);
    expect(view.result.current.state).not.toBe('speaking');
    await advance(1600);
    expect(view.result.current.state).toBe('armed');
  }, 20_000);

  it('(b) a genuinely long reply with deltas every few seconds keeps extending, up to the cap', async () => {
    const { view, update } = await intoSpeakingWithStreamLatched();

    // 4 extensions x 90 s, then the cap: 450 s of a reply that keeps arriving.
    let text = '';
    for (let t = 0; t < 4 * WINDOW_MS + 10_000; t += 10_000) {
      text += 'more words ';
      await update({ currentStreamText: text });
      await advance(10_000);
    }
    expect(countLines('reply wait EXTENDED')).toBe(4);
    expect(countLines('reply STALLED')).toBe(0);
    expect(view.result.current.state).toBe('speaking');

    // The hard cap still holds, however much progress there is.
    for (let t = 0; t < WINDOW_MS; t += 10_000) {
      text += 'more words ';
      await update({ currentStreamText: text });
      await advance(10_000);
    }
    expect(countLines('reply wait over -- re-arming')).toBe(1);
    expect(view.result.current.state).not.toBe('speaking');
  }, 60_000);

  it('(c) a speech-activity event is progress for the isStreaming half -- for one window and no longer', async () => {
    const { view } = await intoSpeakingWithStreamLatched();

    // A short cue plays and ends 80-85 s in, while isStreaming is still latched.
    // Those two events are the only progress; nothing else moves.
    await advance(80_000);
    await act(async () => { publishSpeechActivity(CHAT_TTS_SOURCE, true, 'test'); });
    await advance(5_000);
    await act(async () => { publishSpeechActivity(CHAT_TTS_SOURCE, false, 'test'); });
    await advance(10_000);
    expect(countLines('reply wait EXTENDED')).toBe(1);
    expect(view.result.current.state).toBe('speaking');

    // Nothing for the rest of the second window: the latched flag does NOT
    // extend the second boundary.
    await advance(WINDOW_MS);
    expect(countLines('reply wait EXTENDED')).toBe(1);
    expect(countLines('reply STALLED')).toBe(1);
    expect(view.result.current.state).not.toBe('speaking');
  }, 20_000);

  it('(d) an answer still PLAYING keeps the wait extended long after its text stopped streaming', async () => {
    // Text streams for 20 s and finishes; the read-aloud plays past 180 s. The
    // playback emits one event at its start and none while it plays -- so a
    // recency check on appTalking would re-arm mid-answer into the app's own
    // voice. appTalking is bounded by useSpeechOutput's own watchdog instead.
    const { view, update } = await intoSpeakingWithStreamLatched();
    let text = '';
    for (let t = 0; t < 20_000; t += 5_000) {
      text += 'more words ';
      await update({ currentStreamText: text });
      await advance(5_000);
    }
    // Playback starts BEFORE the stream ends, as it does on the kokoro path, so
    // the quiet timer never sees both halves false.
    await act(async () => { publishSpeechActivity(CHAT_TTS_SOURCE, true, 'test'); });
    await update({ currentStreamText: text, isStreaming: false });

    await advance(161_000);   // t = 181 s: past the 90 s and 180 s boundaries
    expect(countLines('reply wait EXTENDED')).toBe(2);
    expect(countLines('reply STALLED')).toBe(0);
    expect(countLines('reply wait over -- re-arming')).toBe(0);
    expect(view.result.current.state).toBe('speaking');

    // Playback ends: the ordinary quiet window releases it.
    await act(async () => { publishSpeechActivity(CHAT_TTS_SOURCE, false, 'test'); });
    await advance(1600);
    expect(view.result.current.state).toBe('cooldown');
  }, 20_000);
});
