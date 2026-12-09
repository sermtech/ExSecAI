// @vitest-environment jsdom
/**
 * The wake agent's half of rebindable wake words
 * (docs/plans/2026-10-25-rebindable-wake-words.md, phase 4a):
 *
 *  - it feeds the session the head CATALOG (useWakeHeads) and `wake.words`, and
 *    arms nothing until the catalog answers; a failed catalog fails the arm
 *    like a model that will not load;
 *  - a bound word's fire reaches its target;
 *  - "bind <word> to <target>" persists through the SAME save Settings uses
 *    (PUT /api/voice), and a refused change is spoken, shown, and its words go
 *    to the composer;
 *  - a re-bind that keeps the loaded set rebuilds nothing; turning a word on
 *    rebuilds the detector at the debounced re-arm.
 *
 * Real below the hook (useVoiceSession, the reducer, react-query); only the
 * browser leaves and the HTTP API are doubled. Scaffolding follows
 * useWakeAgent.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { fetchWakeHeads, getVoiceConfig, updateVoiceConfig } from '../lib/api/voice';
import type { VoiceConfig, VoiceConfigPatch } from '../lib/api/voice';
import { MIGRATION_MARKER } from '../lib/voiceSettingsMigration';
import { defaultVoiceConfig } from '../lib/voiceTestKit';
import { publishCaptureDeviceId } from '../lib/captureDeviceId';
import { BUILTIN_WAKE_HEADS, mergeWakeWords, type WakeHead } from '../lib/voiceWakeSet';
import type { WakeAgentSocket, WakeAgentRoutingHost } from './useWakeAgent';

vi.mock('../lib/api/voice', () => ({
  getVoiceConfig: vi.fn(),
  updateVoiceConfig: vi.fn(),
  fetchWakeHeads: vi.fn(),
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
      getWaveform: () => ({ data: new Float32Array(2), seq: 1 }),
      setWaveCapture: vi.fn(),
      destroySession: vi.fn(),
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

/** When set, the next fed frame fires on this head -- the multi-head detector's report. */
let fireHead: string | null = null;
const loadWakeWordDetector = vi.fn(async (_urls: { heads: Record<string, string> }, _config: unknown) => ({
  kind: 'score' as const,
  feed: async () => (fireHead === null ? { score: 0.1, fired: false } : { score: 0.9, fired: true, head: fireHead }),
  reset: vi.fn(),
}));
vi.mock('../lib/wakeWord', () => ({
  loadWakeWordDetector: (urls: { heads: Record<string, string> }, config: unknown) => loadWakeWordDetector(urls, config),
  WAKE_WORD_MODEL_URLS: { mel: 'm', embedding: 'e', wake: '/models/hey_jarvis_v0.1.onnx' },
}));
vi.mock('../lib/chime', () => ({ beep: vi.fn(), playChime: vi.fn(), getBeepCtx: () => null, playEarcon: vi.fn() }));

const THIS_DEVICE = 'dev-desktop';
const PHOENIX: WakeHead = { id: 'hey_phoenix', phrase: 'hey phoenix', names: [], url: '/api/voice/wake-heads/hey_phoenix.onnx?v=1' };
const NOVA: WakeHead = { id: 'hey_nova', phrase: 'hey nova', names: [], url: '/api/voice/wake-heads/hey_nova.onnx?v=2' };
const CATALOG = [...BUILTIN_WAKE_HEADS, PHOENIX, NOVA];

let serverConfig: VoiceConfig;
let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const mounted: Array<{ unmount: () => void }> = [];
const frame = () => new Float32Array(1280);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(MIGRATION_MARKER, '1');
  publishCaptureDeviceId(THIS_DEVICE);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  serverConfig = defaultVoiceConfig();
  serverConfig.wake = {
    ...serverConfig.wake, engine: 'openwakeword', endpoint: 'vad',
    words: { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-work' } },
  };
  serverConfig.routing = {
    ...serverConfig.routing,
    mode: 'multi',
    unaddressed: 'cancel',
    agents: [
      { phrase: 'agent work', workspaceId: 'ws-work' },
      { phrase: 'agent church', workspaceId: 'ws-church' },
      { phrase: 'bind', action: 'bind' },
    ],
  };
  vi.mocked(getVoiceConfig).mockReset().mockImplementation(async () => structuredClone(serverConfig));
  vi.mocked(updateVoiceConfig).mockReset().mockImplementation(async (patch: VoiceConfigPatch) => {
    if (patch.wake) {
      const { words, ...rest } = patch.wake;
      serverConfig.wake = { ...serverConfig.wake, ...rest,
        ...(words ? { words: mergeWakeWords(serverConfig.wake.words, words) } : {}) };
    }
    return structuredClone(serverConfig);
  });
  vi.mocked(fetchWakeHeads).mockReset().mockImplementation(async () => CATALOG);
  loadWakeWordDetector.mockClear();
  audioStartRecording.mockClear();
  onAudioData = null;
  fireHead = null;
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
});

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function makeChatSocket() {
  const startStt = vi.fn();
  const sendPrompt = vi.fn(() => true);
  const socket: WakeAgentSocket = {
    startStt, stopStt: vi.fn(), sendAudioBinary: vi.fn(), sendPrompt,
    sttPeek: { text: '', turnId: null }, sttResult: null, turnVerdict: null,
    isConnected: true, isStreaming: false,
  };
  return { socket, startStt, sendPrompt };
}

async function settle() {
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
}

async function renderEnabled(socket: WakeAgentSocket, routingHost?: WakeAgentRoutingHost) {
  const { useWakeAgent } = await import('./useWakeAgent');
  const view = renderHook(({ s }: { s: WakeAgentSocket }) => useWakeAgent(s, routingHost), { initialProps: { s: socket }, wrapper });
  mounted.push(view);
  act(() => { view.result.current.setEnabled(true); });
  return view;
}
type View = Awaited<ReturnType<typeof renderEnabled>>;

/** Fire `head`, speak, pause, and hand the final in. */
async function turn(view: View, socket: WakeAgentSocket, startStt: ReturnType<typeof vi.fn>, head: string, text: string) {
  const before = startStt.mock.calls.length;
  fireHead = head;
  await act(async () => { onAudioData?.(frame(), 16000); });
  fireHead = null;
  await settle();
  expect(view.result.current.state).toBe('capturing');
  const turnId = (startStt.mock.calls[before][0] as { turnId: number }).turnId;
  await act(async () => { vadCallbacks.onSpeechStart?.(); });
  await act(async () => { vadCallbacks.onSpeechEnd?.(); });
  await settle();
  await act(async () => { view.rerender({ s: { ...socket, sttResult: { text, chunkId: `c${turnId}`, timestamp: 't', turnId } } }); });
  await settle();
}

describe('the catalog and the detector', () => {
  it('loads every non-off word from the catalog once it has answered', async () => {
    const { socket } = makeChatSocket();
    const view = await renderEnabled(socket);
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
    expect(loadWakeWordDetector.mock.calls[0][0].heads).toEqual({
      hey_jarvis: '/models/hey_jarvis_v0.1.onnx', hey_phoenix: PHOENIX.url,
    });
    expect(view.result.current.state).toBe('armed');
  });

  it('does not arm while the catalog is still loading', async () => {
    let answer: (heads: WakeHead[]) => void = () => {};
    vi.mocked(fetchWakeHeads).mockImplementation(() => new Promise((r) => { answer = r; }));
    const { socket } = makeChatSocket();
    const view = await renderEnabled(socket);
    await settle();
    await settle();
    expect(audioStartRecording).not.toHaveBeenCalled();
    expect(loadWakeWordDetector).not.toHaveBeenCalled();
    await act(async () => { answer(CATALOG); });
    await waitFor(() => expect(view.result.current.state).toBe('armed'));
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
  });

  it('a catalog that fails is a wake load failure: named, and the agent switches itself off', async () => {
    vi.mocked(fetchWakeHeads).mockRejectedValue(new Error('GET /api/voice/wake-heads 500'));
    const { socket } = makeChatSocket();
    const view = await renderEnabled(socket);
    await waitFor(() => expect(view.result.current.error).toBe('Wake word unavailable: GET /api/voice/wake-heads 500'));
    expect(loadWakeWordDetector).not.toHaveBeenCalled();
    await waitFor(() => expect(serverConfig.wake.listener).toBeNull());
  });
});

describe('a bound word', () => {
  it('routes its turn to its target with no address spoken', async () => {
    const { socket, startStt } = makeChatSocket();
    const deliverToAgent = vi.fn(async () => true);
    const view = await renderEnabled(socket, { deliverToAgent });
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
    await turn(view, socket, startStt, 'hey_phoenix', 'phoenix fix the build');
    expect(deliverToAgent).toHaveBeenCalledWith('ws-work', 'fix the build');
  });

  it('shows its target the moment it fires, with nothing said and nothing sent', async () => {
    const { socket, sendPrompt } = makeChatSocket();
    const deliverToAgent = vi.fn(async () => true);
    const switchView = vi.fn();
    const view = await renderEnabled(socket, { deliverToAgent, switchView });
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
    fireHead = 'hey_phoenix';
    await act(async () => { onAudioData?.(frame(), 16000); });
    fireHead = null;
    await settle();
    expect(view.result.current.state).toBe('capturing');
    expect(switchView).toHaveBeenCalledTimes(1);
    expect(switchView).toHaveBeenCalledWith('ws-work');
    expect(deliverToAgent).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('a word bound to the main chat shows the main chat', async () => {
    serverConfig.wake.words = { hey_jarvis: 'general', hey_nova: { workspaceId: 'main-chat' } };
    const { socket } = makeChatSocket();
    const switchView = vi.fn();
    const view = await renderEnabled(socket, { switchView });
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
    fireHead = 'hey_nova';
    await act(async () => { onAudioData?.(frame(), 16000); });
    fireHead = null;
    await settle();
    expect(view.result.current.state).toBe('capturing');
    expect(switchView).toHaveBeenCalledWith('main-chat');
  });

  it('a general fire moves nothing', async () => {
    const { socket } = makeChatSocket();
    const switchView = vi.fn();
    const view = await renderEnabled(socket, { switchView });
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
    fireHead = 'hey_jarvis';
    await act(async () => { onAudioData?.(frame(), 16000); });
    fireHead = null;
    await settle();
    expect(view.result.current.state).toBe('capturing');
    expect(switchView).not.toHaveBeenCalled();
  });
});

describe('bind by voice', () => {
  async function bindTurn(text: string, host: Partial<WakeAgentRoutingHost> = {}, armed: () => void = () => {}) {
    const { socket, startStt, sendPrompt } = makeChatSocket();
    const speakText = vi.fn();
    const onDiscardedTranscript = vi.fn();
    const view = await renderEnabled(socket, { speakText, onDiscardedTranscript, ...host });
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
    // After the lease write: switching on is itself a PUT.
    armed();
    await turn(view, socket, startStt, 'hey_jarvis', text);
    return { view, speakText, onDiscardedTranscript, sendPrompt };
  }

  it('binds a word to an agent through the Settings save, and says so without the wake phrase', async () => {
    const { speakText, sendPrompt } = await bindTurn('jarvis bind phoenix to agent church');
    await waitFor(() => expect(speakText).toHaveBeenCalled());
    expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { words: { hey_phoenix: { workspaceId: 'ws-church' } } } });
    expect(serverConfig.wake.words).toEqual({ hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-church' } });
    expect(speakText).toHaveBeenCalledWith('Done. That wake word now goes to agent church.');
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('turns a word general, and off', async () => {
    const general = await bindTurn('jarvis bind phoenix to general');
    await waitFor(() => expect(general.speakText).toHaveBeenCalledWith('Done. That wake word is general now.'));
    expect(updateVoiceConfig).toHaveBeenLastCalledWith({ wake: { words: { hey_phoenix: 'general' } } });
    for (const view of mounted.splice(0)) view.unmount();
    const off = await bindTurn('jarvis bind phoenix');
    await waitFor(() => expect(off.speakText).toHaveBeenCalledWith('Done. That wake word is off.'));
    expect(updateVoiceConfig).toHaveBeenLastCalledWith({ wake: { words: { hey_phoenix: null } } });
  });

  it('a refused change (the last general word) is spoken, shown with the server reason, and the text kept', async () => {
    const { view, speakText, onDiscardedTranscript } = await bindTurn('jarvis bind jarvis to agent work', {}, () => {
      vi.mocked(updateVoiceConfig).mockRejectedValueOnce(Object.assign(new Error('Request failed: 400'), {
        body: { error: 'wake.words: at least one wake word must be "general"' },
      }));
    });
    await waitFor(() => expect(speakText).toHaveBeenCalledWith('That change was refused.'));
    expect(view.result.current.error).toBe('The wake word was not changed: wake.words: at least one wake word must be "general"');
    expect(onDiscardedTranscript).toHaveBeenCalledWith('jarvis to agent work');
    expect(serverConfig.wake.words).toEqual({ hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-work' } });
  });

  it('an unknown word is refused without a save', async () => {
    const { speakText, onDiscardedTranscript } = await bindTurn('jarvis bind nemo to agent work');
    await waitFor(() => expect(speakText).toHaveBeenCalledWith('I do not know that wake word.'));
    const wordSaves = vi.mocked(updateVoiceConfig).mock.calls.filter(([patch]) => patch.wake?.words !== undefined);
    expect(wordSaves).toEqual([]);
    expect(onDiscardedTranscript).toHaveBeenCalledWith('nemo to agent work');
  });
});

describe('what a re-bind rebuilds', () => {
  /** The `voice` stream delivering a changed config, then the re-arm debounce. */
  async function remoteWords(words: VoiceConfig['wake']['words']) {
    serverConfig.wake = { ...serverConfig.wake, words };
    act(() => { qc.setQueryData(['voice'], structuredClone(serverConfig)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 600)); });
    await settle();
  }

  it('a role-only change rebuilds nothing, and the next fire uses the new role', async () => {
    const { socket, startStt } = makeChatSocket();
    const deliverToAgent = vi.fn(async () => true);
    const view = await renderEnabled(socket, { deliverToAgent });
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
    await remoteWords({ hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-church' } });
    expect(loadWakeWordDetector).toHaveBeenCalledTimes(1);
    await turn(view, socket, startStt, 'hey_phoenix', 'phoenix open the bulletin');
    expect(deliverToAgent).toHaveBeenCalledWith('ws-church', 'open the bulletin');
  });

  it('turning a word on rebuilds the detector with it', async () => {
    const { socket } = makeChatSocket();
    await renderEnabled(socket);
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
    await remoteWords({ hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-work' }, hey_nova: 'general' });
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(2));
    expect(loadWakeWordDetector.mock.calls[1][0].heads).toEqual({
      hey_jarvis: '/models/hey_jarvis_v0.1.onnx', hey_phoenix: PHOENIX.url, hey_nova: NOVA.url,
    });
  });
});

describe('the delivery report and a damaged address (chat UX B/C, 2026-10-29)', () => {
  it('onDelivered carries the kind; a main-chat send names its chat and message for Undo', async () => {
    serverConfig.routing.agents = [...serverConfig.routing.agents, { phrase: 'agent chat', workspaceId: 'main-chat' }];
    const { socket, startStt, sendPrompt } = makeChatSocket();
    const onDelivered = vi.fn();
    const view = await renderEnabled({ ...socket, chatId: 'gc-1' }, { onDelivered, isGeneralOnScreen: () => true });
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
    await turn(view, { ...socket, chatId: 'gc-1' }, startStt, 'hey_jarvis', 'jarvis agent chat what time is it');
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    const sentOpts = (sendPrompt.mock.calls[0] as unknown[])[2] as { phoenix: boolean; messageId: string };
    expect(sentOpts).toEqual({ phoenix: true, messageId: expect.stringMatching(/^msg-/) });
    expect(onDelivered).toHaveBeenCalledWith(
      { workspaceId: 'main-chat', phrase: 'agent chat' }, 'sent', { chatId: 'gc-1', messageId: sentOpts.messageId },
    );
  });

  it('an agent delivery reports its kind with no main-chat record', async () => {
    const { socket, startStt } = makeChatSocket();
    const onDelivered = vi.fn();
    const deliverToAgent = vi.fn(async () => true);
    const view = await renderEnabled(socket, { deliverToAgent, onDelivered });
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
    await turn(view, socket, startStt, 'hey_jarvis', 'jarvis agent work fix the build');
    expect(onDelivered).toHaveBeenCalledWith({ workspaceId: 'ws-work', phrase: 'agent work' }, 'sent', null);
  });

  it('a damaged address reaches onUncertainAddress with its suggestion and is NOT delivered', async () => {
    const { socket, startStt, sendPrompt } = makeChatSocket();
    const deliverToAgent = vi.fn(async () => true);
    const onUncertainAddress = vi.fn();
    const view = await renderEnabled(socket, { deliverToAgent, onUncertainAddress });
    await waitFor(() => expect(loadWakeWordDetector).toHaveBeenCalledTimes(1));
    await turn(view, socket, startStt, 'hey_jarvis', 'jarvis church, reply with olive');
    expect(onUncertainAddress).toHaveBeenCalledWith(
      'reply with olive', { type: 'route', workspaceId: 'ws-church', phrase: 'agent church' },
    );
    expect(deliverToAgent).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
  });
});
