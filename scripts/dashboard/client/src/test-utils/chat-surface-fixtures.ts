import { vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { WorkspaceAgentSocketValue } from '../components/workspace/workspace-agent-context-value';
import type { ChatSocketValue } from '../contexts/chat-socket-context-value';
import { createCaptureClaim } from '../lib/captureClaim';
import { EMPTY_VOICE_PEEK } from '../lib/voiceTurn';
import type { ComposerScreenShare } from '../hooks/useComposerScreenShare';
import type { ChatMessage, ChatBackendName, ContinuedFrom } from '../hooks/useChatSocket';

/**
 * Value fixtures for the chat-surface characterization suites (Phase 0 of the
 * consolidation designed in docs/plans/2026-08-09-chat-surface-consolidation-design.md).
 *
 * Split from `ChatSurfaceHarness.tsx` for the same reason
 * `workspace-agent-context-value.ts` is split from its provider: a file that
 * exports a component may export nothing else, or
 * react-refresh/only-export-components fires. Keeping them together added 5
 * errors to a repo lint baseline that is meant not to grow.
 *
 * Why contexts rather than vi.mock, over in the harness: `useWorkspaceAgent`,
 * `useWorkspaceFolder` and `useWorkspaceScreenShare` all read a real React
 * context and throw when they cannot find one. Providing a fake VALUE through
 * the real provider exercises the component's own consumption path, where a
 * module mock would replace it. The refactor these tests guard MOVES that
 * consumption into an adapter, so the path is exactly what must not change.
 *
 * `makeWorkspaceAgentValue` is fully typed on purpose -- no `as` cast. A field
 * added to `useWorkspaceAgentSocket`'s return breaks this file at compile time,
 * which is the cheapest possible notice that a new part of the socket surface
 * exists and the shell may need to carry it.
 */

/**
 * jsdom has no `matchMedia`, and every chat surface calls `useIsCompact` on its
 * first line, so without this they cannot render at all. No test in this repo
 * had needed it before -- these are the first render tests of these surfaces.
 *
 * `matches` is a parameter rather than a hardcoded false: the compact branch is
 * a real behavioural fork (the dock's bottom sheet, ChatPanel's collapsed
 * header) and a helper that could only ever produce the desktop branch would
 * quietly put half of each surface out of reach.
 */
export function installMatchMedia(matches = false): void {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  })) as unknown as typeof window.matchMedia;
}

/**
 * jsdom has no ResizeObserver either. ChatPanel uses one to decide its
 * panel-width-aware "narrow" mode, which is NOT the viewport breakpoint --
 * a docked panel can be narrow on a wide screen.
 *
 * The stub never fires a callback, so the component keeps the initial value it
 * computed from `panelWidth`. Tests that need the narrow branch should drive it
 * through that initial width rather than by faking an observation, since a
 * hand-fired callback would prove only that the callback works.
 */
export function installResizeObserver(): void {
  class StubResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = StubResizeObserver;
}

/** A mutable ref slot, matching the socket's `React.MutableRefObject<T | null>`. */
function refSlot<T>(): { current: T | null } {
  return { current: null };
}

export function makeWorkspaceAgentValue(
  over: Partial<WorkspaceAgentSocketValue> = {},
): WorkspaceAgentSocketValue {
  return {
    messages: [],
    isConnected: true,
    isStreaming: false,
    isStopping: false,
    queuedIds: [],
    cancelQueued: vi.fn(),
    editQueued: vi.fn(),
    currentStreamText: '',
    liveActivity: null,
    agentPhase: 'idle',
    phaseStartedAt: 0,
    chatId: 'chat-1',
    changes: null,
    costTotal: 0,
    isMerging: false,
    historyLoaded: true,
    sendPrompt: vi.fn(() => true),
    abort: vi.fn(),
    reset: vi.fn(),
    createChat: vi.fn(),
    openChat: vi.fn(),
    rewindToMessage: vi.fn(),
    undoRewind: vi.fn(),
    forkFromMessage: vi.fn(),
    onRewoundPromptRef: refSlot<(prompt: string) => void>(),
    onRestoreDraftRef: refSlot<(text: string) => void>(),
    chats: [],
    renameChat: vi.fn(),
    pinChat: vi.fn(),
    archiveChat: vi.fn(),
    deleteChat: vi.fn(),
    runAsTask: vi.fn(),
    spawnedTasks: [],
    voiceSocket: {
      startStt: vi.fn(),
      stopStt: vi.fn(),
      sendAudioBinary: vi.fn(),
      sttPeek: EMPTY_VOICE_PEEK,
      sttResult: null,
      isConnected: true,
      checkTurn: vi.fn(),
      turnVerdict: null,
    },
    startTts: vi.fn(),
    stopTts: vi.fn(),
    speakMessage: vi.fn(),
    setTtsAuto: vi.fn(),
    sendTtsBufferStatus: vi.fn(),
    ttsPlaying: false,
    ttsVoices: [],
    onTurnEndRef: refSlot<(text: string, messageId: string) => void>(),
    onAgentEndRef: refSlot<(text: string, messageId: string) => void>(),
    ownTurn: false,
    isOwnTurn: () => false,
    onOwnTurnStartRef: refSlot<() => void>(),
    contextLevel: 'standard',
    setContextLevel: vi.fn(),
    backend: 'pi',
    model: null,
    fastOverride: null,
    fastGlobal: false,
    setFastOverride: vi.fn(),
    setBackend: vi.fn(),
    setModel: vi.fn(),
    ...over,
  };
}

/**
 * The MAIN chat socket. A wider surface than the workspace one -- it adds fast
 * mode, the factory pipeline, chat CRUD (rename/pin/archive/delete) and
 * `captureClaim`, which are exactly the capabilities the consolidation has to
 * gate per surface.
 *
 * `captureClaim` is a real working claim rather than three spies, because the
 * thing worth pinning about it is the arbitration itself: it is what stops the
 * composer's microphone and the hands-free wake agent from both streaming into
 * this connection's single server-side STT turn.
 */
export function makeChatSocketValue(
  over: Partial<ChatSocketValue> = {},
): ChatSocketValue {
  return {
    messages: [],
    isConnected: true,
    errorCount: 0,
    isStreaming: false,
    isStopping: false,
    queuedIds: [],
    cancelQueued: vi.fn(),
    editQueued: vi.fn(),
    isThinking: false,
    currentStreamText: '',
    liveActivity: null,
    statusMessage: null,
    agentPhase: 'idle',
    phaseStartedAt: 0,
    chatId: 'chat-1',
    chatTitle: 'A chat',
    parentChatId: null,
    parentMessageId: null,
    fastOverride: null,
    fastGlobal: false,
    setFastOverride: vi.fn(),
    chatListVersion: 0,
    sendPrompt: vi.fn(() => true),
    sendProactivePrompt: vi.fn(),
    abort: vi.fn(),
    newSession: vi.fn(),
    newSessionThenSend: vi.fn(() => true),
    setAgent: vi.fn(),
    reloadModel: vi.fn(),
    backend: 'pi',
    setBackend: vi.fn(),
    openChat: vi.fn(),
    setWatching: vi.fn(),
    rewindToMessage: vi.fn(),
    undoRewind: vi.fn(),
    forkFromMessage: vi.fn(),
    renameChat: vi.fn(),
    pinChat: vi.fn(),
    archiveChat: vi.fn(),
    deleteChat: vi.fn(),
    listChats: vi.fn(),
    onRewoundPromptRef: refSlot<(prompt: string) => void>(),
    onContinuedFromRef: refSlot<(from: ContinuedFrom, backend: ChatBackendName) => void>(),
    onRestoreDraftRef: refSlot<(text: string) => void>(),
    startStt: vi.fn(),
    stopStt: vi.fn(),
    sendAudioBinary: vi.fn(),
    sttPeek: EMPTY_VOICE_PEEK,
    sttResult: null,
    turnVerdict: null,
    checkTurn: vi.fn(),
    captureClaim: createCaptureClaim(),
    startTts: vi.fn(),
    stopTts: vi.fn(),
    speakMessage: vi.fn(),
    setTtsAuto: vi.fn(),
    sendTtsBufferStatus: vi.fn(),
    ttsPlaying: false,
    ttsVoices: [],
    onTurnEndRef: refSlot<(text: string, messageId: string) => void>(),
    onAgentEndRef: refSlot<(text: string, messageId: string) => void>(),
    ownTurn: false,
    isOwnTurn: () => false,
    onOwnTurnStartRef: refSlot<() => void>(),
    onServerModelSyncRef: refSlot<(model: string | null) => void>(),
    factoryConfig: null,
    factoryPipeline: [],
    subagentTrace: [],
    isFactoryRunning: false,
    setFactoryConfig: vi.fn(),
    skipFactory: vi.fn(),
    ...over,
  };
}

/** A screen share that reports itself unsupported, so `screenShareControl`
 *  returns undefined and no composer draws a share button. That is the state a
 *  test box is genuinely in; claiming support would draw a control whose
 *  behaviour nothing here can exercise. */
export function makeScreenShare(over: Partial<ComposerScreenShare> = {}): ComposerScreenShare {
  // Object.assign, not a spread: spreading a Partial widens `error: string | null`
  // to include undefined, which the interface does not allow.
  const base: ComposerScreenShare = {
    supported: false,
    active: false,
    error: null,
    displaySurface: null,
    start: vi.fn(async () => {}),
    stop: vi.fn(),
    toggle: vi.fn(async () => {}),
    proactive: false,
    setProactive: vi.fn(),
    canBeProactive: false,
    takeFrames: vi.fn(() => []),
  };
  return Object.assign(base, over);
}

export function makeMessage(over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm1',
    role: 'assistant',
    content: 'hello from the agent',
    timestamp: 0,
    ...over,
  };
}

/**
 * A react-query client with retries off and no cache carried between tests.
 * Every chat surface reaches `useModels`, which is a useQuery, so a real client
 * is required to render any of them. Retries off so a rejected fetch surfaces
 * as itself rather than as a timeout.
 */
export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });
}
