// @vitest-environment jsdom
/**
 * The hands-free agent ON THE VISIBLE CHAT SOCKET (Phase 4d).
 *
 * Two things here are not cosmetic:
 *
 *  - THE PER-TURN `{ phoenix: true }` FLAG. It is what makes the server inject
 *    the spoken write-confirmation contract, so the agent asks before it changes
 *    anything. Losing it is silent: the agent just starts doing things.
 *  - THE REPLY GATE. Wake mode keeps the microphone open, so if the detector
 *    re-arms while the answer is being read aloud, the app wakes on its own voice
 *    and the woken turn captures the reply.
 *
 * Everything below the hook is REAL: the real useVoiceSession, the real reducer,
 * the real settings path through react-query. Only the browser leaves are doubled
 * (microphone, VAD, the ONNX wake detector, the cue beeps) and the socket, which
 * is the thing under test's collaborator.
 */
import { mergeWakeWords } from '../lib/voiceWakeSet';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { publishCaptureDeviceId } from '../lib/captureDeviceId';
import type { CaptureDevice } from '../lib/types/capture';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { getVoiceConfig, updateVoiceConfig } from '../lib/api/voice';
import type { VoiceConfig, VoiceConfigPatch } from '../lib/api/voice';
import { MIGRATION_MARKER } from '../lib/voiceSettingsMigration';
import { createGate, defaultVoiceConfig, type TestGate } from '../lib/voiceTestKit';
import { PHOENIX_WAKE_TELEMETRY_EVENT, type WakeTelemetry } from '../lib/phoenixWakeTelemetry';
import { PHOENIX_DIAGNOSTICS_EVENT, type PhoenixDiagnostics } from '../lib/phoenixDiagnostics';
import {
  CHAT_TTS_SOURCE, WORKSPACE_AGENT_TTS_SOURCE, VOICE_CUE_TTS_SOURCE, ALL_TTS_SOURCES,
  CUE_ACTIVITY_START_REASON, CUE_ACTIVITY_END_REASON,
  publishSpeechActivity, subscribeSpeechStop, type TtsEventSource,
} from '../lib/tts-event-source';
import { useSpeechOutput } from './useSpeechOutput';
import { useVoiceConfig } from './useVoiceConfig';
// The speechSynthesis double, shared with browserSpeech.test.ts and
// useSpeechOutput.test.ts: speak() is async and cancel() fires nothing, so the
// end-to-end gate test below runs against the same contract they do.
import { installFakeSpeech } from '../lib/speechTestKit';
import type { WakeAgentSocket, WakeAgentRoutingHost } from './useWakeAgent';
import {
  __resetVoiceBus, getVoiceSnapshot, isAnyMicStalled, readWaveform, requestWaveform,
} from '../lib/ambient/voice-bus';

vi.mock('../lib/api/voice', () => ({
  getVoiceConfig: vi.fn(),
  updateVoiceConfig: vi.fn(),
  // The installed head catalog: the built-in jarvis head only, as shipped.
  fetchWakeHeads: vi.fn(async () => [
    { id: 'hey_jarvis', phrase: 'hey jarvis', names: ['jarvis'], url: '/models/hey_jarvis_v0.1.onnx', builtIn: true },
  ]),
}));

/**
 * The capture-device registry, which since 2026-08-20 carries this device's
 * BARGE-IN and QUICK RE-ARM overrides -- they were in localStorage, which is per
 * ORIGIN, so one machine on four addresses held four copies of one setting.
 * `setDeviceWake` below is how a test asks for a value other than the shared
 * default.
 */
let deviceRegistry: CaptureDevice[] = [];
vi.mock('../lib/api/captures', () => ({
  listCaptureDevices: vi.fn(async () => deviceRegistry),
  updateCaptureDeviceSettings: vi.fn(async () => deviceRegistry[0]),
}));
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

// --- microphone double: hands the audio callback to the test -----------------
let onAudioData: ((data: Float32Array, rate?: number) => void) | null = null;
/** The mic's failure channel. The REAL useAudioSession catches its own errors and
 *  reports them here (initSession resolves either way), so this -- not a rejected
 *  promise -- is how a denied microphone actually arrives. */
let onAudioError: ((err: Error) => void) | null = null;
/** The re-acquire seams: a track ENDED and is being re-opened, and it came back. */
let onMicDropped: (() => void) | null = null;
let onMicReconnected: ((detail: { attempt: number }) => void) | null = null;
/** The rolling stall guard: frames stopped while the track stayed alive. */
let onAudioStall: ((detail: { sinceMs: number; audioContextState: string }) => void) | null = null;
const audioStartRecording = vi.fn();
/** Releasing the DEVICE, as opposed to merely stopping the forwarding of frames.
 *  See "switching the agent off" below. */
const audioDestroySession = vi.fn();
/** The waveform half of the audio session -- the SHAPE of the room, which the
 *  scalar level cannot carry. `setWaveCapture` is the worklet switch, off by
 *  default, and the ambient surface is what turns it on. */
const audioSetWaveCapture = vi.fn();
const WAKE_WAVE_SEQ = 41;
vi.mock('./useAudioSession', () => ({
  useAudioSession: (opts: {
    onAudioData: (d: Float32Array, r?: number) => void;
    onError: (err: Error) => void;
    onMicDropped?: () => void;
    onMicReconnected?: (detail: { attempt: number }) => void;
    onAudioStall?: (detail: { sinceMs: number; audioContextState: string }) => void;
  }) => {
    onAudioData = opts.onAudioData;
    onAudioError = opts.onError;
    onMicDropped = opts.onMicDropped ?? null;
    onMicReconnected = opts.onMicReconnected ?? null;
    onAudioStall = opts.onAudioStall ?? null;
    return {
      initSession: vi.fn(async () => {}),
      startRecording: audioStartRecording,
      stopRecording: vi.fn(),
      isRecording: false,
      isSessionActive: true,
      getAudioLevel: () => 0,
      getWaveform: () => ({ data: new Float32Array([0.3, -0.3]), seq: WAKE_WAVE_SEQ }),
      setWaveCapture: audioSetWaveCapture,
      destroySession: audioDestroySession,
      getSampleRate: () => 48000,
      getState: () => 'running' as AudioContextState,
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

// --- wake detector double: controllable, and counts what it was fed ----------
let wakeFires = false;
let wakeScore = 0.1;
let wakeFedFrames = 0;
vi.mock('../lib/wakeWord', () => ({
  loadWakeWordDetector: vi.fn(async () => ({
    feed: async () => {
      wakeFedFrames++;
      return { score: wakeFires ? 0.93 : wakeScore, fired: wakeFires };
    },
    reset: vi.fn(),
  })),
  WAKE_WORD_MODEL_URLS: { mel: 'm', embedding: 'e', wake: 'w' },
}));

vi.mock('../lib/sherpaWake', () => ({
  loadSherpaWakeDetector: vi.fn(async () => ({
    kind: 'hit' as const,
    feed: async () => ({ score: wakeFires ? 1 : 0, fired: wakeFires, phrase: wakeFires ? 'hey jarvis' : undefined }),
    reset: vi.fn(),
  })),
}));

vi.mock('../lib/chime', () => ({ beep: vi.fn(), playChime: vi.fn(), getBeepCtx: () => null }));

let serverConfig: VoiceConfig;
/**
 * Set to hold the /api/voice GET open, so a test can observe the window in which
 * the hook still sees OPTIMISTIC DEFAULTS. Without it the query resolves before
 * anything arms and the default-to-stored transition never happens -- which made
 * the first version of the page-load test below pass against broken code.
 */
let configGate: TestGate | null = null;

function holdConfig() {
  configGate = createGate();
  return configGate;
}
let fetchSpy: ReturnType<typeof vi.fn>;

/** This browser's DECLARED capture device -- the identity the wake lease names.
 *  A browser that never declared one cannot hold the lease at all, which has its
 *  own test below. */
const THIS_DEVICE = 'dev-desktop';
const OTHER_DEVICE = 'dev-phone';

/**
 * ONE QueryClient per test rather than per render, so a test can push a snapshot
 * into the ['voice'] cache the way the multiplexed SSE stream does when ANOTHER
 * device claims the lease. That arrival is the whole propagation path, and there
 * is no way to drive it through this hook's own API -- by definition the change
 * did not come from here.
 */
let qc: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

/** A voice config as the server would return it, with the lease where asked. */
function configWithListener(listener: string | null): VoiceConfig {
  return { ...structuredClone(serverConfig), wake: { ...serverConfig.wake, listener } };
}

/**
 * What THIS device overrides, set before the hook renders.
 *
 * Both the registry variable and the cache are written: the cache so the value
 * is in force on the very first render (an override that only arrived a tick
 * later would let the wrong gate run first), and the variable so the query's own
 * fetch agrees with it rather than overwriting it.
 */
function setDeviceWake(wake: Record<string, boolean>) {
  deviceRegistry = [{
    deviceId: THIS_DEVICE, name: 'Desk PC', createdAt: '', lastSeenAt: '', wake,
  }];
  qc.setQueryData(['capture-devices'], deviceRegistry);
}

/** What the `voice` stream topic delivers when another device claims the lease. */
function remoteLeaseChange(listener: string | null) {
  serverConfig = configWithListener(listener);
  qc.setQueryData(['voice'], structuredClone(serverConfig));
}

/** The chat socket, doubled: real spies for the voice transport and the prompt. */
function makeChatSocket(overrides: Partial<WakeAgentSocket> = {}) {
  const startStt = vi.fn();
  const stopStt = vi.fn();
  const sendAudioBinary = vi.fn();
  // True = taken, as the real socket answers when a chat is on screen and it is open.
  const sendPrompt = vi.fn(() => true);
  const socket: WakeAgentSocket = {
    startStt, stopStt, sendAudioBinary, sendPrompt,
    sttPeek: { text: '', turnId: null },
    sttResult: null,
    turnVerdict: null,
    isConnected: true,
    isStreaming: false,
    ...overrides,
  };
  return { socket, startStt, stopStt, sendAudioBinary, sendPrompt };
}

const frame = () => new Float32Array(1280);

/**
 * "The app is / is not talking", published through the REAL contract function the
 * only publisher uses (`useSpeechOutput`). Deliberately not a hand-built window
 * event: the gate used to key off `tts_done`, which on the kokoro path means the
 * SERVER stopped SENDING -- a 30 s cached answer arrives in a second, so the
 * detector re-armed with most of the answer still queued in the playback worklet.
 * What the publisher puts on this signal (an open session OR audio still draining)
 * is pinned in useSpeechOutput.test.ts, against the real worklet drain message.
 */
function appTalking(speaking: boolean, source = CHAT_TTS_SOURCE) {
  publishSpeechActivity(source, speaking, 'test');
}

beforeEach(() => {
  localStorage.clear();
  deviceRegistry = [];
  localStorage.setItem(MIGRATION_MARKER, '1');   // keep the one-time migration out of it
  // This origin has been named. Without it nothing here can hold the lease --
  // deliberately, and pinned by its own test below.
  publishCaptureDeviceId(THIS_DEVICE);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  serverConfig = defaultVoiceConfig();
  // The suite drives the openWakeWord double above (score-based barge-in
  // included); sherpa is the shipped default and has its own tests below.
  serverConfig.wake = { ...serverConfig.wake, engine: 'openwakeword' };
  configGate = null;
  vi.mocked(getVoiceConfig).mockReset().mockImplementation(async () => {
    if (configGate) await configGate.promise;
    return structuredClone(serverConfig);
  });
  vi.mocked(updateVoiceConfig).mockReset().mockImplementation(async (patch: VoiceConfigPatch) => {
    if (patch.wake) {
      const { words, ...rest } = patch.wake;
      serverConfig.wake = { ...serverConfig.wake, ...rest,
        ...(words ? { words: mergeWakeWords(serverConfig.wake.words, words) } : {}) };
    }
    return structuredClone(serverConfig);
  });
  onAudioData = null;
  onAudioError = null;
  onMicDropped = null;
  onMicReconnected = null;
  onAudioStall = null;
  audioStartRecording.mockClear();
  audioDestroySession.mockClear();
  audioSetWaveCapture.mockClear();
  __resetVoiceBus();
  wakeFires = false;
  wakeScore = 0.1;
  wakeFedFrames = 0;
  vadCallbacks.onSpeechEnd = undefined;
  vadCallbacks.onSpeechStart = undefined;
  fetchSpy = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('fetch', fetchSpy);
});

/**
 * Every mounted hook, unmounted after each test. Not optional hygiene: this hook
 * runs two intervals (the telemetry publisher and the diag beacon), and there is
 * no global auto-cleanup configured, so a hook left mounted goes on publishing
 * into the NEXT test's listeners -- which is exactly how the first draft of the
 * telemetry test read a score from the test before it.
 */
const mounted: Array<{ unmount: () => void }> = [];

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Enabled and armed: the microphone is open, nothing is streamed. */
async function renderArmed(socket: WakeAgentSocket, routingHost?: WakeAgentRoutingHost) {
  const { useWakeAgent } = await import('./useWakeAgent');
  const view = renderHook(
    ({ s }: { s: WakeAgentSocket }) => useWakeAgent(s, routingHost),
    { initialProps: { s: socket }, wrapper },
  );
  mounted.push(view);
  act(() => { view.result.current.setEnabled(true); });
  await waitFor(() => expect(view.result.current.state).toBe('armed'));
  await waitFor(() => expect(audioStartRecording).toHaveBeenCalled());
  return view;
}

/** Let promise callbacks (the detector feed, a settled query) run. Used instead
 *  of waitFor once fake timers are installed, since waitFor polls a real clock. */
async function settle() {
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
}

/** Wake, speak, pause: the state just before the transcript lands. */
async function speakInto(view: Awaited<ReturnType<typeof renderArmed>>) {
  wakeFires = true;
  await act(async () => { onAudioData?.(frame(), 16000); });
  wakeFires = false;
  await settle();
  expect(view.result.current.state).toBe('capturing');
  await act(async () => { vadCallbacks.onSpeechStart?.(); });
  await act(async () => { vadCallbacks.onSpeechEnd?.(); });
  await settle();
  expect(view.result.current.state).toBe('stopping');
}

describe('settings arriving from the server', () => {
  it('does NOT rebuild the detector just because the stored threshold loaded', async () => {
    // Ported from the deleted usePhoenix suite, where it caught a real defect.
    // Wake settings come from the server now, so the first render sees the
    // optimistic default and the resolved value looks like a user edit: the
    // microphone was released and reacquired and three ONNX models refetched a
    // few hundred ms after every page load, losing any wake word spoken then.
    serverConfig.wake = { ...serverConfig.wake, listener: THIS_DEVICE, threshold: 0.8 };
    const { loadWakeWordDetector } = await import('../lib/wakeWord');
    const loads = vi.mocked(loadWakeWordDetector);
    const { useWakeAgent } = await import('./useWakeAgent');
    const { socket } = makeChatSocket();

    // Render while the config is STILL LOADING, so the hook genuinely starts from
    // the optimistic default threshold of 0.5.
    const gate = holdConfig();
    const view = renderHook(({ s }: { s: WakeAgentSocket }) => useWakeAgent(s),
      { initialProps: { s: socket }, wrapper });
    mounted.push(view);
    await settle();

    // Now the stored 0.8 lands. That is NOT a user edit.
    await act(async () => { gate.release(); });
    await waitFor(() => expect(view.result.current.state).toBe('armed'));
    const loadsAfterArming = loads.mock.calls.length;

    await act(async () => { await new Promise((r) => setTimeout(r, 700)); });
    expect(loads.mock.calls.length).toBe(loadsAfterArming);
  });
});

describe('the wake engine and phrases reach the live detector', () => {
  // A change only reaches the detector when it is rebuilt, which happens on an
  // arm -- and an agent that is merely armed may not arm again for hours. So the
  // same debounced re-arm the threshold slider uses must fire for these too.
  async function editWake(patch: Partial<VoiceConfig['wake']>) {
    serverConfig = { ...structuredClone(serverConfig), wake: { ...serverConfig.wake, ...patch } };
    await act(async () => { qc.setQueryData(['voice'], structuredClone(serverConfig)); });
  }

  it('switching to sherpa while armed loads the sherpa detector, with no reload', async () => {
    const { loadSherpaWakeDetector } = await import('../lib/sherpaWake');
    const sherpaLoads = vi.mocked(loadSherpaWakeDetector);
    sherpaLoads.mockClear();
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);
    expect(sherpaLoads).not.toHaveBeenCalled();

    await editWake({ engine: 'sherpa' });

    await waitFor(() => expect(sherpaLoads).toHaveBeenCalledWith({ phrases: ['hey jarvis'] }));
    await waitFor(() => expect(view.result.current.state).toBe('armed'));
  });

  it('editing the sherpa phrases while armed rebuilds on the new phrases', async () => {
    serverConfig.wake = { ...serverConfig.wake, engine: 'sherpa' };
    const { loadSherpaWakeDetector } = await import('../lib/sherpaWake');
    const sherpaLoads = vi.mocked(loadSherpaWakeDetector);
    sherpaLoads.mockClear();
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);
    expect(sherpaLoads).toHaveBeenCalledTimes(1);

    await editWake({ phrases: ['hey jarvis', 'computer'] });

    await waitFor(() => expect(sherpaLoads).toHaveBeenLastCalledWith({ phrases: ['hey jarvis', 'computer'] }));
    await waitFor(() => expect(view.result.current.state).toBe('armed'));
  });

  it('moving the threshold under sherpa does NOT tear the session down', async () => {
    // The threshold is openWakeWord's alone; a re-arm for it would drop the
    // microphone's context for nothing.
    serverConfig.wake = { ...serverConfig.wake, engine: 'sherpa' };
    const { socket } = makeChatSocket();
    await renderArmed(socket);
    const { voiceLogDump } = await import('../lib/voiceLog');
    const rearms = () => voiceLogDump().split('\n').filter((l) => l.includes('wake re-arm')).length;
    const before = rearms();

    await editWake({ threshold: 0.8 });
    await act(async () => { await new Promise((r) => setTimeout(r, 700)); });

    expect(rearms()).toBe(before);
  });
});

describe('switching the agent off', () => {
  it('gives the microphone back instead of holding it for the life of the page', async () => {
    // The header pill said OFF while Chrome went on showing the tab as recording,
    // because pause() only stopped FORWARDING frames. Nothing left the machine --
    // the wake gate is off and the session is idle -- but an indicator that
    // contradicts our own switch is not something to explain away in a tooltip.
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);
    expect(audioDestroySession).not.toHaveBeenCalled();

    act(() => { view.result.current.setEnabled(false); });

    await waitFor(() => expect(view.result.current.state).toBe('idle'));
    expect(audioDestroySession).toHaveBeenCalledTimes(1);
  });

  it('opens it again when the agent is switched back on', async () => {
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);
    audioStartRecording.mockClear();

    act(() => { view.result.current.setEnabled(false); });
    await waitFor(() => expect(view.result.current.state).toBe('idle'));
    act(() => { view.result.current.setEnabled(true); });

    await waitFor(() => expect(view.result.current.state).toBe('armed'));
    expect(audioStartRecording).toHaveBeenCalledTimes(1);
  });
});

describe('the spoken turn reaches the visible chat', () => {
  it('sends it as a prompt carrying the per-turn { phoenix: true } flag', async () => {
    // SAFETY. The server reads this flag and injects the write-confirmation
    // contract; without it the agent stops asking before it changes state.
    const { socket, startStt, sendPrompt } = makeChatSocket();
    const view = await renderArmed(socket);
    // Nothing is streamed before the wake word.
    expect(startStt).not.toHaveBeenCalled();

    await speakInto(view);
    const turnId = startStt.mock.calls[0][0].turnId as number;

    await act(async () => {
      view.rerender({ s: { ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId } } });
    });

    expect(sendPrompt).toHaveBeenCalledTimes(1);
    expect(sendPrompt).toHaveBeenCalledWith('what time is it', undefined, { phoenix: true, messageId: expect.stringMatching(/^msg-/) });
  });

  it('never claims a transcript belonging to another microphone on the same socket', async () => {
    const { socket, sendPrompt } = makeChatSocket();
    const view = await renderArmed(socket);
    await speakInto(view);

    await act(async () => {
      view.rerender({ s: { ...socket, sttResult: { text: 'dictated note', chunkId: 'c9', timestamp: 't', turnId: 987654 } } });
    });

    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('shows the live interim text of the utterance it is capturing', async () => {
    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await waitFor(() => expect(view.result.current.state).toBe('capturing'));
    const turnId = startStt.mock.calls[0][0].turnId as number;

    await act(async () => {
      view.rerender({ s: { ...socket, sttPeek: { text: 'what time', turnId } } });
    });
    expect(view.result.current.interim).toBe('what time');
  });
});

/**
 * THE WAKE AGENT OWNS ITS END-OF-TURN POLICY (2026-08-28).
 *
 * `endpoint.mode` was ONE global read by every surface, and under 'endword'
 * nothing closes a turn but a phrase the user has to remember to say. That is
 * fine at a keyboard and unrecoverable hands-free: `WAKE_FIRED` disarms the
 * detector for the whole open turn, so the one control the room has -- saying
 * "hey Phoenix" again -- does nothing until the turn ends, and the ceiling close
 * that ends it is a watchdog close, which delivers nothing.
 *
 * Measured on the owner's voice trace (D:\ExSecAI-Data\CONFIG\voice-trace.log,
 * 381 wake turns): 20 ran the full 300 s ceiling and were discarded, and the line
 * after the last of them is a fresh page load -- the reload the owner reported.
 *
 * `wake.endpoint` is its own field with its own default, and ABSENCE means 'vad'
 * rather than "inherit", because the stored files that have no such key are
 * precisely the ones with the bug.
 */
describe('the spoken cue names the CONFIGURED row', () => {
  // Cues are rendered and keyed per configured row phrase
  // (voice-cue-render.js), so a turn addressed by an ALIAS or a derived
  // "switch to" phrase must ask for its source row's phrase -- the raw spoken
  // phrase has no cue file and falls back to the beep after a failed POST.
  async function addressed(spoken: string, deliverToAgent: () => Promise<boolean>) {
    serverConfig.routing = {
      ...serverConfig.routing,
      mode: 'multi',
      unaddressed: 'cancel',
      agents: [{ phrase: 'agent wilma', aliases: ['agent vilma'], workspaceId: 'fw-w' }],
    };
    const playCue = vi.fn();
    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket, {
      deliverToAgent: vi.fn(deliverToAgent),
      getFallbackTarget: () => null,
      switchView: vi.fn(),
      insertAtComposer: vi.fn(() => true),
      writeClipboard: vi.fn(async () => 'ok' as const),
      onClipboard: vi.fn(),
      playCue,
    } as unknown as WakeAgentRoutingHost);
    await speakInto(view);
    const turnId = startStt.mock.calls[0][0].turnId as number;
    await act(async () => {
      view.rerender({ s: { ...socket, sttResult: { text: spoken, chunkId: 'c1', timestamp: 't', turnId } } });
    });
    await settle();
    return playCue;
  }

  it('an alias-addressed delivery plays the row phrase, not the alias', async () => {
    const playCue = await addressed('agent vilma find jobs', async () => true);
    expect(playCue).toHaveBeenCalledWith('sent', 'agent wilma');
  });

  it('an alias-addressed turn that cannot be delivered cancels with the row phrase', async () => {
    const playCue = await addressed('agent vilma find jobs', async () => false);
    expect(playCue).toHaveBeenCalledWith('cancelled', 'agent wilma');
  });
});

describe('the wake agent runs its own endpoint mode', () => {
  it('ends a woken turn on a pause even when the composer is set to End phrase', async () => {
    serverConfig.endpoint = { ...serverConfig.endpoint, mode: 'endword' };
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);

    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await settle();
    expect(view.result.current.state).toBe('capturing');

    await act(async () => { vadCallbacks.onSpeechStart?.(); });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await settle();

    // Under the shared 'endword' this stayed 'capturing' until the ceiling.
    expect(view.result.current.state).toBe('stopping');
  });

  it('honours End phrase for the wake agent when THAT is what was chosen', async () => {
    // The control is real in both directions: choosing it here is a decision the
    // owner may make, and it must still work.
    serverConfig.endpoint = { ...serverConfig.endpoint, mode: 'vad' };
    serverConfig.wake = { ...serverConfig.wake, endpoint: 'endword' };
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);

    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await settle();

    await act(async () => { vadCallbacks.onSpeechStart?.(); });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await settle();

    // endword ignores silence: a pause alone must not close the turn.
    expect(view.result.current.state).toBe('capturing');
  });
});

describe('the reply gate', () => {
  // These tests are about the DEAF gate: nothing listening for the length of the
  // answer. That was the default until 2026-07-26 and is now the opt-out, so
  // they have to ask for it rather than inherit it. The barge-in path has its
  // own describe below.
  beforeEach(() => setDeviceWake({ bargeIn: false }));

  /**
   * Wake, speak, and let the transcript land: the agent is now answering.
   *
   * Deliberately free of `waitFor`, which polls the REAL clock: the reply-wait
   * backstop is armed exactly here, so a test about it must install fake timers
   * BEFORE this runs -- otherwise the 90 s timer sits on the real clock, no amount
   * of fake time reaches it, and the test proves nothing (the first version of the
   * backstop test below passed against a backstop that never re-checked anything).
   */
  async function intoSpeaking(view: Awaited<ReturnType<typeof renderArmed>>, socket: WakeAgentSocket, startStt: ReturnType<typeof vi.fn>) {
    await speakInto(view);
    const turnId = startStt.mock.calls[0][0].turnId as number;
    await act(async () => {
      view.rerender({ s: {
        ...socket, isStreaming: true,
        sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId },
      } });
    });
    await settle();
    expect(view.result.current.state).toBe('speaking');
    return turnId;
  }

  it('keeps the detector off while the agent answers, and re-arms once it is quiet', async () => {
    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    // Fake time from here, and BEFORE the turn: every timer that matters (the
    // deferred final, the reply wait, the quiet window, the cooldown) is armed
    // during it.
    vi.useFakeTimers();
    const turnId = await intoSpeaking(view, socket, startStt);

    // Generating, then reading the answer aloud. Well past the quiet window and
    // the cooldown combined -- and the detector must still be off, because the
    // loudest thing in the room is the app.
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    await act(async () => { appTalking(true); });
    await act(async () => {
      view.rerender({ s: {
        ...socket, isStreaming: false,
        sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId },
      } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });

    const fedWhileAnswering = wakeFedFrames;
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames, 'the detector must be deaf while the app talks').toBe(fedWhileAnswering);
    expect(view.result.current.state).toBe('speaking');

    // The answer finishes: quiet window, then the cooldown, then listening again.
    await act(async () => { appTalking(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.state).toBe('cooldown');

    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.state).toBe('armed');
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames).toBeGreaterThan(fedWhileAnswering);
  });

  it('stays deaf PAST the 90 s backstop while the answer is still being spoken', async () => {
    // The backstop exists for an answer nobody reports finishing -- but it used to
    // fire REPLY_FINISHED unconditionally, so a long answer (a minute of
    // generating, then a minute of it read aloud) re-armed the detector INTO the
    // app's own voice: exactly what the gate is for.
    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    vi.useFakeTimers();
    const turnId = await intoSpeaking(view, socket, startStt);
    await act(async () => { appTalking(true); });
    await act(async () => {
      view.rerender({ s: {
        ...socket, isStreaming: false,
        sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId },
      } });
    });

    // Past the 90 s reply-wait, still speaking.
    await act(async () => { await vi.advanceTimersByTimeAsync(95_000); });
    const fedWhileAnswering = wakeFedFrames;
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames, 'the detector must still be deaf').toBe(fedWhileAnswering);
    expect(view.result.current.state).toBe('speaking');

    // And it releases normally when the answer really ends.
    await act(async () => { appTalking(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.state).toBe('cooldown');
  });

  // The other failure mode -- a latched "still speaking" must not mean deaf
  // forever -- is bounded inside the capture hook, and is tested there against a
  // short reply window (see useVoiceSession.wake.test.ts). Since 2026-10-08 the
  // hook's own half -- a flag with no PROGRESS behind it stops extending at the
  // first boundary -- is pinned in useWakeAgent.replyProgress.test.tsx.

  it('ignores speech from the OTHER surface (the workspace agent lane)', async () => {
    // Both surfaces publish onto window. A workspace answer being read aloud must
    // not release the chat wake gate early.
    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    vi.useFakeTimers();
    const turnId = await intoSpeaking(view, socket, startStt);
    await act(async () => { appTalking(true); });
    await act(async () => {
      view.rerender({ s: {
        ...socket, isStreaming: false,
        sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId },
      } });
    });
    // The workspace lane finishes ITS answer. Not ours.
    await act(async () => { appTalking(false, WORKSPACE_AGENT_TTS_SOURCE); });
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(view.result.current.state).toBe('speaking');
  });

  it('is driven by the REAL speech hook, end to end', async () => {
    // The gate and the publisher are wired through ONE exported contract
    // (publishSpeechActivity / subscribeSpeechActivity). This mounts the actual
    // publisher -- useSpeechOutput on the browser backend, over a speechSynthesis
    // double that behaves like the real one (speak is async, cancel fires nothing)
    // -- so a publisher that stopped publishing could not stay green here.
    const synth = installFakeSpeech();

    const { useWakeAgent } = await import('./useWakeAgent');
    const { socket, startStt } = makeChatSocket();
    const view = renderHook(
      ({ s }: { s: WakeAgentSocket }) => ({
        wake: useWakeAgent(s),
        speech: useSpeechOutput({
          backend: 'browser', source: CHAT_TTS_SOURCE, volume: 80, speed: 1,
          language: 'en-US', speakMessage: vi.fn(),
        }),
      }),
      { initialProps: { s: socket }, wrapper },
    );
    mounted.push(view);
    act(() => { view.result.current.wake.setEnabled(true); });
    await waitFor(() => expect(view.result.current.wake.state).toBe('armed'));
    await waitFor(() => expect(audioStartRecording).toHaveBeenCalled());

    // Wake, speak, pause, transcript lands.
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await settle();
    await act(async () => { vadCallbacks.onSpeechStart?.(); });
    await act(async () => { vadCallbacks.onSpeechEnd?.(); });
    await settle();
    const turnId = startStt.mock.calls[0][0].turnId as number;
    await act(async () => {
      view.rerender({ s: {
        ...socket,
        sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId },
      } });
    });
    await waitFor(() => expect(view.result.current.wake.state).toBe('speaking'));

    // The answer is read aloud by the device.
    act(() => { view.result.current.speech.speak('it is half past four', 'msg-1'); });
    act(() => { synth.begin(); });

    vi.useFakeTimers();
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    const fedWhileSpeaking = wakeFedFrames;
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames, 'deaf while the device speaks').toBe(fedWhileSpeaking);
    expect(view.result.current.wake.state).toBe('speaking');

    // The utterance ends: the publisher says so, and the gate releases.
    await act(async () => { synth.finish(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.wake.state).toBe('cooldown');
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.wake.state).toBe('armed');
  });

  it('re-arms after a turn whose transcript never arrives', async () => {
    // An EMPTY turn produces no transcript at all (the server only emits one when
    // there is text), so the deferred-final timeout is the only thing that fires.
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);
    // Fake timers BEFORE the turn: the deferred-final timeout is armed when the
    // turn closes, and a timer armed on the real clock is not advanced by the
    // fake one (the first draft of this test waited 5 s of fake time for a real
    // 5 s timer, and read 'stopping' forever).
    vi.useFakeTimers();
    await speakInto(view);

    // No prompt was sent, so nothing is streaming and nothing is spoken. The
    // final wait is FINAL_MAX_WAIT_MS (45 s, above the server's own 30 s
    // finalize watchdog) since 2026-10-08, and a turn that delivered nothing
    // goes straight to the cooldown -- never 'speaking', there is no reply.
    await act(async () => { await vi.advanceTimersByTimeAsync(44000); });
    expect(view.result.current.state).toBe('stopping');
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(view.result.current.state).toBe('cooldown');
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.state).toBe('armed');
  });
});

describe('the gate before the answer starts (a cue is not the reply)', () => {
  /**
   * Measured on the owner's machine 2026-08-27 (CONFIG/voice-trace.log): the
   * delivery cue ended at 23:21:33.137 and REPLY_FINISHED was reported the same
   * moment -- but the ANSWER (a workspace agent's kokoro audio, invisible to the
   * chat socket's isStreaming) only started at 23:21:39.138, ~10.5 s after
   * delivery. The gate accepted the post-cue quiet as the reply ending, so the
   * app spoke its answer into an ARMED microphone, and the wake word during the
   * answer fired from `armed` -- with no stop-speech, because until 2026-10-18
   * barge-in only existed in the `speaking` state (every wake fire stops the
   * room now; this gate still decides when the detector may listen at all).
   *
   * The rule under test: quiet BEFORE the answer has begun is not the answer
   * ending. A turn that SENT something waits a bounded grace for a NON-CUE
   * speech source (or isStreaming); a turn that sent nothing, and a turn whose
   * answer has been heard, keep today's short quiet window.
   */
  beforeEach(() => setDeviceWake({ bargeIn: false }));

  /** Speak a turn and let its transcript land WITHOUT the chat socket ever
   *  streaming -- the shape of a fallback/routed turn answered by a workspace
   *  agent, whose generation the chat socket cannot see. */
  async function intoSpeakingUnanswered(
    view: Awaited<ReturnType<typeof renderArmed>>,
    socket: WakeAgentSocket,
    startStt: ReturnType<typeof vi.fn>,
    turnIndex = 0,
  ) {
    await speakInto(view);
    const turnId = startStt.mock.calls[turnIndex][0].turnId as number;
    await act(async () => {
      view.rerender({ s: {
        ...socket,
        sttResult: { text: 'check the deploy', chunkId: `c${turnIndex}`, timestamp: 't', turnId },
      } });
    });
    await settle();
    expect(view.result.current.state).toBe('speaking');
  }

  /** The delivery cue: the app's own confirmation, played and finished. */
  async function cuePlays() {
    await act(async () => {
      publishSpeechActivity(VOICE_CUE_TTS_SOURCE, true, CUE_ACTIVITY_START_REASON);
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => {
      publishSpeechActivity(VOICE_CUE_TTS_SOURCE, false, CUE_ACTIVITY_END_REASON);
    });
  }

  it('does NOT re-arm in the quiet between the delivery cue and the answer', async () => {
    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    vi.useFakeTimers();
    await intoSpeakingUnanswered(view, socket, startStt);
    await cuePlays();

    // Well past every quiet window and cooldown combined. The answer has not
    // started, so the gate must still hold and the detector must stay deaf.
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(view.result.current.state, 'quiet before the answer is not the answer ending')
      .toBe('speaking');
    const fedInGap = wakeFedFrames;
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames, 'the detector must stay deaf in the gap').toBe(fedInGap);

    // The answer arrives at last (a workspace agent's tts source), plays, and
    // ends -- from here the gate behaves exactly as it always has.
    await act(async () => { appTalking(true, WORKSPACE_AGENT_TTS_SOURCE); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    await act(async () => { appTalking(false, WORKSPACE_AGENT_TTS_SOURCE); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.state).toBe('cooldown');
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.state).toBe('armed');
  });

  it('the wait for an answer is BOUNDED -- a reply that never comes releases the mic', async () => {
    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    vi.useFakeTimers();
    await intoSpeakingUnanswered(view, socket, startStt);
    await cuePlays();

    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(view.result.current.state).toBe('speaking');
    // The grace (15 s from quiet) expires: TTS may be off, or the agent
    // answered with nothing audible. The microphone must come back.
    await act(async () => { await vi.advanceTimersByTimeAsync(9100); });
    expect(view.result.current.state).toBe('cooldown');
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.state).toBe('armed');
  });

  it('the answer-heard latch is PER TURN -- turn 2 does not inherit turn 1\'s answer', async () => {
    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    vi.useFakeTimers();

    // Turn 1 runs to completion WITH an audible answer.
    await intoSpeakingUnanswered(view, socket, startStt, 0);
    await act(async () => { appTalking(true, WORKSPACE_AGENT_TTS_SOURCE); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await act(async () => { appTalking(false, WORKSPACE_AGENT_TTS_SOURCE); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.state).toBe('armed');

    // Turn 2: cue, then quiet. Without the per-turn reset, turn 1's answer
    // would satisfy the latch and the gate would release into the gap again.
    await intoSpeakingUnanswered(view, socket, startStt, 1);
    await cuePlays();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(view.result.current.state, 'turn 2 must wait for ITS OWN answer').toBe('speaking');
  });

  it('an answer that was GENERATED but never spoken still releases on the short quiet', async () => {
    // isStreaming went true, so the answer STARTED -- a chat answer with TTS
    // off must not sit out the grace. This is the "behave exactly as today once
    // an answer has been heard" half, with isStreaming as the evidence -- and
    // the streaming begins AFTER the machine entered `speaking`, which is the
    // real order (the prompt is sent as the turn settles; generation follows),
    // so the LATCH is what this pins, not the entry seed.
    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    vi.useFakeTimers();
    await intoSpeakingUnanswered(view, socket, startStt);
    await act(async () => { view.rerender({ s: { ...socket, isStreaming: true } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await act(async () => { view.rerender({ s: { ...socket, isStreaming: false } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.state).toBe('cooldown');
  });

  it('a generation already under way when the machine settles counts as the answer', async () => {
    // isStreaming was TRUE before the machine entered `speaking` and stayed
    // true across the entry -- the per-turn reset must SEED from it rather
    // than clear it, or the reset destroys the latch and a TTS-less chat
    // answer sits out the grace it does not need.
    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    vi.useFakeTimers();
    await speakInto(view);
    const turnId = startStt.mock.calls[0][0].turnId as number;
    await act(async () => {
      view.rerender({ s: {
        ...socket, isStreaming: true,
        sttResult: { text: 'check the deploy', chunkId: 'c1', timestamp: 't', turnId },
      } });
    });
    await settle();
    expect(view.result.current.state).toBe('speaking');
    await act(async () => { view.rerender({ s: { ...socket, isStreaming: false } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(view.result.current.state).toBe('cooldown');
  });
});

describe('a session that failed does not claim to be listening', () => {
  it('turns ITSELF off when the microphone fails, so the header stops saying ON', async () => {
    // The enable effect only reacts to a CHANGE in the stored `enabled`, so a
    // failed start left "Phoenix ON" in the header with the session idle, the
    // error chip stuck, and no automatic path back.
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);

    await act(async () => { onAudioError?.(new Error('Permission denied')); });

    await waitFor(() => expect(view.result.current.enabled).toBe(false));
    expect(view.result.current.state).toBe('idle');
    // The reason stays visible -- turning itself off silently would be worse.
    expect(view.result.current.error).toMatch(/permission denied/i);
    // IT RELEASES THE LEASE, AND ONLY RELEASES IT. Handing it to another device
    // would recreate the 2026-08-08 bug from the other end: one broken machine
    // arming a machine nobody is standing next to. Asserted as the exact call,
    // because "not the shared boolean" is no longer the interesting property.
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { listener: null } }));
    for (const [patch] of vi.mocked(updateVoiceConfig).mock.calls) {
      expect(patch.wake?.listener === null || patch.wake?.listener === THIS_DEVICE).toBe(true);
    }
  });

  it('a device the lease does not name never writes on a failure', async () => {
    // The self-disable path may only ever release ITS OWN lease. A device that
    // is not the listener has nothing to release, and a PUT from it would strip
    // the microphone from whichever device is actually working.
    serverConfig = configWithListener(OTHER_DEVICE);
    const { useWakeAgent } = await import('./useWakeAgent');
    const { socket } = makeChatSocket();
    const view = renderHook(({ s }: { s: WakeAgentSocket }) => useWakeAgent(s),
      { initialProps: { s: socket }, wrapper });
    mounted.push(view);
    await settle();

    await act(async () => { onAudioError?.(new Error('Permission denied')); });
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });

    expect(updateVoiceConfig).not.toHaveBeenCalled();
    expect(serverConfig.wake.listener).toBe(OTHER_DEVICE);
  });

  it('turns itself off when the wake models will not load', async () => {
    const { loadWakeWordDetector } = await import('../lib/wakeWord');
    vi.mocked(loadWakeWordDetector).mockRejectedValueOnce(new Error('404 for the wake head'));

    const { useWakeAgent } = await import('./useWakeAgent');
    const { socket } = makeChatSocket();
    const view = renderHook(({ s }: { s: WakeAgentSocket }) => useWakeAgent(s),
      { initialProps: { s: socket }, wrapper });
    mounted.push(view);
    await settle();
    act(() => { view.result.current.setEnabled(true); });

    // The failure must surface FIRST -- asserting `enabled === false` on its own
    // would pass instantly against the pre-toggle value.
    await waitFor(() => expect(view.result.current.error).toMatch(/wake word unavailable/i));
    await waitFor(() => expect(view.result.current.enabled).toBe(false));
    expect(view.result.current.state).toBe('idle');
  });

  it('can be switched straight back on after a failure', async () => {
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);
    await act(async () => { onAudioError?.(new Error('Permission denied')); });
    await waitFor(() => expect(view.result.current.enabled).toBe(false));

    act(() => { view.result.current.setEnabled(true); });
    await waitFor(() => expect(view.result.current.state).toBe('armed'));
    expect(view.result.current.error).toBe(null);
  });
});

describe('a microphone that drops and comes back (Remote Desktop)', () => {
  // Measured 2026-10-08: over RDP the forwarded microphone blipped, the browser
  // reported the track ENDED, and the agent switched itself off. The audio leaf
  // now re-opens it; this pins what the AGENT does meanwhile -- the open turn
  // is abandoned (its audio is gone), nothing is sent, the agent stays ON and
  // keeps its lease, and the owner is told it reconnected.
  it('abandons the open turn, stays on, keeps the lease, and says it reconnected', async () => {
    const { useWakeAgent } = await import('./useWakeAgent');
    const { socket, sendPrompt } = makeChatSocket();
    const onNotice = vi.fn();
    const view = renderHook(
      ({ s }: { s: WakeAgentSocket }) => useWakeAgent(s, { onNotice }),
      { initialProps: { s: socket }, wrapper },
    );
    mounted.push(view);
    act(() => { view.result.current.setEnabled(true); });
    await waitFor(() => expect(view.result.current.state).toBe('armed'));
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalled());
    vi.mocked(updateVoiceConfig).mockClear();

    // A woken turn is open when the device drops.
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await settle();
    expect(view.result.current.state).toBe('capturing');

    await act(async () => { onMicDropped?.(); });
    expect(view.result.current.state).not.toBe('capturing');

    await act(async () => { onMicReconnected?.({ attempt: 1 }); });
    expect(onNotice).toHaveBeenCalledWith('Microphone dropped and reconnected');

    // Longer than the self-disable settle window.
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(view.result.current.enabled).toBe(true);
    expect(updateVoiceConfig).not.toHaveBeenCalledWith({ wake: { listener: null } });
    expect(audioDestroySession).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
  });
});

describe('a microphone that goes quiet while armed (Remote Desktop)', () => {
  // Measured 2026-10-07 21:04:49Z: the AudioContext suspended while ARMED and
  // the session sat deaf for 11.5 minutes with the pill saying ON. The capture
  // hook now rebuilds the audio session (pause + start). A rebuild is a REPAIR,
  // not a failure: the agent must stay on and the lease must not move.
  it('says so, rebuilds after 10 s, and keeps the agent ON and the lease untouched', async () => {
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalled());
    vi.mocked(updateVoiceConfig).mockClear();
    vi.useFakeTimers();

    act(() => { onAudioStall?.({ sinceMs: 2143, audioContextState: 'suspended' }); });
    expect(view.result.current.micState).toBe('stalled');
    // ...and the ambient surface can see it (it reads the bus, not this hook).
    expect(isAnyMicStalled()).toBe(true);

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(audioDestroySession).toHaveBeenCalledTimes(1);
    expect(view.result.current.state).toBe('armed');

    // The rebuilt microphone delivers.
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(view.result.current.micState).toBe('ok');
    expect(isAnyMicStalled()).toBe(false);

    // Longer than the self-disable settle window.
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(view.result.current.enabled).toBe(true);
    expect(view.result.current.error).toBe(null);
    expect(updateVoiceConfig).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The switch is a LEASE naming ONE device (2026-08-18)
//
// It was a server-owned boolean until 2026-08-08 (arming the desktop opened the
// phone's microphone), then a per-device boolean for ten days -- which still let
// TWO devices be armed at once. On 2026-08-18 two of them opened a turn 62 ms
// apart, both fed real audio, both scored complete above 0.98, and NEITHER
// produced a character: one finalized `not_owner`, the other heard nothing.
// `wake.listener` names the single listening device, so the bad state cannot be
// expressed and nothing has to detect it.
// ---------------------------------------------------------------------------

describe('the ambient surface can see this microphone', () => {
  /**
   * AMBIENT MODE IS THIS AGENT'S FACE, and it could not draw it.
   *
   * The overlay reads one bus. `VoiceInput` (the composer microphone) wired both
   * halves to it -- the level AND the waveform -- while this hook wired only the
   * level, so with the wake word armed the surface knew how loud the room was
   * and had no idea what shape it was: `signed` stayed false and the band was a
   * mirrored envelope for the entire session. Verified by grep before the fix:
   * this file contained zero matches for setWaveCapture, and the commit that
   * shipped the oscilloscope claimed end-to-end verification it had only done
   * through the composer's mic.
   *
   * Both halves now leave through `useAmbientPublisher`, so a microphone cannot
   * be half-connected again.
   */
  it('publishes the LEVEL and the SHAPE, not just the level', async () => {
    const release = requestWaveform();           // the overlay is open
    const { socket } = makeChatSocket();
    await renderArmed(socket);

    // the level half: the bus reports an armed microphone, not an idle page
    await waitFor(() => expect(getVoiceSnapshot().state).toBe('armed'));

    // the shape half: the worklet is asked for frames, and the frames the
    // surface reads are THIS session's
    await waitFor(() => expect(audioSetWaveCapture).toHaveBeenLastCalledWith(true));
    expect(readWaveform()?.seq).toBe(WAKE_WAVE_SEQ);
    release();
  });

  it('costs the microphone nothing while the surface is CLOSED', async () => {
    // Frames are a postMessage out of the audio thread every ~32 ms. Nobody is
    // looking, so nobody is asked.
    const { socket } = makeChatSocket();
    await renderArmed(socket);
    await waitFor(() => expect(audioSetWaveCapture).toHaveBeenCalled());
    expect(audioSetWaveCapture).not.toHaveBeenCalledWith(true);
    expect(readWaveform()).toBeNull();
  });
});

describe('the wake lease', () => {
  it('claims the lease FOR THIS DEVICE when switched on', async () => {
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);

    expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { listener: THIS_DEVICE } });
    expect(view.result.current.enabled).toBe(true);
  });

  it('hands the lease back -- to NOBODY -- when switched off', async () => {
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);
    vi.mocked(updateVoiceConfig).mockClear();

    act(() => { view.result.current.setEnabled(false); });

    await waitFor(() => expect(view.result.current.enabled).toBe(false));
    expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { listener: null } });
    // Never another device's id: switching off here must not arm a room nobody
    // is standing in.
    expect(updateVoiceConfig).toHaveBeenCalledTimes(1);
  });

  it('a device the lease does not name is not armed, however it got there', async () => {
    serverConfig = configWithListener(OTHER_DEVICE);
    const { useWakeAgent } = await import('./useWakeAgent');
    const { socket } = makeChatSocket();
    // useVoiceConfig alongside so the test can wait until the SERVER value has
    // genuinely landed -- the optimistic default is `listener: null`, so "still
    // off" is true before the GET resolves and would prove nothing.
    const view = renderHook(({ s }: { s: WakeAgentSocket }) => ({
      wake: useWakeAgent(s),
      voice: useVoiceConfig(),
    }), { initialProps: { s: socket }, wrapper });
    mounted.push(view);
    await waitFor(() => expect(view.result.current.voice.wake.listener).toBe(OTHER_DEVICE));
    await settle();

    expect(view.result.current.wake.enabled).toBe(false);
    expect(view.result.current.wake.state).toBe('idle');
    expect(audioStartRecording).not.toHaveBeenCalled();
  });

  it('a browser that has never been NAMED cannot listen, and says why', async () => {
    // The lease names a declared capture device. A browser with no declaration
    // has no id to be named by, so it can never match -- and `null === null`
    // must not read as a match either, or every unnamed browser would arm itself
    // the moment nobody held the lease.
    localStorage.removeItem('exsecai.capture.deviceId');
    const { useWakeAgent } = await import('./useWakeAgent');
    const { socket } = makeChatSocket();
    const view = renderHook(({ s }: { s: WakeAgentSocket }) => useWakeAgent(s),
      { initialProps: { s: socket }, wrapper });
    mounted.push(view);
    await settle();

    act(() => { view.result.current.setEnabled(true); });
    await settle();

    expect(view.result.current.enabled).toBe(false);
    expect(updateVoiceConfig).not.toHaveBeenCalled();
    // An off switch with no explanation is what sent the owner hunting through
    // three devices; the reason has to be readable.
    // It must say what to DO, and since 2026-08-20 that is a tap rather than the
    // long press -- the long press also starts a recording, so pointing an
    // unnamed browser at it armed the wake word by opening a microphone.
    expect(view.result.current.error).toMatch(/tap hey phoenix/i);
    expect(view.result.current.error).toMatch(/without recording/i);
  });
});

describe('another device claiming the lease', () => {
  it('disarms this one and GIVES THE MICROPHONE BACK', async () => {
    // The turn-destroying case, and the reason the lease propagates at all: the
    // device that loses it is not the device that clicked. It must travel the
    // same path as the local switch, which destroys the mic session -- Chrome
    // showing the tab as recording after we disarmed is not a tooltip problem.
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);
    expect(audioDestroySession).not.toHaveBeenCalled();

    act(() => { remoteLeaseChange(OTHER_DEVICE); });

    await waitFor(() => expect(view.result.current.enabled).toBe(false));
    await waitFor(() => expect(view.result.current.state).toBe('idle'));
    // Not `pause({ keepMic: true })`: that opt-out exists for the threshold
    // re-arm, which starts again in the same tick. This is a genuine stop.
    expect(audioDestroySession).toHaveBeenCalledTimes(1);
  });

  it('does not answer back -- losing the lease writes nothing', async () => {
    // A device that PUT anything on losing the lease would fight the device that
    // just took it, and the two would trade the microphone forever.
    const { socket } = makeChatSocket();
    await renderArmed(socket);
    vi.mocked(updateVoiceConfig).mockClear();

    act(() => { remoteLeaseChange(OTHER_DEVICE); });
    await settle();
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });

    expect(updateVoiceConfig).not.toHaveBeenCalled();
  });

  it('arms this device when the lease moves TO it', async () => {
    const { useWakeAgent } = await import('./useWakeAgent');
    const { socket } = makeChatSocket();
    const view = renderHook(({ s }: { s: WakeAgentSocket }) => useWakeAgent(s),
      { initialProps: { s: socket }, wrapper });
    mounted.push(view);
    await settle();
    expect(view.result.current.enabled).toBe(false);

    act(() => { remoteLeaseChange(THIS_DEVICE); });

    await waitFor(() => expect(view.result.current.state).toBe('armed'));
    expect(view.result.current.enabled).toBe(true);
  });
});

describe('switching it off', () => {
  it('stops feeding the detector', async () => {
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);

    act(() => { view.result.current.setEnabled(false); });
    await waitFor(() => expect(view.result.current.state).toBe('idle'));

    const fedBefore = wakeFedFrames;
    await act(async () => { onAudioData?.(frame(), 16000); });
    expect(wakeFedFrames).toBe(fedBefore);
  });
});

describe('the tuning readouts the Voice panel reads', () => {
  it('publishes the wake score the threshold slider is tuned against', async () => {
    // useVoiceSession's detector feed discarded the score entirely, so this
    // readout had nothing to show and the slider nothing to be judged by.
    const seen: WakeTelemetry[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent<WakeTelemetry>).detail);
    window.addEventListener(PHOENIX_WAKE_TELEMETRY_EVENT, listener);
    try {
      const { socket } = makeChatSocket();
      const view = await renderArmed(socket);
      wakeScore = 0.42;
      await act(async () => { onAudioData?.(frame(), 16000); });

      await waitFor(() => expect(seen.length).toBeGreaterThan(0), { timeout: 2000 });
      expect(seen[seen.length - 1].lastScore).toBeCloseTo(0.42);
      expect(seen[seen.length - 1].recentMaxScore).toBeCloseTo(0.42);
      expect(view.result.current.state).toBe('armed');
    } finally {
      window.removeEventListener(PHOENIX_WAKE_TELEMETRY_EVENT, listener);
    }
  });

  it('publishes the device audio check', async () => {
    const seen: PhoenixDiagnostics[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent<PhoenixDiagnostics>).detail);
    window.addEventListener(PHOENIX_DIAGNOSTICS_EVENT, listener);
    try {
      const { socket } = makeChatSocket();
      await renderArmed(socket);
      await waitFor(() => expect(seen.length).toBeGreaterThan(0), { timeout: 2000 });
      expect(seen[seen.length - 1].audioSampleRate).toBe(48000);
      expect(seen[seen.length - 1].audioState).toBe('running');
    } finally {
      window.removeEventListener(PHOENIX_DIAGNOSTICS_EVENT, listener);
    }
  });

  it('beacons a snapshot to the server while enabled -- the record from a device with no console', async () => {
    const { socket } = makeChatSocket();
    await renderArmed(socket);
    await act(async () => { onAudioData?.(frame(), 16000); });

    await waitFor(
      () => expect(fetchSpy.mock.calls.some((c) => c[0] === '/api/phoenix-diag')).toBe(true),
      { timeout: 4000 },
    );
    const call = fetchSpy.mock.calls.find((c) => c[0] === '/api/phoenix-diag')!;
    const body = JSON.parse((call[1] as { body: string }).body);
    expect(body.phase).toBe('armed');
    expect(body.wakeModelLoaded).toBe(true);
    expect(body.framesTotal).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Shipping the client voice trace (2026-08-18)
//
// The pipeline writes every stage into lib/voiceLog's 200-line ring. On the one
// device this actually fails on -- an iPhone -- that ring is unreachable: there
// is no console to open and no way to copy window.__voiceLog() out. So the ring
// is drained onto the diagnostic beacon's cadence and POSTed to /api/voice-trace,
// which appends it beside the server's own view of the same turn.
// ---------------------------------------------------------------------------

describe('shipping the client voice trace', () => {
  /** Mirrors BEACON_INTERVAL_MS in the hook. Duplicated deliberately: a test that
   *  imports the constant it is timing against cannot notice it changing. */
  const BEACON_MS = 2000;

  const traceCalls = () => fetchSpy.mock.calls.filter((c) => c[0] === '/api/voice-trace');
  const linesOf = (call: unknown[]) =>
    (JSON.parse((call[1] as { body: string }).body) as { lines: string[] }).lines;
  const shippedLines = () => traceCalls().flatMap(linesOf);

  it('POSTs the lines the pipeline wrote', async () => {
    const { socket } = makeChatSocket();
    await renderArmed(socket);

    await waitFor(() => expect(traceCalls().length).toBeGreaterThan(0), { timeout: 8000 });
    const lines = shippedLines();
    // Lines from the hook itself and from the capture session below it: this is
    // the whole pipeline's trace, not one module's.
    expect(lines.some((l) => l.includes('wake agent enabled'))).toBe(true);
    expect(lines.some((l) => l.includes('wake.armed'))).toBe(true);
  }, 20000);

  it('sends NOTHING when there are no new lines', async () => {
    // Draining and posting unconditionally would put an empty array on the wire
    // every two seconds for the life of the page, and bury the one trace worth
    // reading under a thousand empty ones.
    const { socket } = makeChatSocket();
    await renderArmed(socket);
    await waitFor(() => expect(traceCalls().length).toBeGreaterThan(0), { timeout: 8000 });

    fetchSpy.mockClear();
    // Two further beacon intervals, armed and silent: nothing in the voice path
    // logs while merely listening.
    await new Promise((resolve) => setTimeout(resolve, BEACON_MS * 2 + 400));
    expect(traceCalls()).toHaveLength(0);
  }, 20000);

  it('ships the trace even once the agent is OFF', async () => {
    // The beacon beside it early-returns when the agent is disabled. The trace
    // must not: a turn that failed and then disarmed the agent is exactly the
    // case this exists for, and those lines would otherwise be stranded on the
    // phone forever.
    const { socket } = makeChatSocket();
    const view = await renderArmed(socket);
    await waitFor(() => expect(traceCalls().length).toBeGreaterThan(0), { timeout: 8000 });

    fetchSpy.mockClear();
    act(() => { view.result.current.setEnabled(false); });
    await waitFor(() => expect(view.result.current.state).toBe('idle'));

    await waitFor(
      () => expect(shippedLines().some((l) => l.includes('wake agent disabled'))).toBe(true),
      { timeout: 8000 },
    );

    // ...and the diagnostic beacon really is still gated on `enabled`, so the
    // line above is not just riding a beacon that fires regardless.
    const diagPhases = fetchSpy.mock.calls
      .filter((c) => c[0] === '/api/phoenix-diag')
      .map((c) => (JSON.parse((c[1] as { body: string }).body) as { phase: string }).phase);
    expect(diagPhases).not.toContain('idle');
  }, 20000);

  it('keeps the lines and retries them when the POST is not ok', async () => {
    // A phone with the network down must not lose the trace of that failure.
    let failing = true;
    fetchSpy.mockImplementation(async (url: unknown) =>
      (url === '/api/voice-trace' && failing ? { ok: false } : { ok: true }));
    const { socket } = makeChatSocket();
    await renderArmed(socket);

    await waitFor(() => expect(traceCalls().length).toBeGreaterThan(0), { timeout: 8000 });
    const firstBatch = linesOf(traceCalls()[0]);
    failing = false;
    await waitFor(() => expect(traceCalls().length).toBeGreaterThan(1), { timeout: 8000 });
    // The retry carries everything the failed POST carried.
    const retry = linesOf(traceCalls()[1]);
    for (const l of firstBatch) expect(retry).toContain(l);
  }, 20000);

  it('retries after a rejected fetch and never has two POSTs in flight', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    fetchSpy.mockImplementation(async (url: unknown) => {
      if (url !== '/api/voice-trace') return { ok: true };
      calls++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Slower than two beacon intervals: a naive beacon would overlap.
      await new Promise((resolve) => setTimeout(resolve, BEACON_MS * 2 + 500));
      inFlight--;
      if (calls === 1) throw new Error('network down');
      return { ok: true };
    });
    const { socket } = makeChatSocket();
    await renderArmed(socket);

    await waitFor(() => expect(calls).toBeGreaterThan(1), { timeout: 15000 });
    expect(maxInFlight).toBe(1);
  }, 25000);
});

// ---------------------------------------------------------------------------
// Quick re-arm: the wait AFTER the reply's audio stops
//
// The agent was deaf for about five seconds after every answer. This hook owns
// the first of the three delays that made that up -- how long the reply must be
// quiet before it counts as over. The other two live in the reducer and the
// capture hook.
// ---------------------------------------------------------------------------

describe('quick re-arm shortens the quiet wait', () => {
  /**
   * Drive a whole turn and stop with the reply's audio still playing.
   *
   * Real timers throughout: renderArmed waits on waitFor, which polls a REAL
   * clock and simply hangs under fake ones. The caller installs fake timers
   * BEFORE ending the audio, because that is what arms the quiet timer -- arming
   * it on the real clock and then faking time is a mistake this suite has already
   * shipped once.
   */
  async function toReplySpeaking() {
    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    await speakInto(view);
    const turnId = startStt.mock.calls[0][0].turnId as number;
    await act(async () => {
      view.rerender({ s: {
        ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId },
      } });
    });
    await settle();
    expect(view.result.current.state).toBe('speaking');
    await act(async () => { appTalking(true); });
    return view;
  }

  it('counts the reply over after a short quiet, not a second and a half', async () => {
    const view = await toReplySpeaking();

    vi.useFakeTimers();
    await act(async () => { appTalking(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });

    expect(view.result.current.state).not.toBe('speaking');
  });

  it('keeps the old, longer quiet when this device turned quick re-arm off', async () => {
    setDeviceWake({ quickRearm: false });
    const view = await toReplySpeaking();

    vi.useFakeTimers();
    await act(async () => { appTalking(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(view.result.current.state, 'still waiting out the old quiet').toBe('speaking');

    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(view.result.current.state).not.toBe('speaking');
  });
});

// ---------------------------------------------------------------------------
// Barge-in, end to end through the real speech-stop contract
//
// Three modules have to agree: the capture session decides an interruption
// happened, this hook aims a stop at the CHAT surface, and useSpeechOutput
// answers it. Nothing else pins that chain, and a silently dropped callback here
// would leave the reply playing while a new turn recorded over it.
// ---------------------------------------------------------------------------

describe('interrupting a reply with the wake word', () => {
  it('asks the chat surface to stop speaking, and starts a new turn', async () => {
    setDeviceWake({ bargeIn: true });
    const stops: string[] = [];
    const unsubscribe = subscribeSpeechStop(CHAT_TTS_SOURCE, (reason) => stops.push(reason));

    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    await speakInto(view);
    const turnId = startStt.mock.calls[0][0].turnId as number;
    // The wake that opened the turn stopped the room too (every wake fire does
    // since 2026-10-18); only the interruption below is under test.
    stops.length = 0;

    vi.useFakeTimers();
    await act(async () => {
      view.rerender({ s: {
        ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId },
      } });
    });
    await settle();
    expect(view.result.current.state).toBe('speaking');
    // The answer is actually being READ ALOUD -- otherwise the quiet timer ends
    // the speaking state before there is anything to interrupt.
    await act(async () => { appTalking(true); });

    // Past the onset grace, then a clear wake word over the answer.
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    wakeScore = 0.9;
    for (let i = 0; i < 3; i++) {
      await act(async () => { onAudioData?.(frame(), 16000); });
      await settle();
    }

    expect(stops).toHaveLength(1);
    expect(view.result.current.state).toBe('capturing');
    unsubscribe();
  });

  it('does not listen through the reply at all when it is off', async () => {
    // Switched off for this device: the detector is not fed while speaking, so no
    // amount of talking over the answer does anything. On is now the default, so
    // this is the path a user opts into when their room false-fires.
    setDeviceWake({ bargeIn: false });
    const stops: string[] = [];
    const unsubscribe = subscribeSpeechStop(CHAT_TTS_SOURCE, (reason) => stops.push(reason));

    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    await speakInto(view);
    const turnId = startStt.mock.calls[0][0].turnId as number;
    // The opening wake's own stop is not what this test is about.
    stops.length = 0;

    vi.useFakeTimers();
    await act(async () => {
      view.rerender({ s: {
        ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId },
      } });
    });
    await settle();
    await act(async () => { appTalking(true); });

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    wakeScore = 0.99;
    for (let i = 0; i < 3; i++) {
      await act(async () => { onAudioData?.(frame(), 16000); });
      await settle();
    }

    expect(stops).toHaveLength(0);
    expect(view.result.current.state).toBe('speaking');
    unsubscribe();
  });

  it('a wake word from ARMED while the reply is still draining silences EVERY surface (2026-10-18)', async () => {
    // The measured shape (CONFIG/voice-trace.log 2026-10-18T18:49:08): the
    // session heard the answer start and stop within 30 ms (tts_started, then
    // the server's idle for a stream nothing had been pushed to yet), called the
    // reply finished, cooled down and re-armed -- and the PCM began playing
    // ~2 s later. The wake word said over that playback fired from `armed`.
    // The server no longer sends that idle, but the session must not DEPEND on
    // it: whatever state the wake word fires from, the room goes quiet first,
    // and not only the chat surface -- a workspace agent's answer too.
    setDeviceWake({ bargeIn: true });
    const stops: Array<{ source: TtsEventSource; reason: string }> = [];
    const unsubscribes = ALL_TTS_SOURCES.map((source) =>
      subscribeSpeechStop(source, (reason) => stops.push({ source, reason })));

    const { socket, startStt } = makeChatSocket();
    const view = await renderArmed(socket);
    await speakInto(view);
    const turnId = startStt.mock.calls[0][0].turnId as number;

    vi.useFakeTimers();
    await act(async () => {
      view.rerender({ s: {
        ...socket, sttResult: { text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId },
      } });
    });
    await settle();
    expect(view.result.current.state).toBe('speaking');
    // The 30 ms blip: heard, then quiet.
    await act(async () => { appTalking(true, WORKSPACE_AGENT_TTS_SOURCE); });
    await act(async () => { appTalking(false, WORKSPACE_AGENT_TTS_SOURCE); });
    // Quiet window, cooldown, re-armed -- while the audio was still to come.
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(view.result.current.state).toBe('armed');
    stops.length = 0;
    await act(async () => { appTalking(true, WORKSPACE_AGENT_TTS_SOURCE); });

    // The wake word over the playing answer, from armed.
    wakeFires = true;
    await act(async () => { onAudioData?.(frame(), 16000); });
    wakeFires = false;
    await settle();

    expect(view.result.current.state).toBe('capturing');
    expect(stops.map((s) => s.source)).toEqual([...ALL_TTS_SOURCES]);
    expect(stops.every((s) => s.reason === 'wake word')).toBe(true);
    for (const unsubscribe of unsubscribes) unsubscribe();
  });
});
