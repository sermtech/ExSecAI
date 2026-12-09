// @vitest-environment jsdom
/**
 * Characterization suite for ChatPanel -- Phase 0 of the chat-surface
 * consolidation (docs/plans/2026-08-09-chat-surface-consolidation-design.md).
 *
 * ChatPanel is the reference surface: Phase 2 migrates it first and the merged
 * header takes its look. It is also the widest, carrying everything the
 * workspace agent has no concept of -- fast mode, the factory pipeline, chat
 * rename, command history, the terminal tab.
 *
 * Two tests here matter more than the rest:
 *
 *   - captureClaim must reach the composer. The DOX records that a voice socket
 *     assembled without it silently streams one capture session into another's
 *     server-side turn, because this connection has exactly one STT stream and
 *     the hands-free wake agent rides it too.
 *   - the TTS source tag, the mirror image of AgentLane's. Both surfaces listen
 *     on the same window and only the tag separates them (Risk 3).
 *
 * Shared leaves are prop-capturing stubs; the header and content view are
 * rendered for real, since those are the components Phase 2 absorbs.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useEffect } from 'react';
import { render, screen, cleanup, fireEvent, act, within, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router-dom';
import type { ChatComposerProps } from './chat/ChatComposer';
import type { ChatMessageListProps } from './chat/ChatMessageList';
import { ChatHarness } from '../test-utils/ChatSurfaceHarness';
import { ConfirmProvider } from '../contexts/ConfirmContext';
import {
  makeChatSocketValue,
  makeMessage,
  installMatchMedia,
  installResizeObserver,
} from '../test-utils/chat-surface-fixtures';
import type { ChatSocketValue } from '../contexts/chat-socket-context-value';
import { CHAT_TTS_SOURCE, WORKSPACE_AGENT_TTS_SOURCE } from '../lib/tts-event-source';
import { CLOSE_CHAT_PANEL_EVENT, OPEN_CHAT_PANEL_EVENT, TOGGLE_CHAT_PANEL_EVENT, openChatFromLink, openChatInPanel, openChatsSheet, openGeneralChat, openManagerChat, openProjectInPanel } from '../lib/chat-open';
import { useChatTrigger } from '../hooks/useChatTrigger';
import { useChatView } from '../hooks/useChatView';
import { showChatNotice } from '../lib/chat-notice';
import ChatPanel from './ChatPanel';
import { getDisplayedTerminal, publishLastViewedTerminal } from '../lib/terminalVoiceTarget';

// jsdom implements no scrollIntoView; ChatTabs scrolls the active tab into view.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {};

const composerProps: ChatComposerProps[] = [];
const messageListProps: ChatMessageListProps[] = [];

vi.mock('./chat/ChatComposer', () => ({
  default: (props: ChatComposerProps) => {
    composerProps.push(props);
    return (
      <div data-testid="composer">
        <textarea
          data-testid="composer-input"
          ref={props.textareaRef}
          value={props.input}
          onChange={(e) => props.onInputChange(e.target.value)}
          onKeyDown={props.onKeyDown}
        />
        {/* The pickers ride the composer toolbar since the calm redesign. */}
        {props.tools}
        {props.children}
      </div>
    );
  },
}));

vi.mock('./chat/ChatMessageList', () => ({
  default: (props: ChatMessageListProps) => {
    messageListProps.push(props);
    return <div data-testid="message-list">{props.messages.length} messages</div>;
  },
}));

// xterm in jsdom, and a chat-list fetch, respectively. Neither is in scope.
// The terminal surface stub records its props: which project it shows, which
// terminal it is asked to focus, and the report it sends back.
const terminalProps: Array<{
  workspaceId: string | null;
  isVisible: boolean;
  focusTerminalId?: string | null;
  onFocusedTerminalChange?: (id: string | null) => void;
  serverStt?: unknown;
  showPair?: { first: string; second: string; nonce: number } | null;
}> = [];
const lastTerminal = () => terminalProps[terminalProps.length - 1];
/** The latest props of ONE project's surface (one is mounted per project). */
const terminalOf = (project: string | null) => [...terminalProps].reverse().find((p) => p.workspaceId === project);
vi.mock('./terminals/ProjectTerminals', () => ({
  default: (props: (typeof terminalProps)[number]) => {
    terminalProps.push(props);
    return <div data-testid="terminal" data-project={props.workspaceId ?? 'general'} />;
  },
}));
// The live terminal list, the activity topic and the finish notices ride the
// app's sockets. The list is a tiny external store here, so a test can play the
// server's `sessions-updated` broadcast; it starts silent (null).
const feedStore = vi.hoisted(() => {
  let rows: unknown[] | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => rows,
    set: (next: unknown[] | null) => { rows = next; for (const fn of listeners) fn(); },
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
});
vi.mock('./terminals/terminal-feed', async () => {
  const R = await import('react');
  return { useTerminalFeed: () => R.useSyncExternalStore(feedStore.subscribe, feedStore.get) };
});
vi.mock('./terminals/useTerminalActivity', () => ({ useTerminalActivity: () => ({}) }));
vi.mock('./terminals/terminal-attention', () => ({ useTerminalFinishNotices: () => {} }));
// Toasts pass through to the real provider and are also recorded here (the
// provider renders none). Identities stay stable, so no effect re-runs.
const toastLog = vi.hoisted(() => [] as unknown[][]);
vi.mock('../hooks/useToast', async (orig) => {
  const real = await orig<typeof import('../hooks/useToast')>();
  const R = await import('react');
  return {
    useToast: () => {
      const t = real.useToast();
      const inner = t.showToast;
      const showToast = R.useCallback((...a: Parameters<typeof inner>) => { toastLog.push(a); inner(...a); }, [inner]);
      return R.useMemo(() => ({ ...t, showToast }), [t, showToast]);
    },
  };
});
const termApi = {
  createProjectTerminal: vi.fn(), patchTerminal: vi.fn(), deleteTerminalSession: vi.fn(),
  putTerminalLastViewed: vi.fn(), putTerminalVoiceTarget: vi.fn(),
};
vi.mock('../lib/api/terminal', async (orig) => ({
  ...(await orig<typeof import('../lib/api/terminal')>()),
  createProjectTerminal: (...a: unknown[]) => termApi.createProjectTerminal(...a),
  patchTerminal: (...a: unknown[]) => termApi.patchTerminal(...a),
  deleteTerminalSession: (...a: unknown[]) => termApi.deleteTerminalSession(...a),
  putTerminalLastViewed: (...a: unknown[]) => termApi.putTerminalLastViewed(...a),
  putTerminalVoiceTarget: (...a: unknown[]) => termApi.putTerminalVoiceTarget(...a),
}));
vi.mock('./ChatHistoryPanel', () => ({
  default: (props: { isOpen: boolean }) => (
    <div data-testid="history" data-open={String(props.isOpen)} />
  ),
}));
vi.mock('./VoiceSettingsPanel', () => ({
  default: (props: { isOpen: boolean }) => (
    <div data-testid="voice-settings" data-open={String(props.isOpen)} />
  ),
}));
// Ambient mode is its own unit (components/ambient); here only WHETHER the
// panel opens it matters.
vi.mock('./ambient/AmbientOverlay', () => ({
  default: () => <div role="dialog" aria-label="Ambient mode" />,
}));
// The agent view opens a REAL workspace-agent WebSocket; not in scope here.
// Every mount is recorded, so "only the ACTIVE tab's view is mounted" is testable.
const agentViewMounts: Array<{ workspaceId: string; chatId: string }> = [];
vi.mock('./chat/AgentChatView', async () => {
  const { useEffect: useMountEffect } = await import('react');
  function MockAgentChatView(props: {
    workspaceId: string; chatId: string;
    onChatCreated?: (id: string, b: string | null, continuedFrom?: { chatId: string; title: string | null }) => void;
    onNewSession?: () => void;
    initialDraft?: string;
    onDraftChange?: (text: string) => void;
    pendingSend?: { id: number; text: string } | null;
    watching?: boolean;
    passive?: boolean;
    ttsSource?: string;
    onHeaderSwipe?: (dir: 'left' | 'right') => void;
  }) {
      useMountEffect(() => { agentViewMounts.push({ workspaceId: props.workspaceId, chatId: props.chatId }); }, []);
      return (
        <div data-testid="agent-chat-view" data-chat={props.chatId} data-watching={String(props.watching)} data-passive={String(!!props.passive)} data-tts={props.ttsSource ?? ''}>
          {props.onHeaderSwipe && (
            <>
              <button type="button" onClick={() => props.onHeaderSwipe!('left')}>mock header swipe left</button>
              <button type="button" onClick={() => props.onHeaderSwipe!('right')}>mock header swipe right</button>
            </>
          )}
          {props.workspaceId}
          <button data-testid="agent-created" onClick={() => props.onChatCreated?.('ac-new', 'claude-code')} />
          <button data-testid="agent-continued" onClick={() => props.onChatCreated?.('ac-new', 'claude-code', { chatId: props.chatId, title: 'Redesign' })} />
          <button data-testid="agent-new" onClick={() => props.onNewSession?.()} />
          {/* The queued Run prompt; its delivery is proved in AgentChatView.test.tsx. */}
          {props.pendingSend && <span data-testid="agent-pending">{props.pendingSend.text}</span>}
          {/* Stands in for the real composer, whose draft-lifting contract
              (initialDraft/onDraftChange) is proved for real in
              AgentChatView.test.tsx -- this only proves ChatPanel wires its
              Map to the right tab across a mount/unmount. */}
          <textarea
            data-testid="agent-draft"
            defaultValue={props.initialDraft ?? ''}
            onChange={(e) => props.onDraftChange?.(e.target.value)}
          />
        </div>
      );
  }
  return { default: MockAgentChatView };
});

// A second General chat in a split pane opens its own socket; its wire is
// proved in hooks/useChatSocket.test.ts ("a PINNED socket"). Here: which chat, where.
vi.mock('./chat/GeneralPinnedPane', () => ({
  default: (props: { chatId: string; onMoved: (to: string) => void; onUseVoice: () => void }) => (
    <div data-testid="general-pinned-pane" data-chat={props.chatId}>
      <button data-testid="pinned-moved" onClick={() => props.onMoved('g9')} />
      <button data-testid="pinned-use-voice" onClick={props.onUseVoice} />
    </div>
  ),
}));

// The project list and the activity topic, as the server would send them.
const nav = {
  projects: [] as unknown[],
  activity: {} as Record<string, unknown>,
  refresh: vi.fn(),
  /** The settings key chat_tabs as the server holds it (undefined = never saved). */
  savedTabs: undefined as unknown,
  /** The settings key chat_panes as the server holds it (undefined = never saved). */
  savedPanes: undefined as unknown,
  /** Settings not loaded yet (useSettings().data undefined). */
  settingsPending: false,
  /** The navigator's scope tab (chat_nav.modes.*.scope). 'workspaces' lists the project groups every test here walks through. */
  navScope: 'workspaces' as 'chats' | 'agents' | 'rooms' | 'workspaces',
};
vi.mock('../hooks/useChatProjects', () => ({
  useChatProjects: () => ({ projects: nav.projects, isLoading: false, loaded: true, error: null, refresh: nav.refresh }),
}));
vi.mock('../hooks/useChatActivity', () => ({ useChatActivity: () => ({ activity: nav.activity, connected: true }) }));
const chatApi = {
  createProjectChat: vi.fn(async (_p: string, backend: string) => ({ chat: { id: 'ac-made', backend } })),
  updateProjectChat: vi.fn(async () => ({ ok: true })),
  deleteProjectChat: vi.fn(async () => ({ removed: true })),
};
vi.mock('../lib/api/chat-projects', async (orig) => ({
  ...(await orig<typeof import('../lib/api/chat-projects')>()),
  createProjectChat: (p: string, b: string) => chatApi.createProjectChat(p, b),
  updateProjectChat: (...a: unknown[]) => chatApi.updateProjectChat(...(a as [])),
  deleteProjectChat: (...a: unknown[]) => chatApi.deleteProjectChat(...(a as [])),
}));
// Pane state persists through PUT /api/settings; no network in jsdom.
vi.mock('../lib/api', async (orig) => ({
  ...(await orig<typeof import('../lib/api')>()),
  updateSettings: vi.fn(async () => ({})),
}));

// pdfjs-dist at module scope needs DOMMatrix and cannot load in jsdom.
const attachState = { images: [] as unknown[], textParts: [] as string[], hasAttachments: false };
// Whether the panel's OWN useAttachments call resolves its notices to the chat
// line (ChatNoticeScope must sit ABOVE the body that calls the hook).
const attachNoticeOnLine = vi.hoisted(() => [] as boolean[]);
vi.mock('../hooks/useAttachments', async () => {
  const { useSurfaceNotice } = await import('../hooks/useSurfaceNotice');
  const { showChatNotice: lineNotice } = await import('../lib/chat-notice');
  return {
  useAttachments: () => {
    attachNoticeOnLine.push(useSurfaceNotice() === lineNotice);
    return {
    attachments: [],
    addFiles: vi.fn(),
    addImage: vi.fn(),
    removeAttachment: vi.fn(),
    clearAll: vi.fn(),
    getProcessedData: () => ({ images: attachState.images, textParts: attachState.textParts }),
    hasAttachments: attachState.hasAttachments,
    };
  },
  };
});

const speech = {
  speak: vi.fn(),
  stop: vi.fn(),
  warmUp: vi.fn(),
  isPlaying: false,
  speaking: false,
  beginSession: vi.fn(),
  enqueuePcmChunk: vi.fn(),
  setStopSignalSender: vi.fn(),
  getCurrentSessionId: vi.fn(() => 'sess-1'),
  isSessionStopped: vi.fn(() => false),
};
const ttsSettings = {
  enabled: true, backend: 'kokoro', autoPlay: true, voice: 'af', speed: 1, volume: 1,
};
const chime = { enabled: true, toggle: vi.fn() };
const playChime = vi.fn();

vi.mock('../hooks/useSpeechOutput', () => ({ useSpeechOutput: () => speech }));
/** THIS device's "Speak replies on this device" (speech.autoplay, per device since
 *  2026-10-27); the global ttsSettings.autoPlay is the desk PC's switch only. */
const deviceSpeech = { autoplay: true, isDeclared: true, update: vi.fn(), saving: false };
vi.mock('../hooks/useDeviceSpeech', () => ({ useDeviceSpeech: () => deviceSpeech }));
vi.mock('../hooks/useTtsSettings', () => ({
  useTtsSettings: () => [ttsSettings, vi.fn(), vi.fn()],
}));
vi.mock('../hooks/useSettings', () => ({
  useChimeSetting: () => chime,
  useChatVersesSetting: () => ({ value: undefined, set: vi.fn() }),
  // focus: false + standard keeps every project expanded at today's density --
  // the shape every pre-existing test here assumes -- rather than the new
  // per-mode default (compact, focus on) that would hide non-active projects.
  useSettings: () => ({
    data: nav.settingsPending ? undefined : {
      default_model: 'openai/gpt-default',
      chat_tabs: nav.savedTabs,
      chat_panes: nav.savedPanes,
      chat_nav: {
        modes: {
          docked: { detail: 'standard', focus: false, scope: nav.navScope, filtersOpen: false },
          floating: { detail: 'standard', focus: false, scope: nav.navScope, filtersOpen: false },
          fullscreen: { detail: 'standard', focus: false, scope: nav.navScope, filtersOpen: false },
          phone: { detail: 'standard', focus: false, scope: nav.navScope, filtersOpen: false },
        },
        // The fixtures date every chat 2026-09-27, so every project is "quiet"
        // (no chat in 7 days) against the real clock: keep the fold open so each
        // project is still listed, as the pre-existing tests assume.
        quietOpen: true,
      },
    },
  }),
}));
vi.mock('../hooks/useVoiceConfig', () => ({ useVoiceConfig: () => ({ language: 'en' }) }));
// The REAL stick-to-bottom hook, with what the panel asks of it recorded: the
// message list is a stub here, so there is no element to watch scroll.
const chatScrollEnabled: boolean[] = [];
vi.mock('../hooks/useChatScroll', async (orig) => {
  const real = await orig<typeof import('../hooks/useChatScroll')>();
  return {
    ...real,
    useChatScroll: (o: Parameters<typeof real.useChatScroll>[0]) => {
      chatScrollEnabled.push(o.enabled ?? true);
      return real.useChatScroll(o);
    },
  };
});
vi.mock('../lib/chime', () => ({ playChime: () => playChime() }));
// Rides the multiplexed /api/stream hub; not part of any assertion here.
vi.mock('../hooks/useVoiceWatch', () => ({ useVoiceWatch: () => {} }));
vi.mock('../contexts/stream-hub-context-value', () => ({ useStreamHubClient: () => null }));
// The rooms host reads the server (react-query + the room topics): stubbed to its two outputs, so
// the panel's wiring of them is what the "rooms" tests below pin.
const roomsHost = vi.hoisted(() => ({ picked: [] as string[], onPicked: undefined as undefined | (() => void) }));
vi.mock('./rooms/useRoomsHost', () => ({
  useRoomsHost: (opts?: { onPicked?: () => void }) => {
    roomsHost.onPicked = opts?.onPicked;
    return {
      navProps: {
        rooms: [{ slug: 'budget', title: 'Is the budget safe?', owner: 'money', participants: ['money'], mode: 'normal', status: 'open', opened: '2026-11-18' }],
        selectedRoomSlug: null,
        onSelectRoom: (slug: string) => { roomsHost.picked.push(slug); opts?.onPicked?.(); },
        onNewRoom: () => {},
      },
      overlay: <div data-testid="rooms-overlay" />,
    };
  },
}));

const lastComposer = () => composerProps[composerProps.length - 1];
const lastMessageList = () => messageListProps[messageListProps.length - 1];

/**
 * The header has a wide branch and a collapsed one, chosen by PANEL width (not
 * viewport): under NARROW_THRESHOLD it folds its actions into a "More options"
 * menu. usePanelLayout seeds that width from localStorage, defaulting to 400 --
 * so a jsdom render is COLLAPSED unless told otherwise, and a test looking for a
 * wide-only control finds nothing. Driven through the real storage key rather
 * than by firing a ResizeObserver callback, which would only prove the callback
 * works.
 *
 * WIDE was 900 until 2026-08-16, when the threshold moved 640 -> 950 because the
 * expanded control row was measured needing 722px in a box of `panel - 225`,
 * i.e. a panel of ~947 before it genuinely fits. 900 had been comfortably above
 * old threshold and is comfortably below the real requirement, so it now
 * exercises the COLLAPSED branch. The constant below keeps the wide-branch tests
 * pointed at a width where the wide branch is actually the right answer.
 *
 * 1000 -> 1100 on 2026-09-27: the header now spans the CHAT column, and the
 * two collapsed side-pane rails (40px each) come out of the panel first, so a
 * 1000px panel leaves a 920px column -- collapsed.
 */
const WIDE_PANEL = 1100;
function setPanelWidth(px: number) {
  localStorage.setItem('secretary-panel-width', String(px));
}

function setup(over: Partial<ChatSocketValue> = {}, route = '/') {
  const socket = makeChatSocketValue(over);
  render(
    <MemoryRouter initialEntries={[route]}>
      <ConfirmProvider><ChatHarness socket={socket}>
        <ChatPanel />
      </ChatHarness></ConfirmProvider>
    </MemoryRouter>,
  );
  return socket;
}

/** The panel persists open/closed in localStorage; open it the way the header
 *  toggle and the Chat tab do (there is no floating button since 2026-10-27). */
function openPanel() {
  if (panelOpen()) return;
  act(() => { window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT)); });
}

/** The panel publishes its open state on its root (data-chat-panel-open). */
function panelOpen(): boolean {
  return document.querySelector('[data-chat-panel-open]')?.getAttribute('data-chat-panel-open') === 'true';
}

/** Docked (calm D11): the header title opens Open chats, whose row opens the terminal. */
function openTerminalFromTitle() {
  fireEvent.click(screen.getAllByRole('button', { name: /^Chats: / })[0]);
  fireEvent.click(within(screen.getByRole('menu', { name: 'Open chats' })).getByRole('menuitem', { name: 'Open a terminal' }));
}

function typeAndSend(text: string) {
  const input = screen.getByTestId('composer-input');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
}

beforeEach(() => {
  installMatchMedia(false);
  installResizeObserver();
  localStorage.clear();
  nav.navScope = 'workspaces';
  composerProps.length = 0;
  terminalProps.length = 0;
  termApi.createProjectTerminal.mockReset();
  termApi.patchTerminal.mockReset().mockResolvedValue({});
  termApi.deleteTerminalSession.mockReset().mockResolvedValue({ ok: true });
  termApi.putTerminalLastViewed.mockReset().mockResolvedValue({ ok: true });
  termApi.putTerminalVoiceTarget.mockReset().mockResolvedValue({ ok: true });
  publishLastViewedTerminal(null);
  feedStore.set(null);
  messageListProps.length = 0;
  agentViewMounts.length = 0;
  nav.projects = [];
  nav.activity = {};
  attachState.images = [];
  attachState.textParts = [];
  attachState.hasAttachments = false;
  Object.assign(ttsSettings, {
    enabled: true, backend: 'kokoro', autoPlay: true, voice: 'af', speed: 1, volume: 1,
  });
  deviceSpeech.autoplay = true;
  chime.enabled = true;
  speech.isPlaying = false;
  vi.clearAllMocks();
  speech.getCurrentSessionId.mockReturnValue('sess-1');
  speech.isSessionStopped.mockReturnValue(false);
});
afterEach(cleanup);

describe('ChatPanel: voice arbitration', () => {
  /**
   * The single most consequential prop on this surface. The hands-free wake
   * agent sends on THIS socket, so the composer's microphone and the wake agent
   * are two capture sessions on one server-side STT stream. Dropping
   * captureClaim compiles, renders, and silently streams one into the other.
   */
  it('hands the composer a voice socket carrying captureClaim', () => {
    const socket = setup();
    openPanel();
    const stt = lastComposer().serverStt;
    expect(stt).toBeTruthy();
    expect(stt?.captureClaim).toBe(socket.captureClaim);
  });

  it('passes the end-of-turn scorer, so a thinking pause does not cut the user off', () => {
    setup();
    openPanel();
    expect(lastComposer().serverStt?.checkTurn).toBeTypeOf('function');
  });
});

describe('ChatPanel: TTS event source isolation', () => {
  it('acts on an event tagged for the main chat', () => {
    setup();
    openPanel();
    act(() => {
      window.dispatchEvent(new CustomEvent('tts_started', {
        detail: { __ttsSource: CHAT_TTS_SOURCE, ttsSessionId: 'sess-9' },
      }));
    });
    expect(speech.beginSession).toHaveBeenCalledWith('sess-9');
  });

  it('IGNORES one tagged for the workspace agent', () => {
    setup();
    openPanel();
    act(() => {
      window.dispatchEvent(new CustomEvent('tts_started', {
        detail: { __ttsSource: WORKSPACE_AGENT_TTS_SOURCE, ttsSessionId: 'sess-9' },
      }));
    });
    expect(speech.beginSession).not.toHaveBeenCalled();
  });
});

describe('ChatPanel: agent_end', () => {
  it('chimes and speaks the final answer once, not per turn (a turn this tab started)', () => {
    const socket = setup({ ownTurn: true, isOwnTurn: () => true });
    openPanel();
    expect(socket.onTurnEndRef.current).toBeNull();
    act(() => { socket.onAgentEndRef.current?.('done', 'm-2'); });
    expect(playChime).toHaveBeenCalledTimes(1);
    expect(speech.speak).toHaveBeenCalledWith('done', 'm-2', { autoPlay: true });
  });

  // docs/plans/2026-10-27-tts-per-device-spec.md D1: another device's turn, a
  // Telegram message or a schedule reaching this chat is not read aloud here.
  it('chimes but does not speak a turn this tab did not start', () => {
    const socket = setup({ ownTurn: false, isOwnTurn: () => false });
    openPanel();
    act(() => { socket.onAgentEndRef.current?.('their answer', 'm-3'); });
    expect(playChime).toHaveBeenCalledTimes(1);
    expect(speech.speak).not.toHaveBeenCalled();
  });

  it('does not speak on a device whose switch is off, even its own turn', () => {
    deviceSpeech.autoplay = false;
    const socket = setup({ ownTurn: true, isOwnTurn: () => true });
    openPanel();
    act(() => { socket.onAgentEndRef.current?.('done', 'm-4'); });
    expect(speech.speak).not.toHaveBeenCalled();
  });
});

describe('ChatPanel: sending', () => {
  // The socket refuses when no chat is shown yet or it is not open (the
  // chat-on-screen rule, 2026-10-15): the words stay in the composer.
  it('keeps the draft when the socket refuses the send', () => {
    setup({ sendPrompt: vi.fn(() => false) });
    openPanel();
    typeAndSend('check my emails');
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe('check my emails');
  });

  it('sends plain text with no options when no context toggles are on', () => {
    const socket = setup();
    openPanel();
    typeAndSend('hello there');
    expect(socket.sendPrompt).toHaveBeenCalledWith('hello there', undefined, undefined);
  });

  it('carries the knowledge-graph and insights toggles as prompt options', () => {
    localStorage.setItem('chat_include_graph', 'true');
    localStorage.setItem('chat_include_insights', 'true');
    const socket = setup();
    openPanel();
    typeAndSend('what do you know');
    expect(socket.sendPrompt).toHaveBeenCalledWith(
      'what do you know', undefined, { includeGraph: true, includeInsights: true },
    );
  });

  it('merges attached document text into the prompt', () => {
    attachState.textParts = ['DOC BODY'];
    attachState.hasAttachments = true;
    const socket = setup();
    openPanel();
    typeAndSend('summarise');
    expect(socket.sendPrompt).toHaveBeenCalledWith('summarise\n\nDOC BODY', undefined, undefined);
  });

  it('refuses an empty send', () => {
    const socket = setup();
    openPanel();
    typeAndSend('   ');
    expect(socket.sendPrompt).not.toHaveBeenCalled();
  });
});

describe('ChatPanel: command history', () => {
  /** ChatPanel alone has shell-style history; neither workspace surface does. */
  it('recalls the previous prompt on ArrowUp and clears again on ArrowDown', () => {
    setup();
    openPanel();
    typeAndSend('first command');
    const input = screen.getByTestId('composer-input');

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(lastComposer().input).toBe('first command');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(lastComposer().input).toBe('');
  });

  it('does not hijack ArrowUp once the user has typed something', () => {
    setup();
    openPanel();
    typeAndSend('first command');
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: 'half-written' } });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(lastComposer().input).toBe('half-written');
  });
});

describe('ChatPanel: fast mode', () => {
  /** Auto (null) -> On (true) -> Off (false) -> Auto. Cycles, not a toggle. */
  it('cycles Auto -> On', () => {
    setPanelWidth(WIDE_PANEL);
    const socket = setup({ fastOverride: null });
    openPanel();
    fireEvent.click(screen.getByTitle(/Fast mode: Auto/i));
    expect(socket.setFastOverride).toHaveBeenCalledWith(true);
  });

  it('cycles On -> Off', () => {
    setPanelWidth(WIDE_PANEL);
    const socket = setup({ fastOverride: true });
    openPanel();
    fireEvent.click(screen.getByTitle(/Fast mode: On/i));
    expect(socket.setFastOverride).toHaveBeenCalledWith(false);
  });

  it('cycles Off -> Auto', () => {
    setPanelWidth(WIDE_PANEL);
    const socket = setup({ fastOverride: false });
    openPanel();
    fireEvent.click(screen.getByTitle(/Fast mode: Off/i));
    expect(socket.setFastOverride).toHaveBeenCalledWith(null);
  });

  /** A narrow panel collapses the header, so its kebab still carries the
   *  control. Since the calm redesign the composer toolbar carries it at every
   *  width too (shell/ComposerPickers), which the tests above click; this one
   *  pins the kebab path. */
  it('is reachable from the overflow menu when the panel is narrow', () => {
    setPanelWidth(400);
    const socket = setup({ fastOverride: null });
    openPanel();
    fireEvent.click(screen.getByTitle('More options'));
    fireEvent.click(screen.getByText('Fast mode'));
    expect(socket.setFastOverride).toHaveBeenCalledWith(true);
  });
});

describe('ChatPanel: rewind', () => {
  it('refills the composer from the rewound prompt and offers an undo that restores IN PLACE', () => {
    const socket = setup();
    openPanel();
    act(() => { socket.onRewoundPromptRef.current?.('the dropped prompt'); });
    expect(lastComposer().input).toBe('the dropped prompt');
    expect(screen.getByText('Undo')).toBeTruthy();

    fireEvent.click(screen.getByText('Undo'));
    expect(socket.undoRewind).toHaveBeenCalledTimes(1);
    expect(socket.openChat).not.toHaveBeenCalled();
    expect(screen.queryByText('Undo')).toBeNull();
  });

  it('takes the undo banner down after 8 seconds', () => {
    vi.useFakeTimers();
    try {
      const socket = setup();
      openPanel();
      act(() => { socket.onRewoundPromptRef.current?.('dropped'); });
      expect(screen.getByText('Undo')).toBeTruthy();
      act(() => { vi.advanceTimersByTime(8000); });
      expect(screen.queryByText('Undo')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ChatPanel: rewind refill guards', () => {
  it('keeps a non-empty draft instead of overwriting it, but still shows the undo banner', () => {
    const socket = setup();
    openPanel();
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'my half-typed draft' } });
    act(() => { socket.onRewoundPromptRef.current?.('the dropped prompt'); });
    expect(lastComposer().input).toBe('my half-typed draft');
    expect(screen.getByText('Undo')).toBeTruthy();
  });

  it('does not force the panel open while the document is hidden', () => {
    const socket = setup();
    expect(panelOpen()).toBe(false);
    const spy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      act(() => { socket.onRewoundPromptRef.current?.('the dropped prompt'); });
    } finally {
      spy.mockRestore();
    }
    expect(panelOpen()).toBe(false);
    expect(lastComposer().input).toBe('the dropped prompt');
  });

  it('quotes the rewound prompt in the undo banner', () => {
    const socket = setup();
    openPanel();
    act(() => { socket.onRewoundPromptRef.current?.('the dropped prompt'); });
    expect(screen.getByText(/"the dropped prompt"/)).toBeTruthy();
  });
});

describe('ChatPanel: panel and tabs', () => {
  /**
   * The panel body is ALWAYS mounted, open or shut -- deliberately, so the
   * terminal's PTY session survives a close and reopen (it is hidden with CSS,
   * not unmounted). So "closed" is not "no composer in the DOM"; it is the FAB
   * being offered instead. An earlier version of this test asserted the
   * composer was absent and failed against a component that was behaving
   * correctly.
   */
  it('opens from the open event and remembers it', () => {
    setup();
    expect(panelOpen()).toBe(false);
    expect(localStorage.getItem('secretary-chat-panel-open')).toBe('false');

    openPanel();
    expect(panelOpen()).toBe(true);
    expect(screen.getByTestId('composer')).toBeTruthy();
    expect(localStorage.getItem('secretary-chat-panel-open')).toBe('true');
  });

  it('draws no floating chat button on any route (calm redesign)', () => {
    setup({}, '/workspaces/ws-1');
    expect(screen.queryByTitle('Open Panel')).toBeNull();
    expect(panelOpen()).toBe(false);
  });

  it('the toggle event opens a closed panel and closes an open one', () => {
    setup();
    expect(panelOpen()).toBe(false);
    act(() => { window.dispatchEvent(new CustomEvent(TOGGLE_CHAT_PANEL_EVENT)); });
    expect(panelOpen()).toBe(true);
    act(() => { window.dispatchEvent(new CustomEvent(TOGGLE_CHAT_PANEL_EVENT)); });
    expect(panelOpen()).toBe(false);
  });

  it('the close event closes an open panel and leaves a closed one closed', () => {
    setup();
    act(() => { window.dispatchEvent(new CustomEvent(CLOSE_CHAT_PANEL_EVENT)); });
    expect(panelOpen()).toBe(false);
    openPanel();
    act(() => { window.dispatchEvent(new CustomEvent(CLOSE_CHAT_PANEL_EVENT)); });
    expect(panelOpen()).toBe(false);
  });

  it('keeps the terminal mounted across a tab switch, so the session survives', () => {
    setup();
    openPanel();
    // Mounted even on the chat tab -- that is the point: hidden with CSS so the
    // PTY survives. Docked has no Chat | Terminal switch (calm D11): the
    // header title's Open chats opens the terminal.
    expect(screen.getByTestId('terminal')).toBeTruthy();
    openTerminalFromTitle();
    expect(screen.getByTestId('terminal')).toBeTruthy();
    expect(localStorage.getItem('secretary-chat-panel-tab')).toBe('terminal');
  });

  it('gives the terminal the same arbitrated voice socket as the composer', () => {
    const socket = setup();
    openPanel();
    expect(lastComposer().serverStt?.captureClaim).toBe(socket.captureClaim);
  });
});

/**
 * FULLSCREEN YIELDS TO NAVIGATION (2026-09-27, owner report "I can't minimize,
 * see other screen other than the chat"). A fullscreen panel covers everything
 * right of the sidebar, so a sidebar link used to change the page UNDERNEATH it
 * and show nothing. A pathname change while the panel is open and fullscreen
 * now drops it to docked, so the page you picked is visible beside the chat.
 */
describe('ChatPanel: fullscreen yields to navigation', () => {
  let navigateTo: NavigateFunction = () => {};
  function NavProbe() {
    const navigate = useNavigate();
    useEffect(() => { navigateTo = navigate; }, [navigate]);
    return null;
  }
  function setupRouted(route = '/') {
    render(
      <MemoryRouter initialEntries={[route]}>
        <NavProbe />
        <ConfirmProvider><ChatHarness socket={makeChatSocketValue()}>
          <ChatPanel />
        </ChatHarness></ConfirmProvider>
      </MemoryRouter>,
    );
  }

  it('an open fullscreen panel drops to docked when the page changes', () => {
    localStorage.setItem('secretary-panel-mode', 'fullscreen');
    setupRouted();
    openPanel();
    expect(screen.getByRole('button', { name: 'Restore panel' })).toBeTruthy();
    act(() => { navigateTo('/tasks'); });
    expect(screen.getByRole('button', { name: 'Maximize panel' })).toBeTruthy();
    expect(localStorage.getItem('secretary-panel-mode')).toBe('docked');
  });

  it('a CLOSED fullscreen panel keeps its mode -- the page is already visible', () => {
    localStorage.setItem('secretary-panel-mode', 'fullscreen');
    setupRouted();
    act(() => { navigateTo('/tasks'); });
    expect(localStorage.getItem('secretary-panel-mode')).toBe('fullscreen');
  });

  it('a query-only change (same page) keeps fullscreen', () => {
    localStorage.setItem('secretary-panel-mode', 'fullscreen');
    setupRouted('/workspaces');
    openPanel();
    act(() => { navigateTo('/workspaces?new=1'); });
    expect(screen.getByRole('button', { name: 'Restore panel' })).toBeTruthy();
  });

  it('docked and floating are left alone by navigation', () => {
    localStorage.setItem('secretary-panel-mode', 'floating');
    setupRouted();
    openPanel();
    act(() => { navigateTo('/tasks'); });
    expect(localStorage.getItem('secretary-panel-mode')).toBe('floating');
  });
});

/**
 * COMPACT SCREENS (< 1024px: phones, and narrow desktop windows) present ONE
 * layout -- the full-width sheet -- whatever mode was saved (2026-09-27,
 * iPhone 13 journey: a saved `fullscreen` squeezed the panel to 150px at x=240
 * with Close off-screen, stuck on every reopen). And since that sheet always
 * covers the page, a page change CLOSES it, or the page you picked is never
 * seen (the top bar said "Tasks" over a full-screen chat).
 */
describe('ChatPanel: compact screens', () => {
  let navigateTo: NavigateFunction = () => {};
  function NavProbe() {
    const navigate = useNavigate();
    useEffect(() => { navigateTo = navigate; }, [navigate]);
    return null;
  }
  function setupCompact(route = '/') {
    installMatchMedia(true);
    render(
      <MemoryRouter initialEntries={[route]}>
        <NavProbe />
        <ConfirmProvider><ChatHarness socket={makeChatSocketValue()}>
          <ChatPanel />
        </ChatHarness></ConfirmProvider>
      </MemoryRouter>,
    );
  }
  const panelEl = () => screen.getByTestId('chat-panes').parentElement as HTMLElement;

  it('C1: a page change closes the open panel, and the chat button brings it back', () => {
    setupCompact();
    openPanel();
    act(() => { navigateTo('/tasks'); });
    expect(panelOpen()).toBe(false);
    expect(localStorage.getItem('secretary-chat-panel-open')).toBe('false');
    openPanel();
    expect(panelOpen()).toBe(true);
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  it('C1: a query-only change (same page) keeps it open', () => {
    setupCompact('/workspaces');
    openPanel();
    act(() => { navigateTo('/workspaces?new=1'); });
    expect(panelOpen()).toBe(true);
  });

  it('C2/C4: a saved fullscreen renders the full-width sheet, and the saved mode survives', () => {
    localStorage.setItem('secretary-panel-mode', 'fullscreen');
    setupCompact();
    openPanel();
    expect(panelEl().style.width).toBe('100vw');
    expect(panelEl().style.left).not.toContain('sidebar-width');
    expect(localStorage.getItem('secretary-panel-mode')).toBe('fullscreen');
  });

  it('C2: a saved floating renders the same full-height sheet', () => {
    localStorage.setItem('secretary-panel-mode', 'floating');
    setupCompact();
    openPanel();
    expect(panelEl().style.width).toBe('100vw');
    expect(panelEl().style.height).toBe('');
  });

  /** A phone's way to every chat: the header's title, then "All chats" in its sheet. */
  function openPhoneNavigator() {
    fireEvent.click(screen.getAllByRole('button', { name: /^Chats: / })[0]);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Open chats' })).getByRole('button', { name: /All chats/ }));
  }

  // Step 3 (2026-11-09): a long-press on the Chat tab (BottomNav) asks for this.
  it('the open-chats intent opens the panel straight on the Open chats sheet', () => {
    setupCompact();
    expect(panelOpen()).toBe(false);
    act(() => { openChatsSheet(); });
    expect(panelOpen()).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Open chats' })).toBeTruthy();
  });

  // Step 3: a sideways swipe on the chat header steps through the open chats,
  // the same order and wrap as Alt+[ / Alt+]. Left = next, right = previous.
  it('a swipe on the General header goes to the next open chat; on an agent header, back', () => {
    nav.projects = [projectRow('general', [], 'general'), projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }])];
    setupCompact();
    openPanel();
    act(() => { openChatInPanel('fw-work/ac-1'); });
    // From the agent chat, a swipe right goes back to General.
    fireEvent.click(screen.getByRole('button', { name: 'mock header swipe right' }));
    expect(screen.queryByTestId('agent-chat-view')).toBeNull();
    // The General header is real: a finger swipe left goes to the next chat.
    const header = document.querySelector<HTMLElement>('[data-chat-header]:not([hidden])')!;
    fireEvent.pointerDown(header, { pointerType: 'touch', clientX: 300, clientY: 20 });
    fireEvent.pointerUp(header, { pointerType: 'touch', clientX: 120, clientY: 24 });
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-1');
  });

  it('a pick from the phone navigator clears the search, so the next visit is unfiltered', () => {
    nav.navScope = 'chats';
    nav.projects = [projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }, { id: 'ac-2', title: 'Flake' }])];
    setupCompact();
    openPanel();
    openPhoneNavigator();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search chats' }), { target: { value: 'flake' } });
    fireEvent.click(screen.getByText('Flake', { selector: 'span' }).closest('[role="button"]') as HTMLElement);
    openPhoneNavigator();
    expect((screen.getByRole('textbox', { name: 'Search chats' }) as HTMLInputElement).value).toBe('');
  });

  // CHAT-03 (calm fixes, 2026-10-27): four rows of chrome above a phone chat
  // (tab strip, Chat/Terminal, title) left the transcript a third of the screen.
  it('a phone draws ONE header row: no tab strip, no title row, no Attach current view row', () => {
    const socket = makeChatSocketValue({ chatId: 'g1', chatTitle: 'Plan the week' });
    installMatchMedia(true);
    render(
      <MemoryRouter><ConfirmProvider><ChatHarness socket={socket}><ChatPanel /></ChatHarness></ConfirmProvider></MemoryRouter>,
    );
    openPanel();
    expect(screen.queryByRole('tablist', { name: 'Open chats' })).toBeNull();
    expect(screen.queryByTitle('Click to rename')).toBeNull();
    expect(screen.queryByRole('button', { name: /Attach current view/ })).toBeNull();
    // The title is the header's own button, and it opens the open-chats sheet.
    fireEvent.click(screen.getByRole('button', { name: 'Chats: Plan the week' }));
    expect(screen.getByRole('dialog', { name: 'Open chats' })).toBeTruthy();
  });

  it('the main chat title names its project and harness: "General - Pi" (chat UX F)', () => {
    const socket = makeChatSocketValue({ chatId: 'g1', chatTitle: 'Plan the week' });
    installMatchMedia(true);
    render(
      <MemoryRouter><ConfirmProvider><ChatHarness socket={socket}><ChatPanel /></ChatHarness></ConfirmProvider></MemoryRouter>,
    );
    openPanel();
    const title = screen.getByRole('button', { name: 'Chats: Plan the week' });
    expect(title.querySelector('[data-chat-identity]')?.textContent).toBe('General - Pi');
  });

  it("the sheet carries the strip's paths: switch to a tab, and close one", () => {
    nav.projects = [projectRow('general', [], 'general'), projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }])];
    setupCompact();
    act(() => { openChatInPanel('fw-work/ac-1'); });
    expect(screen.getByTestId('agent-chat-view')).toBeTruthy();
    // The agent view's header is mocked here; the main header is hidden but
    // mounted, so its title button opens the same sheet.
    fireEvent.click(screen.getAllByRole('button', { name: /^Chats: /, hidden: true })[0]);
    const sheet = screen.getByRole('dialog', { name: 'Open chats' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close fw-work / Redesign' }));
    expect(screen.queryByTestId('agent-chat-view')).toBeNull();
  });

  it('a double-tap on the header does not flip the saved mode', () => {
    setupCompact();
    openPanel();
    fireEvent.doubleClick(screen.getAllByRole('button', { name: /^Chats: / })[0]);
    expect(localStorage.getItem('secretary-panel-mode')).not.toBe('fullscreen');
  });
});

describe('ChatPanel: the terminal on screen and the last viewed (voice terminal routing, D2-D4)', () => {
  const row = (id: string, workspaceId: string | null, alive = true) => ({ id, workspaceId, name: id, alive, color: null });
  const showTerminalEvent = (terminal?: { id: string; projectId: string }) => act(() => {
    window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, { detail: { tab: 'terminal', terminal } }));
  });

  it('publishes the displayed terminal only while the panel is open on a terminal tab', () => {
    setup();
    openPanel();
    expect(getDisplayedTerminal()).toBeNull();
    showTerminalEvent();
    // A focused terminal tab with no terminal in it yet.
    expect(getDisplayedTerminal()).toEqual({ id: null, projectId: 'general' });
    act(() => lastTerminal().onFocusedTerminalChange?.('t-live'));
    expect(getDisplayedTerminal()).toEqual({ id: 't-live', projectId: 'general' });
    act(() => { window.dispatchEvent(new CustomEvent(CLOSE_CHAT_PANEL_EVENT)); });
    expect(getDisplayedTerminal()).toBeNull();
  });

  it('PUTs last-viewed AND the voice target when the focused terminal changes to a live one', () => {
    feedStore.set([row('t-live', null), row('t-dead', null, false)]);
    setup();
    openPanel();
    showTerminalEvent();
    expect(termApi.putTerminalLastViewed).not.toHaveBeenCalled();
    act(() => lastTerminal().onFocusedTerminalChange?.('t-live'));
    expect(termApi.putTerminalLastViewed).toHaveBeenCalledWith('t-live');
    expect(termApi.putTerminalVoiceTarget).toHaveBeenCalledWith({ sessionId: 't-live' });
  });

  const setVisibility = (state: 'visible' | 'hidden') => act(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  it('counts a terminal as displayed only while the tab is visible, and PUTs nothing while hidden', () => {
    feedStore.set([row('t-live', null)]);
    setup();
    openPanel();
    showTerminalEvent();
    act(() => lastTerminal().onFocusedTerminalChange?.('t-live'));
    expect(getDisplayedTerminal()).toEqual({ id: 't-live', projectId: 'general' });
    termApi.putTerminalLastViewed.mockClear();
    termApi.putTerminalVoiceTarget.mockClear();
    try {
      setVisibility('hidden');
      expect(getDisplayedTerminal()).toBeNull();
      expect(termApi.putTerminalLastViewed).not.toHaveBeenCalled();
      expect(termApi.putTerminalVoiceTarget).not.toHaveBeenCalled();
    } finally {
      setVisibility('visible');
    }
    expect(getDisplayedTerminal()).toEqual({ id: 't-live', projectId: 'general' });
  });

  it('makes no PUT for a terminal that comes into focus while the tab is hidden', () => {
    feedStore.set([row('t-live', null)]);
    setup();
    openPanel();
    showTerminalEvent();
    try {
      setVisibility('hidden');
      act(() => lastTerminal().onFocusedTerminalChange?.('t-live'));
      expect(getDisplayedTerminal()).toBeNull();
      expect(termApi.putTerminalLastViewed).not.toHaveBeenCalled();
      expect(termApi.putTerminalVoiceTarget).not.toHaveBeenCalled();
    } finally {
      setVisibility('visible');
    }
  });

  it('PUTs nothing for a stopped terminal', () => {
    feedStore.set([row('t-dead', null, false)]);
    setup();
    openPanel();
    showTerminalEvent();
    act(() => lastTerminal().onFocusedTerminalChange?.('t-dead'));
    expect(getDisplayedTerminal()).toEqual({ id: 't-dead', projectId: 'general' });
    expect(termApi.putTerminalLastViewed).not.toHaveBeenCalled();
    expect(termApi.putTerminalVoiceTarget).not.toHaveBeenCalled();
  });

  it('a show-terminal event with a pick opens THAT project terminal tab', () => {
    setup();
    showTerminalEvent({ id: 't-9', projectId: 'fw-work' });
    expect(panelOpen()).toBe(true);
    expect(terminalOf('fw-work')?.focusTerminalId).toBe('t-9');
    expect(terminalOf('fw-work')?.isVisible).toBe(true);
  });

  it('without a pick it opens the last viewed terminal of the server when it is listed', () => {
    feedStore.set([row('t-lv', 'fw-work')]);
    publishLastViewedTerminal('t-lv');
    setup();
    showTerminalEvent();
    expect(terminalOf('fw-work')?.focusTerminalId).toBe('t-lv');
    expect(terminalOf('fw-work')?.isVisible).toBe(true);
  });

  it('without a pick and a last viewed that is not listed, it opens the last tab shown here', () => {
    feedStore.set([row('t-other', 'fw-work')]);
    publishLastViewedTerminal('t-gone');
    setup();
    showTerminalEvent();
    expect(terminalOf('fw-work')?.focusTerminalId ?? null).toBeNull();
    expect(terminalOf(null)?.isVisible).toBe(true);
  });
});

describe('ChatPanel: open-panel event', () => {
  /**
   * The Expert Page's Talk control opens this panel with an expert
   * preselected. It reuses the existing open event and the existing
   * `set_agent` message -- no second socket, no second chat surface -- so the
   * one thing worth pinning is that the panel actually forwards the agent.
   */
  const fire = (detail?: Record<string, string>) => act(() => {
    window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, detail ? { detail } : undefined));
  });

  it('opens and preselects the agent the event names', () => {
    const socket = setup();
    fire({ agent: 'admin-assistant' });
    expect(panelOpen()).toBe(true);
    expect(socket.setAgent).toHaveBeenCalledWith('admin-assistant');
  });

  it('opens without touching the agent when the event names none', () => {
    // The workspace header calls openChatPanel() with no arguments; switching
    // the agent there would silently retarget the user's general chat.
    const socket = setup();
    fire();
    expect(panelOpen()).toBe(true);
    expect(socket.setAgent).not.toHaveBeenCalled();
  });

  it('still prefills the composer from a seed, with no agent', () => {
    const socket = setup();
    fire({ seed: 'draft text' });
    expect(lastComposer().input).toBe('draft text');
    expect(socket.setAgent).not.toHaveBeenCalled();
  });

  // SHELL-04 / CHAT-05: the sidebar's "New chat" and More > "Chat history"
  // used to fire a bare open, so "New chat" put a new topic into the last
  // conversation. They now state an intent the panel honours.
  it('intent "new" opens on a FRESH General chat, through the navigator\'s own new-chat path, composer focused', async () => {
    const socket = setup({ backend: 'claude-code' });
    fire({ intent: 'new' });
    expect(panelOpen()).toBe(true);
    // The navigator "+" in General sends new_session NAMING the harness, never set_backend.
    expect(socket.newSession).toHaveBeenCalledTimes(1);
    expect(socket.newSession).toHaveBeenCalledWith('claude-code');
    expect(socket.setBackend).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('composer-input')));
  });

  it('intent "new" from an agent tab returns to the General chat (the new chat is General\'s)', () => {
    nav.projects = [projectRow('general', [], 'general'), projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }])];
    const socket = setup();
    act(() => { openChatInPanel('fw-work/ac-1'); });
    expect(screen.getByTestId('agent-chat-view')).toBeTruthy();
    fire({ intent: 'new' });
    expect(socket.newSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('agent-chat-view')).toBeNull();
  });

  // LIBA-13: the Expert Page's Talk now asks for a NEW chat bound to the expert.
  // It used to switch the agent of whatever chat was open (another person's
  // conversation, in the test run). One event, one order: the new chat first,
  // then the role -- and the role is never sent before the new chat exists.
  it('intent "new" with an agent makes the fresh chat FIRST, then binds the agent to it, once', () => {
    const socket = setup({ backend: 'pi' });
    fire({ intent: 'new', agent: 'admin-assistant' });
    expect(panelOpen()).toBe(true);
    expect(socket.newSession).toHaveBeenCalledTimes(1);
    expect(socket.setAgent).toHaveBeenCalledTimes(1);
    expect(socket.setAgent).toHaveBeenCalledWith('admin-assistant');
    const newAt = (socket.newSession as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const agentAt = (socket.setAgent as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(newAt).toBeLessThan(agentAt);
  });

  it('intent "history" opens the panel WITH the navigator showing, and a second one does not close it', () => {
    nav.projects = [projectRow('general', [{ id: 'g1', title: 'Morning' }], 'general')];
    const socket = setup();
    fire({ intent: 'history' });
    expect(panelOpen()).toBe(true);
    expect(screen.getByTestId('chat-left-pane')).toBeTruthy();
    fire({ intent: 'history' });
    expect(screen.getByTestId('chat-left-pane')).toBeTruthy();
    // History is a view, never a new chat.
    expect(socket.newSession).not.toHaveBeenCalled();
  });

  // SHELL-10: the palette's Ambient action. Ambient's opener is the panel's
  // private state, so the palette states an intent and the panel honours it.
  // Item I: the palette's "New Claude Code chat in <project>" names where and on what.
  it('intent "new" with a harness: a General chat on THAT harness, not the one in use', () => {
    const socket = setup({ backend: 'pi' });
    fire({ intent: 'new', harness: 'claude-code' });
    expect(socket.newSession).toHaveBeenCalledWith('claude-code');
    expect(chatApi.createProjectChat).not.toHaveBeenCalled();
  });

  it('intent "new" with a project and a harness: a chat created in that project on that harness', async () => {
    nav.projects = [projectRow('general', [], 'general'), projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }])];
    chatApi.createProjectChat.mockClear();
    const socket = setup({ backend: 'pi' });
    fire({ intent: 'new', project: 'fw-work', harness: 'claude-code' });
    await waitFor(() => expect(chatApi.createProjectChat).toHaveBeenCalledWith('fw-work', 'claude-code'));
    expect(socket.newSession).not.toHaveBeenCalled();
  });

  it('intent "new" with a project and no harness: the harness in use', async () => {
    nav.projects = [projectRow('general', [], 'general'), projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }])];
    chatApi.createProjectChat.mockClear();
    setup({ backend: 'claude-code' });
    fire({ intent: 'new', project: 'fw-work' });
    await waitFor(() => expect(chatApi.createProjectChat).toHaveBeenCalledWith('fw-work', 'claude-code'));
  });

  it('intent "ambient" opens ambient mode over the panel, and starts no new chat', () => {
    const socket = setup();
    expect(screen.queryByRole('dialog', { name: 'Ambient mode' })).toBeNull();
    fire({ intent: 'ambient' });
    expect(panelOpen()).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Ambient mode' })).toBeTruthy();
    expect(socket.newSession).not.toHaveBeenCalled();
  });
});

describe('ChatPanel: chat trigger', () => {
  /**
   * How PromptLibrary, WorkflowsPage and the Quick menu push text into the chat.
   * These tests exist because extracting useChatTts silently DELETED this effect
   * -- the cut block spanned it -- and nothing failed. The only signal was tsc
   * reporting an unused import. A path with no test is a path a refactor can
   * remove without anyone noticing.
   */
  function setupWithTrigger(over: Partial<ChatSocketValue> = {}) {
    const socket = makeChatSocketValue(over);
    // Captured in an EFFECT, not during render: assigning to an outer variable
    // while rendering is a side effect the React compiler rejects, and it would
    // be re-run on every render besides.
    let trigger!: (message: string, opts?: { autoSend?: boolean; append?: boolean }) => void;
    function Probe() {
      const { triggerChat } = useChatTrigger();
      useEffect(() => { trigger = triggerChat; }, [triggerChat]);
      return null;
    }
    render(
      <MemoryRouter initialEntries={['/']}>
        <ConfirmProvider><ChatHarness socket={socket}>
          <Probe />
          <ChatPanel />
        </ChatHarness></ConfirmProvider>
      </MemoryRouter>,
    );
    return { socket, fire: (m: string, o?: { autoSend?: boolean; append?: boolean }) => act(() => trigger(m, o)) };
  }

  it('opens the panel and fills the composer without sending', () => {
    const { socket, fire } = setupWithTrigger();
    fire('drafted prompt');
    expect(lastComposer().input).toBe('drafted prompt');
    expect(socket.sendPrompt).not.toHaveBeenCalled();
    expect(panelOpen()).toBe(true);
  });

  it('sends immediately when the caller asked for autoSend', () => {
    const { socket, fire } = setupWithTrigger();
    fire('run this now', { autoSend: true });
    expect(socket.sendPrompt).toHaveBeenCalledWith('run this now');
  });

  it('appends beneath a separator rather than destroying what was typed', () => {
    const { fire } = setupWithTrigger();
    openPanel();
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'my own text' } });
    fire('added context', { append: true });
    expect(lastComposer().input).toBe('my own text\n\n---\n\nadded context');
  });

  it('replaces the composer when append was NOT asked for', () => {
    const { fire } = setupWithTrigger();
    openPanel();
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'my own text' } });
    fire('replacement');
    expect(lastComposer().input).toBe('replacement');
  });
});

describe('ChatPanel: a prompt run routed by target (Prompts page split button)', () => {
  /**
   * `target` decides WHERE an autoSend lands: the chat on screen ('current'),
   * the General main chat ('general'), or a new chat in the current project
   * ('new'). The plan itself is lib/prompt-run-target.ts; these prove the panel
   * delivers each plan to the right socket, and publishes what is on screen so
   * the Prompts page can label its button.
   */
  type Fire = (m: string, o?: { autoSend?: boolean; target?: 'current' | 'general' | 'new' }) => void;
  let trigger!: Fire;
  let destinationLabel: string | null = null;
  function Probe() {
    const { triggerChat, destination } = useChatTrigger();
    useEffect(() => { trigger = triggerChat; }, [triggerChat]);
    useEffect(() => { destinationLabel = destination?.label ?? null; }, [destination]);
    return null;
  }
  function tree(socket: ChatSocketValue) {
    return (
      <MemoryRouter initialEntries={['/']}>
        <ConfirmProvider><ChatHarness socket={socket}>
          <Probe />
          <ChatPanel />
        </ChatHarness></ConfirmProvider>
      </MemoryRouter>
    );
  }
  function mount(over: Partial<ChatSocketValue> = {}) {
    const socket = makeChatSocketValue(over);
    const r = render(tree(socket));
    return { socket, rerender: (next: ChatSocketValue) => r.rerender(tree(next)) };
  }
  const run = (text: string, target: 'current' | 'general' | 'new') => act(() => trigger(text, { autoSend: true, target }));

  beforeEach(() => {
    destinationLabel = null;
    toastLog.length = 0;
    nav.projects = [
      projectRow('general', [], 'general'),
      projectRow('fw-work', [{ id: 'ac-1', title: 'Fix login', backend: 'claude-code' }, { id: 'ac-2', title: 'Flake' }]),
    ];
  });

  it('publishes the chat on screen, so the Prompts page can name it', () => {
    mount({ chatTitle: 'Morning notes' });
    expect(destinationLabel).toBe('General / Morning notes');
    act(() => { openChatInPanel('fw-work/ac-1'); });
    expect(destinationLabel).toBe('fw-work / Fix login');
  });

  it('current, on an agent tab: queued into THAT chat, never the General socket', () => {
    const { socket } = mount();
    act(() => { openChatInPanel('fw-work/ac-1'); });
    run('summarise', 'current');
    expect(socket.sendPrompt).not.toHaveBeenCalled();
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-1');
    expect(screen.getByTestId('agent-pending').textContent).toBe('summarise');
  });

  it('general, from an agent tab: switches to the General chat and sends there', () => {
    const { socket } = mount();
    act(() => { openChatInPanel('fw-work/ac-1'); });
    run('summarise', 'general');
    expect(socket.sendPrompt).toHaveBeenCalledWith('summarise');
    expect(screen.queryByTestId('agent-chat-view')).toBeNull();
  });

  it('current, on a terminal tab: refused out loud, nothing sent anywhere', () => {
    const { socket } = mount();
    openPanel();
    openTerminalFromTitle();
    run('summarise', 'current');
    expect(socket.sendPrompt).not.toHaveBeenCalled();
    // On the chat's notice line, not a toast (lib/chat-notice, 2026-11-09).
    expect(screen.getByRole('status', { name: 'Chat notices' }).textContent).toMatch(/terminal/i);
  });

  it('new, on the General tab: the socket opens a new chat and sends into it (never the chat on screen now)', () => {
    // The socket holds the words until the new chat's history lands
    // (useChatSocket#newSessionThenSend); sending now would name chat-1.
    const { socket } = mount({ chatId: 'chat-1' });
    run('summarise', 'new');
    expect(socket.newSessionThenSend).toHaveBeenCalledTimes(1);
    expect(socket.newSessionThenSend).toHaveBeenCalledWith('summarise');
    expect(socket.newSession).not.toHaveBeenCalled();
    expect(socket.sendPrompt).not.toHaveBeenCalled();
  });

  it('new, on the General tab, with the socket down: the words go back into the composer', () => {
    const { socket } = mount({ chatId: 'chat-1', newSessionThenSend: vi.fn(() => false) });
    run('summarise', 'new');
    expect(socket.newSessionThenSend).toHaveBeenCalledWith('summarise');
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe('summarise');
  });

  it('new, on an agent tab: a new chat in the SAME project on the SAME harness, with the prompt queued into it', async () => {
    mount();
    act(() => { openChatInPanel('fw-work/ac-1'); });
    await act(async () => { trigger('summarise', { autoSend: true, target: 'new' }); });
    expect(chatApi.createProjectChat).toHaveBeenCalledWith('fw-work', 'claude-code');
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-made');
    expect(screen.getByTestId('agent-pending').textContent).toBe('summarise');
  });

  it('no target (WorkflowsPage, Quick menu): the General chat, as before', () => {
    const { socket } = mount();
    act(() => { openChatInPanel('fw-work/ac-1'); });
    act(() => trigger('summarise', { autoSend: true }));
    expect(socket.sendPrompt).toHaveBeenCalledWith('summarise');
  });
});

describe('ChatPanel: chat title', () => {
  it('renames on Enter, and only when the text actually changed', () => {
    const socket = setup({ chatTitle: 'Old name' });
    openPanel();
    // The header names the chat; renaming is the kebab's first row (calm D11).
    const rename = () => {
      fireEvent.click(screen.getByRole('button', { name: 'More options' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename chat' }));
    };
    rename();
    const field = screen.getByDisplayValue('Old name');

    fireEvent.keyDown(field, { key: 'Enter' });
    expect(socket.renameChat).not.toHaveBeenCalled();

    rename();
    const again = screen.getByDisplayValue('Old name');
    fireEvent.change(again, { target: { value: 'New name' } });
    fireEvent.keyDown(again, { key: 'Enter' });
    expect(socket.renameChat).toHaveBeenCalledWith('chat-1', 'New name');
  });
});

describe('ChatPanel: transcript', () => {
  it('forwards rewind and streaming state to the list', () => {
    const socket = setup({ messages: [makeMessage()], isStreaming: true, currentStreamText: 'part' });
    openPanel();
    expect(lastMessageList().onRewindToMessage).toBe(socket.rewindToMessage);
    expect(lastMessageList().onForkFromMessage).toBe(socket.forkFromMessage);
    expect(lastMessageList().currentStreamText).toBe('part');
  });
});


/** A project row as GET /api/chat-projects sends it. */
function projectRow(id: string, chats: Array<{ id: string; title?: string; backend?: string; archived?: boolean; messageCount?: number; agent?: string; updatedAt?: string; preview?: string }>, kind: 'general' | 'workspace' = 'workspace') {
  return {
    id, name: id === 'general' ? 'General' : id, directory: `E:/${id}`, kind, terminals: [],
    chats: chats.map((c) => ({
      id: c.id, title: c.title ?? `T-${c.id}`, backend: c.backend ?? 'pi', updatedAt: c.updatedAt ?? '2026-09-27T10:00:00.000Z',
      pinned: false, archived: !!c.archived, preview: c.preview ?? null, parentChatId: null, agent: c.agent ?? null,
      ...(c.messageCount !== undefined ? { messageCount: c.messageCount } : {}),
    })),
  };
}

describe('ChatPanel: the chat-window agent view', () => {
  beforeEach(() => {
    // fw-work's DEFAULT chat is its first non-archived one: ac-1.
    nav.projects = [projectRow('general', [], 'general'), projectRow('fw-work', [{ id: 'old', archived: true }, { id: 'ac-1' }, { id: 'ac-2' }])];
  });

  /** Moves the view the way voice delivery and the header arrows do. */
  function ViewProbe() {
    const { setView, displayedAgentChat, openAgentChats } = useChatView();
    return (
      <>
        <span data-testid="displayed-agent-chat">
          {displayedAgentChat ? `${displayedAgentChat.workspaceId}/${displayedAgentChat.chatId}` : 'none'}
        </span>
        <span data-testid="open-agent-chats">
          {openAgentChats.map((t) => `${t.workspaceId}/${t.chatId}`).join(',')}
        </span>
        <button
          data-testid="go-agent"
          onClick={() => setView({ kind: 'agent', workspaceId: 'fw-work' })}
        />
        <button
          data-testid="go-agent-ac-2"
          onClick={() => setView({ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' })}
        />
        <button data-testid="go-main" onClick={() => setView({ kind: 'main' })} />
      </>
    );
  }

  function setupWithProbe() {
    const socket = makeChatSocketValue();
    render(
      <MemoryRouter initialEntries={['/']}>
        <ConfirmProvider><ChatHarness socket={socket}>
          <ViewProbe />
          <ChatPanel />
        </ChatHarness></ConfirmProvider>
      </MemoryRouter>,
    );
    return socket;
  }

  // The roster host reads this to send a spoken turn to the chat ON SCREEN,
  // not a server-picked default (2026-10-15).
  it('publishes which chat of the agent is on screen, and clears it on main', async () => {
    setupWithProbe();
    expect(screen.getByTestId('displayed-agent-chat').textContent).toBe('none');
    fireEvent.click(screen.getByTestId('go-agent'));
    await waitFor(() => expect(screen.getByTestId('displayed-agent-chat').textContent).toBe('fw-work/ac-1'));
    fireEvent.click(screen.getByTestId('go-main'));
    await waitFor(() => expect(screen.getByTestId('displayed-agent-chat').textContent).toBe('none'));
  });

  // A delivered spoken turn names THE chat it went to (2026-10-29): the window
  // opens that chat, never a re-resolved default.
  it('a view naming a chat opens THAT chat, also over another chat of the same workspace', () => {
    setupWithProbe();
    openPanel();
    fireEvent.click(screen.getByTestId('go-agent'));
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-1');
    fireEvent.click(screen.getByTestId('go-agent-ac-2'));
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-2');
  });

  it('publishes the open agent tabs, and a view naming no chat prefers an OPEN tab of it', async () => {
    setupWithProbe();
    openPanel();
    fireEvent.click(screen.getByTestId('go-agent-ac-2'));
    await waitFor(() => expect(screen.getByTestId('open-agent-chats').textContent).toBe('fw-work/ac-2'));
    fireEvent.click(screen.getByTestId('go-main'));
    expect(screen.queryByTestId('agent-chat-view')).toBeNull();
    // ac-1 is the default rule's pick; ac-2 is open in a tab, so it wins.
    fireEvent.click(screen.getByTestId('go-agent'));
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-2');
  });

  it('KEEPS the whole main surface mounted when the view switches to an agent', () => {
    // ChatPanel is never unmounted -- that is what keeps the terminal's PTY
    // alive -- and a view switch must not become the first thing to break it.
    // The main surface goes `hidden`, exactly like the terminal tab does.
    setupWithProbe();
    openPanel();
    fireEvent.click(screen.getByTestId('go-agent'));

    expect(screen.getByTestId('agent-chat-view').textContent).toBe('fw-work');
    // A spoken address lands in the workspace's DEFAULT chat, so that is the tab.
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-1');
    expect(screen.getByTestId('terminal')).toBeTruthy();
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  it('drops the agent view when the view moves home', () => {
    setupWithProbe();
    openPanel();
    fireEvent.click(screen.getByTestId('go-agent'));
    expect(screen.getByTestId('agent-chat-view')).toBeTruthy();

    fireEvent.click(screen.getByTestId('go-main'));
    expect(screen.queryByTestId('agent-chat-view')).toBeNull();
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  // The owner's case (2026-10-25): talking to an agent on screen while the
  // General Manager, on this always-mounted socket, kept reading replies aloud.
  it('the main chat stops speaking while an agent is displayed, and resumes on main', async () => {
    const socket = setupWithProbe();
    openPanel();
    expect(socket.setTtsAuto).toHaveBeenLastCalledWith(false, 'kokoro', true);

    fireEvent.click(screen.getByTestId('go-agent'));
    await waitFor(() => expect(socket.setTtsAuto).toHaveBeenLastCalledWith(false, 'kokoro', false));
    act(() => { socket.onAgentEndRef.current?.('a reply nobody is looking at', 'msg-off'); });
    expect(speech.speak).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('go-main'));
    await waitFor(() => expect(socket.setTtsAuto).toHaveBeenLastCalledWith(false, 'kokoro', true));
  });

  it('renders NO view switcher in single mode -- absent, never disabled', () => {
    // useVoiceConfig is mocked with no routing section, i.e. single mode.
    setPanelWidth(WIDE_PANEL);
    setup();
    openPanel();
    expect(screen.queryByTestId('chat-view-switcher')).toBeNull();
  });
});

/**
 * CALM D11 (owner-approved chat window set, mock
 * docs/design/mockups/2026-10-27-calm-revisions/chat.html): docked and
 * floating draw ONE header row -- Chats, the title (it opens Open chats), New,
 * the kebab, then Float / Full screen / Close -- with no tab strip and no side
 * rails. Full screen keeps a quiet tab strip. Chats is a column in full screen
 * and, since 2026-10-28, in a docked or floating panel wide enough for it.
 */
describe('ChatPanel: one header row, no side strips (calm D11)', () => {
  beforeEach(() => {
    nav.projects = [
      projectRow('general', [{ id: 'g1', title: 'Plan the week' }], 'general'),
      projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }]),
    ];
  });
  afterEach(() => { nav.savedTabs = undefined; });

  it('docked: no tab strip and no side rails; the window controls sit in the header row', () => {
    setup({ chatId: 'g1', chatTitle: 'Plan the week' });
    openPanel();
    expect(screen.queryByRole('tablist', { name: 'Open chats' })).toBeNull();
    expect(screen.queryByTestId('chat-left-rail')).toBeNull();
    expect(screen.queryByTestId('chat-right-rail')).toBeNull();
    for (const name of ['Float panel', 'Maximize panel', 'Close panel']) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(panelOpen()).toBe(false);
  });

  it('docked: the header names the chat, so there is no second title row', () => {
    setup({ chatId: 'g1', chatTitle: 'Plan the week' });
    openPanel();
    expect(screen.getByRole('button', { name: 'Chats: Plan the week' })).toBeTruthy();
    expect(screen.queryByTitle('Click to rename')).toBeNull();
  });

  // docs/plans/2026-10-27-tts-per-device-spec.md: the header switch is THIS
  // device's speech.autoplay, never the global output.autoplay (the desk PC's).
  it("the kebab's 'Speak replies on this device' writes this device's setting", () => {
    setup({ chatId: 'g1', chatTitle: 'Plan the week' });
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    const row = screen.getByRole('switch', { name: 'Speak replies on this device' });
    expect(row.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(row);
    expect(deviceSpeech.update).toHaveBeenCalledWith({ autoplay: false });
  });

  it('docked: Rename chat lives in the kebab and opens the title editor', () => {
    setup({ chatId: 'g1', chatTitle: 'Plan the week' });
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename chat' }));
    expect((screen.getByRole('textbox', { name: 'Chat title' }) as HTMLInputElement).value).toBe('Plan the week');
  });

  /** The main header's title (the agent view is mocked here, so its own header is absent). */
  const openChatsMenu = () => {
    fireEvent.click(screen.getByRole('button', { name: /^Chats: / }));
    return screen.getByRole('menu', { name: 'Open chats' });
  };

  it('docked: the title opens Open chats -- every chat, a terminal, then switch to a chat', () => {
    nav.savedTabs = { tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-1' }], activeKey: 'main' };
    setup({ chatId: 'g1', chatTitle: 'Plan the week' });
    openPanel();
    fireEvent.click(within(openChatsMenu()).getByRole('menuitem', { name: /All chats/ }));
    expect(screen.getByTestId('chat-left-pane').getAttribute('data-placement')).toBe('overlay');
    fireEvent.click(screen.getByLabelText('Hide chat history'));
    fireEvent.click(within(openChatsMenu()).getByRole('menuitem', { name: 'Open a terminal' }));
    expect(screen.getByRole('button', { name: /^Chats: Terminal/ })).toBeTruthy();
    fireEvent.click(within(openChatsMenu()).getByRole('menuitem', { name: /^fw-work \/ Redesign/ }));
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-1');
  });

  it('docked: Open chats closes a chat and stays open for the next', () => {
    nav.savedTabs = { tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-1' }], activeKey: 'main' };
    setup({ chatId: 'g1', chatTitle: 'Plan the week' });
    openPanel();
    const menu = openChatsMenu();
    fireEvent.click(within(menu).getByLabelText('Close fw-work / Redesign'));
    expect(screen.getByRole('menu', { name: 'Open chats' })).toBeTruthy();
    expect(within(screen.getByRole('menu', { name: 'Open chats' })).queryByRole('menuitem', { name: /^fw-work \/ Redesign/ })).toBeNull();
  });

  // 2026-10-28: a running agent whose chat is not open is one pick away.
  it('docked: Open chats lists a running chat that is not open under Running elsewhere; a pick opens it', () => {
    nav.activity = {
      'fw-work/ac-1': { workspaceId: 'fw-work', chatId: 'ac-1', state: 'running', startedAt: Date.now(), lastAction: null, harness: 'pi', title: null, errorText: null },
    };
    setup({ chatId: 'g1', chatTitle: 'Plan the week' });
    openPanel();
    const running = within(openChatsMenu()).getByRole('group', { name: 'Running elsewhere' });
    fireEvent.click(within(running).getByRole('menuitem', { name: 'fw-work / Redesign, running' }));
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-1');
    // Now open, so it is an open chat under its project, not listed twice.
    expect(within(openChatsMenu()).queryByRole('group', { name: 'Running elsewhere' })).toBeNull();
  });

  // Owner request 2026-10-28: a docked panel wide enough for the navigator AND
  // the chat shows Chats BESIDE it, and it stays open while switching chats.
  it('docked: a wide panel shows Chats BESIDE the chat, and a pick leaves it open', () => {
    setPanelWidth(1400);
    setup({ chatId: 'g1', chatTitle: 'Plan the week' });
    openPanel();
    fireEvent.click(screen.getByLabelText('Show chat history'));
    expect(screen.getByTestId('chat-left-pane').getAttribute('data-placement')).toBe('push');
    fireEvent.click(screen.getByText('Redesign', { selector: 'span' }).closest('[role="button"]') as HTMLElement);
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-1');
    expect(screen.getByTestId('chat-left-pane').getAttribute('data-placement')).toBe('push');
  });

  it('docked: the kebab Width 2/3 widens the panel to two thirds of the window', () => {
    setup({ chatId: 'g1', chatTitle: 'Plan the week' });
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Panel width 2/3' }));
    expect(localStorage.getItem('secretary-panel-width')).toBe(String(Math.round(window.innerWidth * 2 / 3)));
  });

  it('docked: Files is reachable from the kebab (no right rail any more)', () => {
    setup();
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Files/ }));
    expect(screen.getByTestId('chat-right-pane')).toBeTruthy();
  });

  it('full screen: a quiet tab strip with the window controls, Chats as a column, an inline Files button, no rails', () => {
    localStorage.setItem('secretary-panel-mode', 'fullscreen');
    setPanelWidth(1400);
    setup();
    openPanel();
    expect(screen.getByRole('tablist', { name: 'Open chats' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restore panel' })).toBeTruthy();
    expect(screen.queryByTestId('chat-left-rail')).toBeNull();
    expect(screen.queryByTestId('chat-right-rail')).toBeNull();
    // Full screen opens with Chats showing (its saved default), as a column.
    expect(screen.getByTestId('chat-left-pane').getAttribute('data-placement')).toBe('push');
    // Files is an inline header button here (its saved default is open).
    expect(screen.getByRole('button', { name: /^(Show|Hide) files$/ })).toBeTruthy();
  });
});

describe('ChatPanel: three panes, tabs, one mounted agent view (2026-09-27)', () => {
  beforeEach(() => {
    nav.projects = [
      projectRow('general', [{ id: 'g1', title: 'Morning' }, { id: 'g2', title: 'Plan the week' }], 'general'),
      projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }, { id: 'ac-2', title: 'Flake', backend: 'claude-code' }]),
    ];
    // FULL SCREEN, wide: the one mode with a tab strip and BOTH side panes as
    // COLUMNS since calm D11 (docked/floating have no tab strip -- their own
    // tests are "one header row" above), so an open navigator PUSHES the chat and
    // stays open after a pick (an OVERLAID one closes itself to reveal the
    // chat). Panes start closed, as the old docked default did.
    localStorage.setItem('secretary-panel-mode', 'fullscreen');
    nav.savedPanes = { fullscreen: { leftOpen: false, rightOpen: false } };
    setPanelWidth(1400);
  });
  afterEach(() => { nav.savedPanes = undefined; });

  const openTabs = () => within(screen.getByRole('tablist', { name: 'Open chats' })).getAllByRole('tab');

  describe('open tabs are remembered server-side (chat_tabs)', () => {
    afterEach(() => { nav.savedTabs = undefined; });

    it('a fresh window restores the shared set, prunes a chat that is gone, and persists the pruned set', async () => {
      nav.savedTabs = {
        tabs: [
          { kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' },
          { kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-gone' },
        ],
        activeKey: 'agent:fw-work/ac-2',
      };
      const { updateSettings } = await import('../lib/api');
      (updateSettings as ReturnType<typeof vi.fn>).mockClear();
      setup();
      openPanel();
      // Main first (always present), then the restored tab -- the gone one is pruned.
      expect(openTabs()).toHaveLength(2);
      expect(openTabs()[1].textContent).toContain('fw-work / Flake');
      expect(openTabs()[1].getAttribute('aria-selected')).toBe('true');
      const writes = (updateSettings as ReturnType<typeof vi.fn>).mock.calls
        .map((c) => (c[0] as { chat_tabs?: unknown }).chat_tabs).filter(Boolean);
      expect(writes.at(-1)).toEqual({
        tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }],
        activeKey: 'agent:fw-work/ac-2',
      });
    });

    it('the restored tab is marked open in the navigator and listed in the Active group', () => {
      nav.navScope = 'chats';
      nav.savedTabs = { tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }], activeKey: 'main' };
      setup();
      openPanel();
      fireEvent.click(screen.getByLabelText('Show chat history'));
      const active = screen.getByRole('group', { name: 'Active chats' });
      const isRow = (b: HTMLElement) => b.getAttribute('tabindex') === '0';
      expect(within(active).getAllByRole('button', { name: /Flake/ }).filter(isRow)[0].getAttribute('data-open')).toBe('true');
      // Listed in Active AND under its project (findability 2026-11-06: Active
      // copies, never moves); both copies carry the open marker.
      const rows = screen.getAllByRole('button', { name: /Flake/ }).filter(isRow);
      expect(rows).toHaveLength(2);
      for (const r of rows) expect(r.getAttribute('data-open')).toBe('true');
    });
  });

  /** Open the navigator the way a person does: the header's history button. */
  function openNavigator() {
    fireEvent.click(screen.getByLabelText('Show chat history'));
  }
  const row = (title: string) => screen.getByText(title, { selector: 'span' }).closest('[role="button"]') as HTMLElement;

  it('draws no side rails (calm D11), and never renders the retired history panel', () => {
    setup();
    openPanel();
    expect(screen.queryByTestId('chat-left-rail')).toBeNull();
    expect(screen.queryByTestId('chat-right-rail')).toBeNull();
    expect(screen.queryByTestId('chat-left-pane')).toBeNull();
    expect(screen.queryByTestId('history')).toBeNull();
  });

  it('the header history button opens the navigator with every project and chat', () => {
    setup();
    openPanel();
    openNavigator();
    expect(screen.getByTestId('chat-left-pane')).toBeTruthy();
    expect(row('Morning')).toBeTruthy();
    expect(row('Redesign')).toBeTruthy();
  });

  it('the navigator carries the Rooms group, picking a room reaches the rooms host, and its overlay is in the centre column', () => {
    nav.navScope = 'rooms';
    setup();
    openPanel();
    openNavigator();
    const section = screen.getByTestId('rooms-section');
    // The row's own button, not its "..." menu button.
    fireEvent.click(within(section).getByRole('button', { name: /^Is the budget safe?/ }));
    expect(roomsHost.picked).toEqual(['budget']);
    expect(screen.getByTestId('rooms-overlay')).toBeTruthy();
  });

  it('a room row "..." menu opens beside it and its Open item reaches the rooms host', () => {
    nav.navScope = 'rooms';
    setup();
    openPanel();
    openNavigator();
    fireEvent.click(within(screen.getByTestId('rooms-section')).getByRole('button', { name: 'Actions for Is the budget safe?' }));
    const menu = screen.getByRole('menu', { name: 'Actions for Is the budget safe?' });
    const before = roomsHost.picked.length;
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Open' }));
    expect(roomsHost.picked.slice(before)).toEqual(['budget']);
  });

  it('a workspace chat opens as a tab on a view BOUND to that chat', () => {
    setup();
    openPanel();
    openNavigator();
    fireEvent.click(row('Redesign'));
    const view = screen.getByTestId('agent-chat-view');
    expect(view.getAttribute('data-chat')).toBe('ac-1');
    expect(screen.getByRole('tab', { name: /Redesign/ })).toBeTruthy();
  });

  it('mounts ONLY the active tab view: switching chats unmounts the other (no doubled TTS, one mic)', () => {
    setup();
    openPanel();
    openNavigator();
    fireEvent.click(row('Redesign'));
    fireEvent.click(row('Flake'));
    expect(screen.getAllByTestId('agent-chat-view')).toHaveLength(1);
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-2');
    expect(agentViewMounts.map((m) => m.chatId)).toEqual(['ac-1', 'ac-2']);
    // The main surface stays mounted (hidden) throughout.
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  // A General voice turn (docs/plans/2026-11-09-chief-general-routing.md): Chief shares
  // General's socket, so "agent chat" / Hey Phoenix / an unaddressed Hey Jarvis first
  // brings a General chat that is NOT Chief onto the main surface.
  describe('the general intent (a General voice turn)', () => {
    const general = () => {
      nav.projects = [projectRow('general', [
        { id: 'g1', title: 'Morning', updatedAt: '2026-11-08T10:00:00.000Z' },
        { id: 'g2', title: 'Evening', updatedAt: '2026-11-09T10:00:00.000Z' },
        { id: 'gm', title: 'Chief', agent: 'general-manager', updatedAt: '2026-11-09T12:00:00.000Z' },
      ], 'general')];
    };

    it('with Chief on screen: opens the most recent General chat, never Chief', () => {
      general();
      const socket = setup({ chatId: 'gm' });
      act(() => { openGeneralChat(); });
      expect(socket.openChat).toHaveBeenCalledWith('g2');
      expect(socket.newSession).not.toHaveBeenCalled();
    });

    it('with a General chat already on screen: moves nothing', () => {
      general();
      const socket = setup({ chatId: 'g1' });
      act(() => { openGeneralChat(); });
      expect(socket.openChat).not.toHaveBeenCalled();
      expect(socket.newSession).not.toHaveBeenCalled();
    });

    it('a named chat ("agent chat, chat two") is opened even from another General chat', () => {
      general();
      const socket = setup({ chatId: 'g2' });
      act(() => { openGeneralChat('g1'); });
      expect(socket.openChat).toHaveBeenCalledWith('g1');
    });

    it('the General tab carries its voice number, like a project chat tab', () => {
      general();
      setup({ chatId: 'g1' });
      openPanel();
      expect(screen.getByRole('img', { name: 'Voice: chat 2' })).toBeTruthy();
    });

    it('with only Chief chats: makes a new General chat, with no role', () => {
      nav.projects = [projectRow('general', [
        { id: 'gm', title: 'Chief', agent: 'general-manager', updatedAt: '2026-11-09T12:00:00.000Z' },
      ], 'general')];
      const socket = setup({ chatId: 'gm' });
      act(() => { openGeneralChat(); });
      expect(socket.newSession).toHaveBeenCalledTimes(1);
      expect(socket.setAgent).not.toHaveBeenCalled();
    });
  });

  describe('"Ask manager" (the General Manager row of the navigator)', () => {
    beforeEach(() => { nav.navScope = 'chats'; });
    it('opens the most recently updated General Manager chat, and makes nothing', () => {
      nav.projects = [projectRow('general', [
        { id: 'g1', title: 'Morning' },
        { id: 'gm-old', title: 'Old manager', agent: 'general-manager', updatedAt: '2026-09-26T10:00:00.000Z' },
        { id: 'gm-new', title: 'Manager', agent: 'general-manager', updatedAt: '2026-09-27T11:00:00.000Z' },
        { id: 'gm-gone', title: 'Archived manager', agent: 'general-manager', archived: true, updatedAt: '2026-09-28T11:00:00.000Z' },
      ], 'general')];
      const socket = setup({ chatId: 'g1' });
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByRole('button', { name: 'Chief' }));
      expect(socket.openChat).toHaveBeenCalledWith('gm-new');
      expect(socket.newSession).not.toHaveBeenCalled();
      expect(socket.setAgent).not.toHaveBeenCalled();
    });

    it('the manager intent ("Hey Chief") opens the same GM chat the button does', () => {
      nav.projects = [projectRow('general', [
        { id: 'g1', title: 'Morning' },
        { id: 'gm-new', title: 'Manager', agent: 'general-manager', updatedAt: '2026-09-27T11:00:00.000Z' },
      ], 'general')];
      const socket = setup({ chatId: 'g1' });
      act(() => { openManagerChat(); });
      expect(socket.openChat).toHaveBeenCalledWith('gm-new');
      expect(socket.newSession).not.toHaveBeenCalled();
    });

    it("Chief's + offers Pi or Claude Code (no terminal) and makes Chief on the one picked", () => {
      nav.navScope = 'agents'; // Chief's group (and its +) is on the Agents tab, with the other agents
      const socket = setup({ chatId: 'g1' });
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByRole('button', { name: 'New chat in Chief' }));
      expect(screen.queryByRole('menuitem', { name: /Terminal/ })).toBeNull();
      fireEvent.click(screen.getByRole('menuitem', { name: /Claude Code/ }));
      expect(socket.newSession).toHaveBeenCalledWith('claude-code');
      expect(socket.setAgent).toHaveBeenCalledWith('general-manager', { harness: 'claude-code' });
    });

    it('with no General Manager chat: a new chat, then the role with a pin, in that order', () => {
      const socket = setup({ chatId: 'g1' });
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByRole('button', { name: 'Start Chief' }));
      expect(socket.newSession).toHaveBeenCalledTimes(1);
      expect(socket.setAgent).toHaveBeenCalledWith('general-manager', { pin: true });
      const newAt = (socket.newSession as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
      const agentAt = (socket.setAgent as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
      expect(newAt).toBeLessThan(agentAt);
      expect(socket.openChat).not.toHaveBeenCalled();
    });

    it('a second click while the first is still making the chat does nothing; once the GM is listed, a click opens it', () => {
      const socket = makeChatSocketValue({ chatId: 'g1' });
      const tree = () => (
        <MemoryRouter initialEntries={['/']}>
          <ConfirmProvider><ChatHarness socket={socket}><ChatPanel /></ChatHarness></ConfirmProvider>
        </MemoryRouter>
      );
      const r = render(tree());
      openPanel();
      openNavigator();
      const ask = () => fireEvent.click(screen.getByRole('button', { name: /^(Start )?Chief$/ }));
      ask();
      ask(); // chat_list_updated has not arrived yet: the list still shows no GM
      expect(socket.newSession).toHaveBeenCalledTimes(1);
      expect(socket.setAgent).toHaveBeenCalledTimes(1);

      nav.projects = [projectRow('general', [
        { id: 'g1', title: 'Morning' },
        { id: 'gm-1', title: 'Manager', agent: 'general-manager', updatedAt: '2026-09-27T11:00:00.000Z' },
      ], 'general')];
      r.rerender(tree());
      ask();
      expect(socket.openChat).toHaveBeenCalledWith('gm-1');
      expect(socket.newSession).toHaveBeenCalledTimes(1);
    });

    it('a failed attempt (the server answers an error, e.g. no role file) does not leave the button dead: the next click tries again', () => {
      const socket = makeChatSocketValue({ chatId: 'g1' });
      const tree = (s: typeof socket) => (
        <MemoryRouter initialEntries={['/']}>
          <ConfirmProvider><ChatHarness socket={s}><ChatPanel /></ChatHarness></ConfirmProvider>
        </MemoryRouter>
      );
      const r = render(tree(socket));
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByRole('button', { name: 'Start Chief' }));
      expect(socket.setAgent).toHaveBeenCalledTimes(1);
      // `Agent file not found: AGENTS/general-manager.md` arrives as a socket error.
      const failed = { ...socket, errorCount: socket.errorCount + 1 };
      r.rerender(tree(failed));
      fireEvent.click(screen.getByRole('button', { name: 'Start Chief' }));
      expect(socket.newSession).toHaveBeenCalledTimes(2);
      expect(socket.setAgent).toHaveBeenCalledTimes(2);
    });
  });

  it('a General chat re-points the main chat through the main socket', () => {
    const socket = setup({ chatId: 'g1' });
    openPanel();
    openNavigator();
    fireEvent.click(row('Plan the week'));
    expect(socket.openChat).toHaveBeenCalledWith('g2');
    expect(screen.queryByTestId('agent-chat-view')).toBeNull();
  });

  it('closing the active agent tab returns to the main chat; main has no close button', () => {
    setup();
    openPanel();
    openNavigator();
    fireEvent.click(row('Redesign'));
    fireEvent.click(screen.getByLabelText('Close fw-work / Redesign'));
    expect(screen.queryByTestId('agent-chat-view')).toBeNull();
    expect(openTabs()).toHaveLength(1);
    expect(screen.queryByLabelText(/^Close General/)).toBeNull();
  });

  it('Alt+N jumps to open tab N', () => {
    setup();
    openPanel();
    openNavigator();
    fireEvent.click(row('Redesign'));
    fireEvent.keyDown(window, { key: '1', code: 'Digit1', altKey: true });
    expect(screen.queryByTestId('agent-chat-view')).toBeNull();
    fireEvent.keyDown(window, { key: '2', code: 'Digit2', altKey: true });
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-1');
  });

  // Step 3 (2026-11-09): previous / next open chat in the order Alt+N numbers
  // them, wrapping. Ctrl+Tab is the browser's and cannot be caught by a page.
  it('Alt+] and Alt+[ step to the next / previous open chat, wrapping', () => {
    setup();
    openPanel();
    openNavigator();
    fireEvent.click(row('Redesign'));
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-1');
    fireEvent.keyDown(window, { key: ']', code: 'BracketRight', altKey: true });
    expect(screen.queryByTestId('agent-chat-view')).toBeNull(); // wrapped to General
    fireEvent.keyDown(window, { key: ']', code: 'BracketRight', altKey: true });
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-1');
    fireEvent.keyDown(window, { key: '[', code: 'BracketLeft', altKey: true });
    expect(screen.queryByTestId('agent-chat-view')).toBeNull();
  });

  // Review 2026-11-09: a key typed INSIDE a terminal or editor is its own (Alt+N's
  // rule): xterm has already sent ESC [ to the shell before the window sees it.
  it('Alt+] / Alt+[ (and Alt+N) do nothing while a terminal or editor has focus', () => {
    setup();
    openPanel();
    openNavigator();
    fireEvent.click(row('Redesign'));
    const term = document.createElement('div');
    term.className = 'xterm';
    const input = document.createElement('textarea');
    term.appendChild(input);
    document.body.appendChild(term);
    input.focus();
    try {
      fireEvent.keyDown(window, { key: ']', code: 'BracketRight', altKey: true });
      fireEvent.keyDown(window, { key: '1', code: 'Digit1', altKey: true });
      expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-1');
    } finally {
      term.remove();
    }
  });

  // Review: a held key repeats ~30x a second, and every step writes chat_tabs.
  it('a held Alt+] steps once, not once per key repeat', () => {
    setup();
    openPanel();
    openNavigator();
    fireEvent.click(row('Redesign'));
    fireEvent.keyDown(window, { key: ']', code: 'BracketRight', altKey: true });
    fireEvent.keyDown(window, { key: ']', code: 'BracketRight', altKey: true, repeat: true });
    expect(screen.queryByTestId('agent-chat-view')).toBeNull(); // one step: General, not back to ac-1
  });

  it('a tab picked in the STRIP reveals its row in the left pane; a pick IN the pane does not scroll it', () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
    try {
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(row('Redesign'));
      const navScrolls = () => scrolled.filter((el) => el.hasAttribute('data-chat-key'));
      expect(navScrolls()).toHaveLength(0);
      fireEvent.keyDown(window, { key: '1', code: 'Digit1', altKey: true });
      fireEvent.keyDown(window, { key: '2', code: 'Digit2', altKey: true });
      expect(navScrolls().map((el) => el.textContent)).toEqual([expect.stringContaining('Redesign')]);
      // The strip reveals the row in the chat's PROJECT, where it always is
      // (findability 2026-11-06), never its copy in the Active group.
      expect(navScrolls()[0].closest('[data-nav-place="project"]')).not.toBeNull();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  describe('Ctrl+K picks (openChatInPanel / openProjectInPanel, 2026-10-01)', () => {
    it('a workspace chat opens the closed panel on that chat, exactly as its row does', () => {
      setup();
      expect(panelOpen()).toBe(false);
      act(() => { openChatInPanel('fw-work/ac-2'); });
      expect(panelOpen()).toBe(true);
      expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-2');
      expect(screen.getByRole('tab', { name: /Flake/ }).getAttribute('aria-selected')).toBe('true');
    });

    it('a General chat re-points the main chat through the main socket', () => {
      const socket = setup({ chatId: 'g1' });
      act(() => { openChatInPanel('general/g2'); });
      expect(socket.openChat).toHaveBeenCalledWith('g2');
      expect(screen.queryByTestId('agent-chat-view')).toBeNull();
    });

    it('reveals the picked chat in an open navigator', () => {
      const scrolled: Element[] = [];
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
      try {
        setup();
        openPanel();
        openNavigator();
        act(() => { openChatInPanel('fw-work/ac-2'); });
        const navScrolls = scrolled.filter((el) => el.hasAttribute('data-chat-key'));
        expect(navScrolls.map((el) => el.getAttribute('data-chat-key'))).toEqual(['fw-work/ac-2']);
      } finally {
        Element.prototype.scrollIntoView = original;
      }
    });

    it('a project opens the panel with the navigator on that project', () => {
      setup();
      act(() => { openProjectInPanel('fw-work'); });
      expect(panelOpen()).toBe(true);
      expect(screen.getByTestId('chat-left-pane')).toBeTruthy();
      expect(row('Redesign')).toBeTruthy();
    });
  });

  // Step 2 (2026-11-09): a chat address in Chief's notices is a chip
  // (lib/chat-links); a tap opens that chat BESIDE the one holding the link
  // where the split view is available, else in its place with a way back.
  describe('a chat link (openChatFromLink)', () => {
    const backButton = (name: RegExp) => screen.queryByRole('button', { name });
    const shownAgent = () => screen.queryByTestId('agent-chat-view')?.getAttribute('data-chat') ?? null;
    const visiblePanes = () => Array.from(document.querySelectorAll<HTMLElement>('[data-split-pane]'))
      .filter((el) => !el.className.split(' ').includes('hidden'));

    it('full screen: opens the chat BESIDE the one holding the link, and offers no "Back"', () => {
      setup();
      act(() => { openChatInPanel('fw-work/ac-1'); });
      act(() => { openChatFromLink('fw-work/ac-2', true); });
      expect(visiblePanes()).toHaveLength(2);
      expect(document.querySelector('[data-testid="agent-chat-view"][data-chat="ac-1"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="agent-chat-view"][data-chat="ac-2"]')).not.toBeNull();
      expect(backButton(/^Back to/)).toBeNull();
    });

    it('docked: opens the chat in place and offers "Back to <the chat it came from>"', () => {
      localStorage.setItem('secretary-panel-mode', 'docked');
      setup();
      act(() => { openChatInPanel('fw-work/ac-1'); });
      act(() => { openChatFromLink('fw-work/ac-2', true); });
      expect(shownAgent()).toBe('ac-2');
      const back = backButton(/^Back to Redesign$/);
      expect(back).not.toBeNull();
      fireEvent.click(back!);
      expect(shownAgent()).toBe('ac-1');
      expect(backButton(/^Back to/)).toBeNull();
    });

    it('docked: from a Chief chat the way back is named "Back to Chief"', () => {
      nav.projects = [
        projectRow('general', [{ id: 'gm1', title: 'Manager today', agent: 'general-manager' }], 'general'),
        projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }, { id: 'ac-2', title: 'Flake' }]),
      ];
      localStorage.setItem('secretary-panel-mode', 'docked');
      setup({ chatId: 'gm1' });
      openPanel();
      act(() => { openChatFromLink('fw-work/ac-2', true); });
      expect(shownAgent()).toBe('ac-2');
      fireEvent.click(backButton(/^Back to Chief$/)!);
      expect(shownAgent()).toBeNull();
    });

    // Found by test/manual/chat-links-walk.mjs: a General -> General pick switches
    // the main socket ASYNCHRONOUSLY, so the chat holding the link is still on
    // screen for a render or more; the way back must survive that, then show.
    it('docked: Chief to a General chat (an async switch) still offers "Back to Chief"', () => {
      nav.projects = [
        projectRow('general', [{ id: 'gm1', title: 'Manager today', agent: 'general-manager' }, { id: 'g2', title: 'Taxes' }], 'general'),
        projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }]),
      ];
      localStorage.setItem('secretary-panel-mode', 'docked');
      const tree = (s: ChatSocketValue) => (
        <MemoryRouter initialEntries={['/']}>
          <ConfirmProvider><ChatHarness socket={s}><ChatPanel /></ChatHarness></ConfirmProvider>
        </MemoryRouter>
      );
      let socket = makeChatSocketValue({ chatId: 'gm1' });
      const r = render(tree(socket));
      openPanel();
      act(() => { openChatFromLink('general/g2', true); });
      expect(socket.openChat).toHaveBeenCalledWith('g2');
      // The socket has not switched yet: nothing to go back FROM, so no row yet.
      expect(backButton(/^Back to/)).toBeNull();
      // The switch lands.
      socket = makeChatSocketValue({ chatId: 'g2' });
      r.rerender(tree(socket));
      const back = backButton(/^Back to Chief$/);
      expect(back).not.toBeNull();
      fireEvent.click(back!);
      expect(socket.openChat).toHaveBeenCalledWith('gm1');
    });

    it('a pick that never lands never surfaces a stray "Back to" on a later, unrelated open', () => {
      nav.projects = [
        projectRow('general', [{ id: 'gm1', title: 'Manager today', agent: 'general-manager' }, { id: 'g2', title: 'Taxes' }], 'general'),
        projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }]),
      ];
      localStorage.setItem('secretary-panel-mode', 'docked');
      setup({ chatId: 'gm1' });
      openPanel();
      act(() => { openChatFromLink('general/g2', true); }); // the socket never switches to g2
      act(() => { openChatInPanel('fw-work/ac-1'); });
      expect(shownAgent()).toBe('ac-1');
      expect(backButton(/^Back to/)).toBeNull();
    });

    it('full screen, split open: a link from the PASSIVE pane opens in the focused pane; both stay, no "Back"', () => {
      nav.savedTabs = { tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-1' }], activeKey: 'agent:fw-work/ac-1', split: { open: true, otherKey: 'main', side: 'right' } };
      setup({ chatId: 'g1' });
      openPanel();
      expect(visiblePanes()).toHaveLength(2);
      act(() => { openChatFromLink('fw-work/ac-2', false); });
      expect(visiblePanes()).toHaveLength(2);
      expect(document.querySelector('[data-testid="agent-chat-view"][data-chat="ac-2"]')).not.toBeNull();
      expect(screen.getByTestId('composer-input')).toBeTruthy(); // General (the passive pane) is still drawn
      expect(backButton(/^Back to/)).toBeNull();
      nav.savedTabs = undefined;
    });

    it('the way back can be dismissed', () => {
      localStorage.setItem('secretary-panel-mode', 'docked');
      setup();
      act(() => { openChatInPanel('fw-work/ac-1'); });
      act(() => { openChatFromLink('fw-work/ac-2', true); });
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss back link' }));
      expect(backButton(/^Back to/)).toBeNull();
      expect(shownAgent()).toBe('ac-2');
    });

    it('a chat that is gone says so on the chat notice line', () => {
      setup();
      openPanel();
      act(() => { openChatFromLink('fw-work/zzz', true); });
      expect(screen.getByRole('status', { name: 'Chat notices' }).textContent).toContain('That chat is no longer in the list');
    });
  });

  it('a chat made FROM an open one (chat_created) opens as its own tab', () => {
    setup();
    openPanel();
    openNavigator();
    fireEvent.click(row('Redesign'));
    fireEvent.click(screen.getByTestId('agent-created'));
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-new');
    expect(openTabs()).toHaveLength(3);
    expect(nav.refresh).toHaveBeenCalled();
  });

  // Chat UX plan E: a harness switch on a USED chat continues it in a new chat; say so.
  // On the chat's own notice line since 2026-11-09, never a toast: the toast
  // region covered the chat header on a phone.
  const noticeLine = () => screen.getByRole('status', { name: 'Chat notices' }).textContent ?? '';
  it('a workspace chat CONTINUED on another harness opens as its tab and says where it came from on the chat notice line', () => {
    toastLog.length = 0;
    setup();
    openPanel();
    openNavigator();
    fireEvent.click(row('Redesign'));
    fireEvent.click(screen.getByTestId('agent-continued'));
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-new');
    expect(noticeLine()).toContain('Continued on Claude Code from "Redesign"');
    expect(toastLog).toHaveLength(0);
  });

  it('a General chat CONTINUED on another harness (continuedFrom) says "Continued on <Harness> from <title>" on the notice line', () => {
    toastLog.length = 0;
    const socket = setup();
    openPanel();
    act(() => { socket.onContinuedFromRef.current?.({ chatId: 'chat-1', title: 'Trip plan' }, 'pi'); });
    expect(noticeLine()).toContain('Continued on Pi from "Trip plan"');
    act(() => { socket.onContinuedFromRef.current?.({ chatId: 'chat-1', title: null }, 'claude-code'); });
    expect(noticeLine()).toContain('Continued on Claude Code from the previous chat');
    expect(toastLog).toHaveLength(0);
  });

  // A refused attachment in the panel's own composer is a notice about this
  // chat: it must reach the line, not a toast over the chat header.
  it("the panel's own attachment refusals go to the chat notice line", () => {
    attachNoticeOnLine.length = 0;
    setup();
    expect(attachNoticeOnLine.length).toBeGreaterThan(0);
    expect(attachNoticeOnLine.every(Boolean)).toBe(true);
  });

  // The voice send's "Sent to X - Undo" is posted from Layout, outside the panel
  // (lib/chat-notice#showChatNotice); the panel draws it under the chat.
  it('a chat notice posted from outside the panel shows on its line with its action', () => {
    toastLog.length = 0;
    setup();
    openPanel();
    const undo = vi.fn();
    act(() => { showChatNotice('info', 'Sent to Anita', 0, { label: 'Undo', onClick: undo }); });
    expect(noticeLine()).toContain('Sent to Anita');
    // Outside the panes: the phone navigator sheet (absolute inset-0 over the
    // panes) and a desktop overlay pane would otherwise cover it.
    expect(screen.getByTestId('chat-panes').contains(screen.getByRole('status', { name: 'Chat notices' }))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status', { name: 'Chat notices' })).toBeNull();
    expect(toastLog).toHaveLength(0);
  });

  it('the terminal tab shows a terminal surface, still mounted behind the chat', () => {
    setup();
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    expect(screen.getByRole('tab', { name: /^>_\s*General \/\s*Terminal/ })).toBeTruthy();
    fireEvent.keyDown(window, { key: '1', code: 'Digit1', altKey: true });
    expect(screen.getByTestId('terminal')).toBeTruthy();
    expect(localStorage.getItem('secretary-chat-panel-tab')).toBe('chat');
  });

  describe('row actions: the history panel actions, each with a home', () => {
    it('General: rename / pin / archive / delete go through the main socket', async () => {
      const socket = setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByLabelText('More options for Morning'));
      fireEvent.click(screen.getByRole('menuitem', { name: /Pin/ }));
      expect(socket.pinChat).toHaveBeenCalledWith('g1', true);

      fireEvent.click(screen.getByLabelText('More options for Morning'));
      fireEvent.click(screen.getByRole('menuitem', { name: /Archive/ }));
      expect(socket.archiveChat).toHaveBeenCalledWith('g1', true);

      fireEvent.click(screen.getByLabelText('More options for Morning'));
      fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
      const field = screen.getByLabelText('New chat title');
      fireEvent.change(field, { target: { value: 'Mornings' } });
      fireEvent.keyDown(field, { key: 'Enter' });
      expect(socket.renameChat).toHaveBeenCalledWith('g1', 'Mornings');

      fireEvent.click(screen.getByLabelText('More options for Morning'));
      fireEvent.click(screen.getByRole('menuitem', { name: /^Delete$/ }));
      expect(socket.deleteChat).not.toHaveBeenCalled();
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /Confirm delete/ })); });
      expect(socket.deleteChat).toHaveBeenCalledWith('g1');
    });

    it('workspace: over REST, and deleting an open chat closes its tab first', async () => {
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(row('Redesign'));
      // Now open in a tab, the chat is listed twice: in the Active group (first)
      // and in its project group. Both rows carry the same menu.
      fireEvent.click(screen.getAllByLabelText('More options for Redesign')[0]);
      fireEvent.click(screen.getByRole('menuitem', { name: /Pin/ }));
      expect(chatApi.updateProjectChat).toHaveBeenCalledWith('fw-work', 'ac-1', { pinned: true });

      fireEvent.click(screen.getAllByLabelText('More options for Redesign')[0]);
      fireEvent.click(screen.getByRole('menuitem', { name: /^Delete$/ }));
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /Confirm delete/ })); });
      expect(chatApi.deleteProjectChat).toHaveBeenCalledWith('fw-work', 'ac-1');
      expect(screen.queryByTestId('agent-chat-view')).toBeNull();
    });

    it('bulk delete: each checked chat goes down its own path (General socket, workspace REST)', async () => {
      const socket = setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));
      fireEvent.click(screen.getAllByRole('checkbox', { name: /Morning/ })[0]);
      fireEvent.click(screen.getAllByRole('checkbox', { name: /Redesign/ })[0]);
      fireEvent.click(screen.getByRole('button', { name: 'Delete 2' }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' })); });
      expect(socket.deleteChat).toHaveBeenCalledWith('g1');
      expect(chatApi.deleteProjectChat).toHaveBeenCalledWith('fw-work', 'ac-1');
    });

    it('the archived view is reachable from the footer, and offers Unarchive', () => {
      nav.projects = [projectRow('general', [{ id: 'g9', title: 'Old news', archived: true }], 'general')];
      const socket = setup();
      openPanel();
      openNavigator();
      expect(screen.queryByText('Old news')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /Archived 1/ }));
      fireEvent.click(screen.getByLabelText('More options for Old news'));
      fireEvent.click(screen.getByRole('menuitem', { name: /Unarchive/ }));
      expect(socket.archiveChat).toHaveBeenCalledWith('g9', false);
    });
  });

  describe('discard this chat and start new', () => {
    const discardItem = () => screen.queryByRole('menuitem', { name: /Discard this chat and start new/ });

    it('General: a new chat FIRST, then the old one deleted, on the same socket', async () => {
      nav.projects = [
        projectRow('general', [{ id: 'chat-1', title: 'Fix login bug', messageCount: 4 }], 'general'),
        projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }]),
      ];
      const socket = setup({ backend: 'pi' });
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByLabelText('New chat in General'));
      fireEvent.click(discardItem()!);
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Confirm: discard "Fix login bug"' })); });
      expect(socket.newSession).toHaveBeenCalledTimes(1);
      expect(socket.deleteChat).toHaveBeenCalledWith('chat-1');
      expect((socket.newSession as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0])
        .toBeLessThan((socket.deleteChat as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]);
    });

    it('a project chat: the new chat is created on the same engine, THEN the old one is deleted', async () => {
      nav.projects = [
        projectRow('general', [], 'general'),
        projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign', backend: 'claude-code', messageCount: 2 }]),
      ];
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(row('Redesign'));
      fireEvent.click(screen.getByLabelText('New chat in fw-work'));
      fireEvent.click(discardItem()!);
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Confirm: discard "Redesign"' })); });
      expect(chatApi.createProjectChat).toHaveBeenCalledWith('fw-work', 'claude-code');
      expect(chatApi.deleteProjectChat).toHaveBeenCalledWith('fw-work', 'ac-1');
      expect(chatApi.createProjectChat.mock.invocationCallOrder[0])
        .toBeLessThan(chatApi.deleteProjectChat.mock.invocationCallOrder[0]);
      expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-made');
    });

    it('if the new chat cannot be created, nothing is deleted', async () => {
      nav.projects = [
        projectRow('general', [], 'general'),
        projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign', messageCount: 2 }]),
      ];
      chatApi.createProjectChat.mockRejectedValueOnce(new Error('disk full'));
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(row('Redesign'));
      fireEvent.click(screen.getByLabelText('New chat in fw-work'));
      fireEvent.click(discardItem()!);
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Confirm: discard "Redesign"' })); });
      expect(chatApi.deleteProjectChat).not.toHaveBeenCalled();
    });

    it('is not offered for an empty chat, nor from another project\'s menu', () => {
      nav.projects = [
        projectRow('general', [{ id: 'chat-1', title: 'Blank', messageCount: 0 }], 'general'),
        projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign', messageCount: 3 }]),
      ];
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByLabelText('New chat in General'));
      expect(discardItem()).toBeNull();
      fireEvent.keyDown(window, { key: 'Escape' });
      fireEvent.click(screen.getByLabelText('New chat in fw-work'));
      expect(discardItem()).toBeNull();
    });

    it('is disabled while the chat is replying', () => {
      nav.projects = [projectRow('general', [{ id: 'chat-1', title: 'Fix login bug', messageCount: 4 }], 'general')];
      nav.activity = {
        'general/chat-1': { workspaceId: 'general', chatId: 'chat-1', state: 'running', startedAt: Date.now(), lastAction: null, harness: 'pi', title: null, errorText: null },
      };
      const socket = setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByLabelText('New chat in General'));
      expect(discardItem()!.hasAttribute('disabled')).toBe(true);
      fireEvent.click(discardItem()!);
      expect(socket.deleteChat).not.toHaveBeenCalled();
    });
  });

  describe('the header\'s New offers to discard the previous chat (an inline line, never a toast)', () => {
    // It was a toast pinned under the app header, which covered the chat header
    // (switcher, menu) for 7s + 6s whenever the panel was full width (2026-11-08).
    // Now a line under the chat offers it, and the delete waits until the new
    // chat gets its first message or another chat is opened.
    const offerLine = () => screen.queryByRole('status', { name: 'Previous chat' });
    const noDiscardToast = () => expect(toastLog.some((a) => /new chat|discard/i.test(String(a[1])))).toBe(false);
    function mountPanel(over: Partial<ChatSocketValue> = {}) {
      const tree = (s: ChatSocketValue) => (
        <MemoryRouter initialEntries={['/']}>
          <ConfirmProvider><ChatHarness socket={s}><ChatPanel /></ChatHarness></ConfirmProvider>
        </MemoryRouter>
      );
      let socket = makeChatSocketValue(over);
      const r = render(tree(socket));
      return {
        get socket() { return socket; },
        update(next: Partial<ChatSocketValue>) { socket = makeChatSocketValue(next); r.rerender(tree(socket)); },
      };
    }
    const general = (...chats: Array<{ id: string; title: string; messageCount: number; preview?: string }>) => {
      nav.projects = [projectRow('general', chats, 'general')];
    };
    const old = { id: 'chat-1', title: 'Fix login bug', messageCount: 4 };
    /** New on chat-1, then the server opens the empty chat-2. */
    function newFromChat1() {
      general(old);
      const m = mountPanel({ chatId: 'chat-1' });
      openPanel();
      fireEvent.click(screen.getByLabelText('New chat'));
      general(old, { id: 'chat-2', title: 'New chat', messageCount: 0 });
      m.update({ chatId: 'chat-2' });
      return m;
    }
    const discardIt = () => fireEvent.click(within(offerLine()!).getByRole('button', { name: 'Discard it' }));
    beforeEach(() => { toastLog.length = 0; vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('General: New keeps the old chat and offers Discard in a line, with no toast', () => {
      general(old);
      const m = mountPanel({ chatId: 'chat-1' });
      openPanel();
      fireEvent.click(screen.getByLabelText('New chat'));
      // The window's OWN New asks the server to keep a GM role (server applies it only
      // when the chat on screen is a General Manager); the navigator "+" never does.
      expect(m.socket.newSession).toHaveBeenCalledWith(undefined, { keepRole: true });
      // Shown only once the new chat is on screen, so a New that fails shows nothing.
      expect(offerLine()).toBeNull();
      general(old, { id: 'chat-2', title: 'New chat', messageCount: 0 });
      m.update({ chatId: 'chat-2' });
      noDiscardToast();
      expect(offerLine()!.textContent).toMatch(/Fix login bug/);
      expect(m.socket.deleteChat).not.toHaveBeenCalled();
    });

    it('a discard hides the row and waits, with no timer, until the new chat gets its first message', () => {
      const m = newFromChat1();
      discardIt();
      openNavigator();
      expect(screen.queryByText('Fix login bug')).toBeNull();
      expect(within(offerLine()!).getByRole('button', { name: 'Undo' })).toBeTruthy();
      act(() => { vi.advanceTimersByTime(60_000); });
      expect(m.socket.deleteChat).not.toHaveBeenCalled();
      general(old, { id: 'chat-2', title: 'New chat', messageCount: 1, preview: 'hello' });
      m.update({ chatId: 'chat-2' });
      expect(m.socket.deleteChat).toHaveBeenCalledWith('chat-1');
      expect(offerLine()).toBeNull();
      noDiscardToast();
    });

    it('a General Manager New: the new chat opens holding its role message, and the line stays until a real message', () => {
      // The GM's New keeps the role, stored as a system message, so the new chat's
      // messageCount goes 0 -> 1 before anything is sent (chat-store counts every
      // message; the row is listed before the role lands). Reading a count as "first
      // message" closed the line at once (owner's phone, 2026-11-08); a first USER
      // message (`preview`) is the signal.
      general(old);
      const m = mountPanel({ chatId: 'chat-1' });
      openPanel();
      fireEvent.click(screen.getByLabelText('New chat'));
      general(old, { id: 'chat-2', title: 'New chat', messageCount: 0 });
      m.update({ chatId: 'chat-2' });
      general(old, { id: 'chat-2', title: 'New chat', messageCount: 1 });
      m.update({ chatId: 'chat-2' });
      expect(offerLine()).not.toBeNull();
      discardIt();
      m.update({ chatId: 'chat-2' });
      expect(m.socket.deleteChat).not.toHaveBeenCalled();
      general(old, { id: 'chat-2', title: 'New chat', messageCount: 2, preview: 'hello' });
      m.update({ chatId: 'chat-2' });
      expect(m.socket.deleteChat).toHaveBeenCalledWith('chat-1');
    });

    it('a discard is carried out when another chat is opened instead', () => {
      const m = newFromChat1();
      discardIt();
      general(old, { id: 'chat-2', title: 'New chat', messageCount: 0 }, { id: 'chat-3', title: 'Other', messageCount: 2 });
      m.update({ chatId: 'chat-3' });
      expect(m.socket.deleteChat).toHaveBeenCalledWith('chat-1');
      expect(offerLine()).toBeNull();
    });

    it('Undo puts the row back, drops the line, and nothing is deleted later', () => {
      const m = newFromChat1();
      discardIt();
      fireEvent.click(within(offerLine()!).getByRole('button', { name: 'Undo' }));
      expect(offerLine()).toBeNull();
      general(old, { id: 'chat-2', title: 'New chat', messageCount: 1, preview: 'hello' });
      m.update({ chatId: 'chat-2' });
      expect(m.socket.deleteChat).not.toHaveBeenCalled();
      openNavigator();
      expect(screen.getAllByText('Fix login bug', { selector: 'span' }).length).toBeGreaterThan(0);
    });

    it('Keep previous chat drops the line and deletes nothing', () => {
      const m = newFromChat1();
      fireEvent.click(within(offerLine()!).getByRole('button', { name: 'Keep previous chat' }));
      expect(offerLine()).toBeNull();
      general(old, { id: 'chat-2', title: 'New chat', messageCount: 1, preview: 'hello' });
      m.update({ chatId: 'chat-2' });
      expect(m.socket.deleteChat).not.toHaveBeenCalled();
    });

    it('offers nothing for an empty chat, nor for one still replying', () => {
      general({ id: 'chat-1', title: 'Blank', messageCount: 0 });
      mountPanel({ chatId: 'chat-1' });
      openPanel();
      fireEvent.click(screen.getByLabelText('New chat'));
      expect(offerLine()).toBeNull();
      cleanup();
      general({ id: 'chat-1', title: 'Busy', messageCount: 3 });
      nav.activity = {
        'general/chat-1': { workspaceId: 'general', chatId: 'chat-1', state: 'running', startedAt: Date.now(), lastAction: null, harness: 'pi', title: null, errorText: null },
      };
      mountPanel({ chatId: 'chat-1' });
      openPanel();
      fireEvent.click(screen.getByLabelText('New chat'));
      expect(offerLine()).toBeNull();
    });

    it('a project chat: the server opens the new chat at once; Discard waits for its first message, then deletes over REST', () => {
      const work = (...chats: Array<{ id: string; title: string; messageCount: number; preview?: string }>) => {
        nav.projects = [projectRow('general', [], 'general'), projectRow('fw-work', chats)];
      };
      const redesign = { id: 'ac-1', title: 'Redesign', messageCount: 2 };
      work(redesign);
      const m = mountPanel();
      openPanel();
      openNavigator();
      fireEvent.click(row('Redesign'));
      fireEvent.click(screen.getByTestId('agent-new'));
      expect(offerLine()).toBeNull();
      // The server's `reset` answers chat_created straight away (routes/realtime/workspace-agent.js),
      // so the new chat is on screen before anything is sent.
      work(redesign, { id: 'ac-new', title: 'Agent chat', messageCount: 0 });
      fireEvent.click(screen.getByTestId('agent-created'));
      expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-new');
      noDiscardToast();
      discardIt();
      act(() => { vi.advanceTimersByTime(60_000); });
      expect(chatApi.deleteProjectChat).not.toHaveBeenCalled();
      work(redesign, { id: 'ac-new', title: 'Agent chat', messageCount: 1, preview: 'hello' });
      m.update({});
      expect(chatApi.deleteProjectChat).toHaveBeenCalledWith('fw-work', 'ac-1');
      expect(offerLine()).toBeNull();
    });

    it('a New that fails offers nothing, even when another existing chat is opened next', () => {
      general(old, { id: 'chat-3', title: 'Other', messageCount: 2 });
      const m = mountPanel({ chatId: 'chat-1' });
      openPanel();
      fireEvent.click(screen.getByLabelText('New chat'));
      expect(offerLine()).toBeNull();
      m.update({ chatId: 'chat-3' });
      expect(offerLine()).toBeNull();
      expect(m.socket.deleteChat).not.toHaveBeenCalled();
    });

    it('the chat id passing through null on the way to the new chat changes nothing', () => {
      general(old);
      const m = mountPanel({ chatId: 'chat-1' });
      openPanel();
      fireEvent.click(screen.getByLabelText('New chat'));
      m.update({ chatId: null });
      expect(offerLine()).toBeNull();
      general(old, { id: 'chat-2', title: 'New chat', messageCount: 0 });
      m.update({ chatId: 'chat-2' });
      expect(within(offerLine()!).getByRole('button', { name: 'Discard it' })).toBeTruthy();
    });

    it('opening the discarded chat again keeps it: the line ends and nothing is deleted', () => {
      const m = newFromChat1();
      discardIt();
      m.update({ chatId: 'chat-1' });
      expect(offerLine()).toBeNull();
      general(old, { id: 'chat-2', title: 'New chat', messageCount: 1, preview: 'hello' });
      m.update({ chatId: 'chat-2' });
      expect(m.socket.deleteChat).not.toHaveBeenCalled();
      openNavigator();
      expect(screen.getAllByText('Fix login bug', { selector: 'span' }).length).toBeGreaterThan(0);
    });

    it('a second New carries out a standing discard', () => {
      const m = newFromChat1();
      discardIt();
      fireEvent.click(screen.getByLabelText('New chat'));
      expect(m.socket.deleteChat).toHaveBeenCalledWith('chat-1');
    });
  });

  describe('terminals in the Active group: a LIVE terminal is open', () => {
    const isRow = (b: HTMLElement) => b.getAttribute('tabindex') === '0';
    const idle = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null };
    beforeEach(() => {
      nav.projects = [
        { ...projectRow('general', [{ id: 'g1', title: 'Morning' }], 'general'), terminals: [{ id: 't-live', name: 'T1', alive: true, color: null, activity: idle }] },
        { ...projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }]), terminals: [{ id: 't-old', name: 'T9', alive: false, color: null, activity: { ...idle, status: 'stopped' } }] },
      ];
    });

    it('lists a live terminal in the Active group, marked open; never a stopped one', () => {
      nav.navScope = 'chats';
      setup();
      openPanel();
      openNavigator();
      const active = screen.getByRole('group', { name: 'Active chats' });
      const live = within(active).getAllByRole('button', { name: /T1/ }).filter(isRow);
      expect(live).toHaveLength(1);
      expect(live[0].getAttribute('data-open')).toBe('true');
      expect(within(active).queryAllByRole('button', { name: /T9/ }).filter(isRow)).toHaveLength(0);
    });

    it('the selected row is the terminal ON SCREEN, as the surface reports it', () => {
      nav.navScope = 'chats';
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
      act(() => lastTerminal().onFocusedTerminalChange?.('t-live'));
      const rows = screen.getAllByRole('button', { name: /T1/ }).filter(isRow);
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(r.getAttribute('aria-current')).toBe('true');
    });

    it('closing the terminal tab and reopening it still selects the terminal on screen', () => {
      nav.navScope = 'chats';
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
      act(() => lastTerminal().onFocusedTerminalChange?.('t-live'));
      // The tab is titled by the terminal it now names.
      fireEvent.click(screen.getByRole('button', { name: 'Close General / T1' }));
      // The surface stays mounted and keeps showing t-live; reopening must name it.
      fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
      const rows = screen.getAllByRole('button', { name: /T1/ }).filter(isRow);
      for (const r of rows) expect(r.getAttribute('aria-current')).toBe('true');
    });

    it('a terminal row of another project shows the terminals of THAT project and focuses its terminal', () => {
      setup();
      openPanel();
      openNavigator();
      expect(lastTerminal().workspaceId).toBeNull();
      fireEvent.click(screen.getAllByRole('button', { name: /T9/ }).filter(isRow)[0]);
      expect(screen.getByRole('tab', { name: /^>_\s*fw-work \/\s*T9/, selected: true })).toBeTruthy();
      expect(terminalOf('fw-work')?.focusTerminalId).toBe('t-old');
      expect(terminalOf('fw-work')?.isVisible).toBe(true);
      // General's surface stays mounted, hidden: its shells keep their views.
      expect(terminalOf(null)?.isVisible).toBe(false);
    });

    it('ONE TAB PER TERMINAL: two terminals of two projects are two tabs, and the strip jumps between them', () => {
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getAllByRole('button', { name: /T1/ }).filter(isRow)[0]);
      fireEvent.click(screen.getAllByRole('button', { name: /T9/ }).filter(isRow)[0]);
      expect(screen.getByRole('tab', { name: /^>_\s*General \/\s*T1/ })).toBeTruthy();
      expect(screen.getByRole('tab', { name: /^>_\s*fw-work \/\s*T9/, selected: true })).toBeTruthy();
      // Only the active tab's surface is shown, and only it gets the voice socket.
      expect(terminalOf('fw-work')?.isVisible).toBe(true);
      expect(terminalOf('fw-work')?.serverStt).toBeDefined();
      expect(terminalOf(null)?.isVisible).toBe(false);
      expect(terminalOf(null)?.serverStt).toBeUndefined();
      fireEvent.click(screen.getByRole('tab', { name: /^>_\s*General \/\s*T1/ }));
      expect(terminalOf(null)?.isVisible).toBe(true);
      expect(terminalOf(null)?.focusTerminalId).toBe('t-live');
      expect(terminalOf(null)?.serverStt).toBeDefined();
      expect(terminalOf('fw-work')?.isVisible).toBe(false);
      expect(terminalOf('fw-work')?.serverStt).toBeUndefined();
    });

    it("a terminal picked ON the shown surface gets its own tab; a hidden surface's report opens nothing", () => {
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getAllByRole('button', { name: /T9/ }).filter(isRow)[0]);
      fireEvent.click(screen.getAllByRole('button', { name: /T1/ }).filter(isRow)[0]);
      const before = screen.getAllByRole('tab').length;
      // fw-work's surface is hidden: its report changes nothing.
      act(() => terminalOf('fw-work')?.onFocusedTerminalChange?.('t-elsewhere'));
      expect(screen.getAllByRole('tab')).toHaveLength(before);
      // General's surface is shown: the user picked another of its terminals there.
      act(() => terminalOf(null)?.onFocusedTerminalChange?.('t-other'));
      expect(screen.getAllByRole('tab')).toHaveLength(before + 1);
      expect(terminalOf(null)?.focusTerminalId).toBe('t-other');
      expect(screen.getByRole('tab', { name: /^>_\s*General \/\s*T1/, selected: false })).toBeTruthy();
    });
  });

  describe('terminal rows: close, rename and colour from the projects pane', () => {
    const isRow = (b: HTMLElement) => b.getAttribute('tabindex') === '0';
    const idle = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null };
    const running = { ...idle, status: 'running', commandStartedAt: Date.now() - 12 * 60_000 };
    beforeEach(() => {
      nav.projects = [
        projectRow('general', [], 'general'),
        { ...projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }]), terminals: [
          { id: 't-idle', name: 'scratch', alive: true, color: null, activity: idle },
          { id: 't-busy', name: 'server', alive: true, color: null, activity: running },
        ] },
      ];
    });
    // A LIVE terminal is open, so it is listed in the Active group AND under its
    // project (findability 2026-11-06: Active copies, never moves). Look in its
    // project group, where each row appears exactly once.
    const projectPane = () => document.querySelector('[data-project-id="fw-work"]') as HTMLElement;

    it('the close button on an idle terminal ends its shell at once (DELETE, no dialog)', async () => {
      setup();
      openPanel();
      openNavigator();
      await act(async () => { fireEvent.click(within(projectPane()).getByRole('button', { name: 'Close terminal scratch' })); });
      expect(termApi.deleteTerminalSession).toHaveBeenCalledWith('t-idle');
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('closing a RUNNING terminal asks first, naming it and its run time; Cancel changes nothing', async () => {
      setup();
      openPanel();
      openNavigator();
      await act(async () => { fireEvent.click(within(projectPane()).getByRole('button', { name: 'Close terminal server' })); });
      const dialog = screen.getByRole('alertdialog');
      expect(dialog.textContent).toContain('server');
      expect(dialog.textContent).toContain('running for 12m');
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' })); });
      expect(termApi.deleteTerminalSession).not.toHaveBeenCalled();
      expect(within(projectPane()).getAllByRole('button', { name: /server/ }).filter(isRow)).toHaveLength(1);
    });

    it('the row menu is the terminal one: Close terminal there also asks for a running one, and confirming DELETEs', async () => {
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(within(projectPane()).getByRole('button', { name: 'More options for server' }));
      expect(screen.queryByRole('menuitem', { name: /Delete|Archive|Pin/ })).toBeNull();
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /Close terminal/ })); });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close terminal' })); });
      expect(termApi.deleteTerminalSession).toHaveBeenCalledWith('t-busy');
    });

    it('Rename and Color from the row menu PATCH the terminal, never a chat', async () => {
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(within(projectPane()).getByRole('button', { name: 'More options for scratch' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
      const input = screen.getByRole('textbox', { name: 'New terminal name' });
      fireEvent.change(input, { target: { value: 'build' } });
      await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
      expect(termApi.patchTerminal).toHaveBeenCalledWith('t-idle', { name: 'build' });
      fireEvent.click(within(projectPane()).getByRole('button', { name: 'More options for scratch' }));
      await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: 'Color teal' })); });
      expect(termApi.patchTerminal).toHaveBeenCalledWith('t-idle', { color: 'teal' });
      expect(chatApi.updateProjectChat).not.toHaveBeenCalled();
    });

    it("closing a terminal's TAB only hides it: no DELETE, and the row is still listed", async () => {
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(within(projectPane()).getAllByRole('button', { name: /scratch/ }).filter(isRow)[0]);
      expect(screen.getByRole('tab', { name: /^>_\s*fw-work \/\s*scratch/, selected: true })).toBeTruthy();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close fw-work / scratch' })); });
      expect(screen.queryByRole('tab', { name: /scratch/ })).toBeNull();
      expect(termApi.deleteTerminalSession).not.toHaveBeenCalled();
      expect(within(projectPane()).getAllByRole('button', { name: /scratch/ }).filter(isRow)).toHaveLength(1);
    });

    it('a terminal closed ELSEWHERE leaves the pane: the live list changing refetches the projects', () => {
      setup();
      openPanel();
      openNavigator();
      const asFeed = (ids: string[]) => ids.map((id) => ({ id, workspaceId: 'fw-work', name: id, alive: true, color: null }));
      act(() => feedStore.set(asFeed(['t-idle', 't-busy'])));
      nav.refresh.mockClear();
      // The server dropped t-idle (closed from the project page's history pane).
      nav.projects = [nav.projects[0], { ...(nav.projects[1] as object), terminals: [
        { id: 't-busy', name: 'server', alive: true, color: null, activity: running },
      ] }];
      act(() => feedStore.set(asFeed(['t-busy'])));
      expect(nav.refresh).toHaveBeenCalled();
      expect(within(projectPane()).queryAllByRole('button', { name: /scratch/ }).filter(isRow)).toHaveLength(0);
    });

    it('a terminal closed ELSEWHERE takes its tab with it; a just-created one not listed yet keeps its tab', async () => {
      termApi.createProjectTerminal.mockResolvedValue({ id: 't-new', name: 'T3', workspaceId: 'fw-work' });
      setup();
      openPanel();
      openNavigator();
      const asFeed = (ids: string[]) => ids.map((id) => ({ id, workspaceId: 'fw-work', name: id, alive: true, color: null }));
      fireEvent.click(within(projectPane()).getAllByRole('button', { name: /scratch/ }).filter(isRow)[0]);
      fireEvent.click(screen.getByLabelText('New chat in fw-work'));
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /^>_\s*Terminal$/ })); });
      expect(screen.getByRole('tab', { name: /^>_\s*fw-work \/\s*scratch/ })).toBeTruthy();
      expect(screen.getByRole('tab', { name: /^>_\s*fw-work \/\s*Terminal/, selected: true })).toBeTruthy();
      // The server dropped t-idle; the list has still not caught up with t-new.
      nav.projects = [nav.projects[0], { ...(nav.projects[1] as object), terminals: [
        { id: 't-busy', name: 'server', alive: true, color: null, activity: running },
      ] }];
      act(() => feedStore.set(asFeed(['t-busy', 't-new'])));
      expect(screen.queryByRole('tab', { name: /scratch/ })).toBeNull();
      expect(screen.getByRole('tab', { name: /^>_\s*fw-work \/\s*Terminal/, selected: true })).toBeTruthy();
    });

    it('the Terminal button never reopens a terminal that left the live list', async () => {
      setup();
      openPanel();
      openNavigator();
      const asFeed = (ids: string[]) => ids.map((id) => ({ id, workspaceId: 'fw-work', name: id, alive: true, color: null }));
      act(() => feedStore.set(asFeed(['t-idle', 't-busy'])));
      fireEvent.click(within(projectPane()).getAllByRole('button', { name: /scratch/ }).filter(isRow)[0]);
      expect(screen.getByRole('tab', { name: /^>_\s*fw-work \/\s*scratch/, selected: true })).toBeTruthy();
      // The shell exits: t-idle leaves the list and its tab closes.
      nav.projects = [nav.projects[0], { ...(nav.projects[1] as object), terminals: [
        { id: 't-busy', name: 'server', alive: true, color: null, activity: running },
      ] }];
      act(() => feedStore.set(asFeed(['t-busy'])));
      expect(screen.queryByRole('tab', { name: /scratch/ })).toBeNull();
      const rendersBefore = terminalProps.length;
      fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
      // No tab names the dead terminal and nothing is asked to focus it.
      expect(screen.queryByRole('tab', { name: /scratch/ })).toBeNull();
      expect(terminalProps.slice(rendersBefore).some((p) => p.focusTerminalId === 't-idle')).toBe(false);
      expect(screen.getByRole('tab', { name: /Terminal/, selected: true })).toBeTruthy();
    });

    it('select mode hides the terminal close buttons, like the row menus', () => {
      setup();
      openPanel();
      openNavigator();
      expect(within(projectPane()).getByRole('button', { name: 'Close terminal scratch' })).toBeTruthy();
      fireEvent.click(screen.getAllByRole('button', { name: 'Select chats' })[0]);
      expect(within(projectPane()).queryByRole('button', { name: /Close terminal/ })).toBeNull();
    });
  });

  describe('new chat: pick the harness', () => {
    it('in a workspace: creates over REST and opens the new chat as a tab', async () => {
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByLabelText('New chat in fw-work'));
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /Claude Code/ })); });
      expect(chatApi.createProjectChat).toHaveBeenCalledWith('fw-work', 'claude-code');
      expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-made');
    });

    // A backend switch CONTINUES the chat on screen (or converts it when empty), so it must never stand in for "new".
    it('in General on the OTHER harness: a new session on the picked harness, not a backend switch', () => {
      const socket = setup({ backend: 'pi' });
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByLabelText('New chat in General'));
      fireEvent.click(screen.getByRole('menuitem', { name: /Claude Code/ }));
      expect(socket.newSession).toHaveBeenCalledWith('claude-code');
      expect(socket.setBackend).not.toHaveBeenCalled();
    });

    it('in General on the SAME harness: a new session on that harness', () => {
      const socket = setup({ backend: 'pi' });
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByLabelText('New chat in General'));
      fireEvent.click(screen.getByRole('menuitem', { name: /^pi\s*Pi$/ }));
      expect(socket.newSession).toHaveBeenCalledWith('pi');
    });

    it('Terminal in a workspace: creates a shell in THAT project, then shows it on the terminal tab', async () => {
      termApi.createProjectTerminal.mockResolvedValue({ id: 't-new', name: 'T2', workspaceId: 'fw-work' });
      const socket = setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByLabelText('New chat in fw-work'));
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /^>_\s*Terminal$/ })); });
      expect(termApi.createProjectTerminal).toHaveBeenCalledWith('fw-work');
      expect(screen.getByRole('tab', { name: /^>_\s*fw-work \/\s*Terminal/, selected: true })).toBeTruthy();
      expect(terminalOf('fw-work')?.focusTerminalId).toBe('t-new');
      // A terminal is not a chat: nothing was created on either chat path.
      expect(chatApi.createProjectChat).not.toHaveBeenCalled();
      expect(socket.newSession).not.toHaveBeenCalled();
    });

    it('Terminal in General: a shell in the data root (project general), and a second pick is a second shell', async () => {
      termApi.createProjectTerminal.mockResolvedValueOnce({ id: 't-a', name: 'T1', workspaceId: null })
        .mockResolvedValueOnce({ id: 't-b', name: 'T2', workspaceId: null });
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByLabelText('New chat in General'));
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /^>_\s*Terminal$/ })); });
      expect(lastTerminal().workspaceId).toBeNull();
      expect(lastTerminal().focusTerminalId).toBe('t-a');
      fireEvent.click(screen.getByLabelText('New chat in General'));
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /^>_\s*Terminal$/ })); });
      expect(termApi.createProjectTerminal).toHaveBeenNthCalledWith(2, 'general');
      expect(lastTerminal().focusTerminalId).toBe('t-b');
    });

    it('past the per-project cap, says so and opens nothing', async () => {
      const { ApiError } = await import('../lib/api/base');
      termApi.createProjectTerminal.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'terminal_cap', max: 16 })));
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByLabelText('New chat in fw-work'));
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /^>_\s*Terminal$/ })); });
      expect(toastLog).toContainEqual(['error', expect.stringMatching(/Terminal limit reached: 16 terminals/)]);
      expect(screen.queryByRole('tab', { name: /^>_\s*fw-work \/\s*Terminal/, selected: true })).toBeNull();
    });
  });

  describe('right pane', () => {
    /** No right rail since calm D11: full screen opens the explorer from the
     *  header's Files button, then a tab inside the pane picks the view. */
    const openExplorerTab = (tab: RegExp) => {
      fireEvent.click(screen.getByRole('button', { name: 'Show files' }));
      fireEvent.click(within(screen.getByTestId('chat-right-pane')).getByRole('tab', { name: tab }));
    };

    it("opens from the header's Files button; its own tabs pick the view", () => {
      setup();
      openPanel();
      openExplorerTab(/Subagents/);
      expect(screen.getByRole('tab', { name: /Subagents/, selected: true })).toBeTruthy();
      expect(screen.getByText('This chat has not spawned a subagent.')).toBeTruthy();
    });

    it('Changes explains itself for General rather than showing an empty diff', () => {
      setup();
      openPanel();
      openExplorerTab(/Changes/);
      expect(screen.getByText(/the General project has none/)).toBeTruthy();
    });

    it('Agents lists the project chats that are not idle, from the activity topic', () => {
      nav.activity = {
        'fw-work/ac-2': { workspaceId: 'fw-work', chatId: 'ac-2', state: 'running', startedAt: Date.now(), lastAction: 'Bash npm test', harness: 'claude-code', title: null, errorText: null },
      };
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(row('Redesign'));
      openExplorerTab(/Agents/);
      expect(screen.getAllByText('Bash npm test').length).toBeGreaterThan(0);
    });

    it('picking a chat from the right pane\'s own Agents tab closes the RIGHT overlay (not just the left)', () => {
      // Narrow enough that the right pane, opened alone, cannot push and
      // becomes an overlay (chat-pane-layout: rightCost alone does not fit).
      setPanelWidth(500);
      nav.activity = {
        'fw-work/ac-2': { workspaceId: 'fw-work', chatId: 'ac-2', state: 'running', startedAt: Date.now(), lastAction: 'Bash npm test', harness: 'claude-code', title: null, errorText: null },
      };
      setup();
      openPanel();
      openNavigator();
      // The right pane's Agents list is the ACTIVE TAB's project -- switch to
      // fw-work first (this also closes the (overlaid) left pane again).
      fireEvent.click(row('Redesign'));
      openExplorerTab(/Agents/);
      expect(screen.getByTestId('chat-right-pane').getAttribute('data-placement')).toBe('overlay');

      fireEvent.click(within(screen.getByTestId('chat-right-pane')).getByRole('button', { name: /Flake/ }));
      expect(screen.queryByTestId('chat-right-pane')).toBeNull();
      expect(screen.getByTestId('agent-chat-view').getAttribute('data-chat')).toBe('ac-2');
    });
  });

  describe('Ctrl+B (item I)', () => {
    it('toggles the navigator from window focus (control)', () => {
      setup();
      openPanel();
      fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
      expect(screen.getByTestId('chat-left-pane')).toBeTruthy();
    });

    it('Alt+N opens a new General chat on the harness in use, from inside the composer', () => {
      const socket = setup({ backend: 'claude-code' });
      openPanel();
      const input = screen.getByTestId('composer-input');
      input.focus();
      fireEvent.keyDown(input, { key: 'n', code: 'KeyN', altKey: true });
      expect(socket.newSession).toHaveBeenCalledTimes(1);
      // Alt+N is the window's own New: it asks to keep a GM role (server-side rule).
      expect(socket.newSession).toHaveBeenCalledWith('claude-code', { keepRole: true });
    });

    it('Alt+N on an agent tab: a new chat in the SAME project on the SAME harness', async () => {
      nav.projects = [projectRow('general', [], 'general'), projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign', backend: 'claude-code' }])];
      chatApi.createProjectChat.mockClear();
      const socket = setup({ backend: 'pi' });
      act(() => { openChatInPanel('fw-work/ac-1'); });
      fireEvent.keyDown(window, { key: 'n', code: 'KeyN', altKey: true });
      await waitFor(() => expect(chatApi.createProjectChat).toHaveBeenCalledWith('fw-work', 'claude-code'));
      expect(socket.newSession).not.toHaveBeenCalled();
    });

    it('Alt+N does nothing inside a terminal or code editor, and plain N or Ctrl+Alt+N never fire it', () => {
      const socket = setup();
      openPanel();
      const host = document.createElement('div');
      host.className = 'xterm';
      const field = document.createElement('textarea');
      host.appendChild(field);
      document.body.appendChild(host);
      field.focus();
      fireEvent.keyDown(field, { key: 'n', code: 'KeyN', altKey: true });
      host.remove();
      fireEvent.keyDown(window, { key: 'n', code: 'KeyN' });
      fireEvent.keyDown(window, { key: 'n', code: 'KeyN', altKey: true, ctrlKey: true });
      expect(socket.newSession).not.toHaveBeenCalled();
    });

    it('toggles the navigator while the caret is inside the composer', () => {
      setup();
      openPanel();
      const input = screen.getByTestId('composer-input');
      input.focus();
      fireEvent.keyDown(input, { key: 'b', ctrlKey: true });
      expect(screen.getByTestId('chat-left-pane')).toBeTruthy();
    });
  });

  describe('Escape', () => {
    it('closes the RIGHT (topmost) overlay first when both panes are open, then the left on a second Escape', () => {
      setPanelWidth(500); // narrow enough that BOTH panes overlay when open together
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(screen.getByRole('button', { name: 'Show files' }));
      expect(screen.getByTestId('chat-left-pane').getAttribute('data-placement')).toBe('overlay');
      expect(screen.getByTestId('chat-right-pane').getAttribute('data-placement')).toBe('overlay');

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByTestId('chat-right-pane')).toBeNull();
      expect(screen.getByTestId('chat-left-pane')).toBeTruthy();

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByTestId('chat-left-pane')).toBeNull();
    });

    it('closing an open row menu with Escape does not ALSO close the overlaid navigator behind it', () => {
      setPanelWidth(500); // left pane overlays when opened alone
      setup();
      openPanel();
      openNavigator();
      expect(screen.getByTestId('chat-left-pane').getAttribute('data-placement')).toBe('overlay');

      fireEvent.click(screen.getByLabelText('More options for Morning'));
      expect(screen.getByRole('menu')).toBeTruthy();

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      // The pane the menu was opened over must still be showing.
      expect(screen.getByTestId('chat-left-pane')).toBeTruthy();
    });
  });

  describe('drafts (2026-09-27): an unsent draft survives a tab switch', () => {
    it('type in tab A, switch to B and back, text is restored', () => {
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(row('Redesign'));
      fireEvent.change(screen.getByTestId('agent-draft'), { target: { value: 'half-typed idea' } });

      fireEvent.click(row('Flake'));
      expect((screen.getByTestId('agent-draft') as HTMLTextAreaElement).value).toBe('');

      // Both tabs are open now, so "Redesign" is no longer a unique piece of
      // text (the navigator row AND the open tab both carry it) -- switch back
      // through the already-open TAB, same as a person would.
      fireEvent.click(screen.getByRole('tab', { name: /Redesign/ }));
      expect((screen.getByTestId('agent-draft') as HTMLTextAreaElement).value).toBe('half-typed idea');
    });

    it('drops a tab\'s draft when its tab is closed', () => {
      setup();
      openPanel();
      openNavigator();
      fireEvent.click(row('Redesign'));
      fireEvent.change(screen.getByTestId('agent-draft'), { target: { value: 'to be dropped' } });
      fireEvent.click(screen.getByLabelText('Close fw-work / Redesign'));

      // The navigator pane was never closed (push mode at this width) -- no
      // need to reopen it, and its history button's label has since flipped
      // to "Hide chat history" now that it is open.
      fireEvent.click(row('Redesign'));
      expect((screen.getByTestId('agent-draft') as HTMLTextAreaElement).value).toBe('');
    });
  });

  it('a docked panel overlays an opened pane instead of squeezing the chat below 360px', () => {
    setPanelWidth(520);
    setup();
    openPanel();
    openNavigator();
    expect(screen.getByTestId('chat-left-pane').getAttribute('data-placement')).toBe('overlay');
  });

  it('dragging the pushed pane edge persists its width ONCE, on release', async () => {
    const { updateSettings } = await import('../lib/api');
    setup();
    openPanel();
    openNavigator();
    (updateSettings as ReturnType<typeof vi.fn>).mockClear();
    const handle = screen.getByRole('separator', { name: 'Resize projects pane' });
    fireEvent.pointerDown(handle, { clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 340, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 360, pointerId: 1 });
    expect(updateSettings).not.toHaveBeenCalled();
    fireEvent.pointerUp(handle, { clientX: 360, pointerId: 1 });
    expect(updateSettings).toHaveBeenCalledTimes(1);
    const sent = (updateSettings as ReturnType<typeof vi.fn>).mock.calls[0][0] as { chat_panes: Record<string, { leftWidth: number }> };
    expect(sent.chat_panes.fullscreen.leftWidth).toBe(284 + 60);
  });

  it('a wide panel pushes it', () => {
    setPanelWidth(1400);
    setup();
    openPanel();
    openNavigator();
    expect(screen.getByTestId('chat-left-pane').getAttribute('data-placement')).toBe('push');
  });
});

// Unread is decided by WATCHING (2026-10-20): the main socket is app-wide and
// keeps showing its chat with the panel closed, so the panel says when a person
// can see a chat. Server half: test/chat-unread-watch.test.js.
describe('ChatPanel: which chat a person is watching', () => {
  const setVisibility = (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  };
  const lastWatch = (socket: ChatSocketValue) => vi.mocked(socket.setWatching).mock.calls.at(-1)?.[0];
  afterEach(() => setVisibility('visible'));

  it('the General chat: watched only while the panel is open on it and the page is visible', () => {
    const socket = setup();
    expect(lastWatch(socket)).toBe(false);
    openPanel();
    expect(lastWatch(socket)).toBe(true);
    setVisibility('hidden');
    expect(lastWatch(socket)).toBe(false);
    setVisibility('visible');
    expect(lastWatch(socket)).toBe(true);
  });

  it('an agent tab: the agent view is watched, and the General socket is not', () => {
    nav.projects = [
      projectRow('general', [], 'general'),
      projectRow('fw-work', [{ id: 'ac-1', title: 'Fix login' }]),
    ];
    const socket = setup();
    openPanel();
    act(() => { openChatInPanel('fw-work/ac-1'); });
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-watching')).toBe('true');
    expect(lastWatch(socket)).toBe(false);
    setVisibility('hidden');
    expect(screen.getByTestId('agent-chat-view').getAttribute('data-watching')).toBe('false');
  });
});

describe('ChatPanel: split view (docs/plans/2026-10-30-chat-split-view.md)', () => {
  beforeEach(() => {
    nav.projects = [
      projectRow('general', [{ id: 'g1', title: 'Morning' }], 'general'),
      projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }, { id: 'ac-2', title: 'Flake' }]),
      projectRow('money', [{ id: 'm-1', title: 'Budgets' }]),
    ];
    localStorage.setItem('secretary-panel-mode', 'fullscreen');
    nav.savedPanes = { fullscreen: { leftOpen: false, rightOpen: false } };
    setPanelWidth(1400);
  });
  afterEach(() => { nav.savedPanes = undefined; nav.savedTabs = undefined; nav.settingsPending = false; nav.navScope = 'workspaces'; });

  const splitButton = () => screen.getByRole('button', { name: /^(Split view|Single view)/ });
  const panes = () => Array.from(document.querySelectorAll<HTMLElement>('[data-split-pane]'))
    .filter((el) => !el.className.split(' ').includes('hidden'));
  const paneOf = (el: HTMLElement) => el.closest('[data-split-pane]') as HTMLElement;
  const mainPane = () => paneOf(screen.getByTestId('composer-input'));
  const agentView = (chatId: string) => document.querySelector<HTMLElement>(`[data-testid="agent-chat-view"][data-chat="${chatId}"]`);
  const twoTabs = { tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }], activeKey: 'agent:fw-work/ac-2' };
  const twoAgents = {
    tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }, { kind: 'agent', workspaceId: 'money', chatId: 'm-1' }],
    activeKey: 'agent:fw-work/ac-2',
  };

  it('AC1: Split shows General beside the focused chat; Single goes back to the focused chat, tabs kept', () => {
    nav.savedTabs = twoTabs;
    setup();
    openPanel();
    expect(panes()).toHaveLength(1);
    fireEvent.click(splitButton());
    expect(panes()).toHaveLength(2);
    expect(splitButton().getAttribute('aria-pressed')).toBe('true');
    expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('false');
    expect(mainPane().getAttribute('data-focused')).toBe('false');
    fireEvent.click(splitButton());
    expect(panes()).toHaveLength(1);
    expect(agentView('ac-2')).not.toBeNull();
    expect(within(screen.getByRole('tablist', { name: 'Open chats' })).getAllByRole('tab')).toHaveLength(2);
  });

  it('AC5: the passive General pane has no mic and is no headset target; focus gives them back', () => {
    nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'main', side: 'right' } };
    setup();
    openPanel();
    expect(panes()).toHaveLength(2);
    expect(lastComposer().voice).toBe(false);
    expect(lastComposer().headsetTarget).toBe(false);
    fireEvent.pointerDown(screen.getByTestId('composer-input'));
    expect(mainPane().getAttribute('data-focused')).toBe('true');
    expect(lastComposer().voice).toBe(true);
    expect(lastComposer().headsetTarget).toBe(true);
    expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('true');
  });

  it('AC6: a saved split is restored with its sides; panes stay put when focus moves', () => {
    nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'main', side: 'right' } };
    setup();
    openPanel();
    const [left, right] = panes();
    expect(left.getAttribute('data-split-pane')).toBe('left');
    expect(left.contains(screen.getByTestId('composer-input'))).toBe(true);
    expect(right.contains(agentView('ac-2'))).toBe(true);
    fireEvent.pointerDown(screen.getByTestId('composer-input'));
    expect(left.getAttribute('data-focused')).toBe('true');
    expect(left.contains(screen.getByTestId('composer-input'))).toBe(true);
  });

  it('two project chats side by side: separate read-aloud channels, only the focused one active, no remount on focus', () => {
    nav.savedTabs = { ...twoAgents, split: { open: true, otherKey: 'agent:money/m-1', side: 'left' } };
    setup();
    openPanel();
    const focused = agentView('ac-2')!;
    const other = agentView('m-1')!;
    expect(focused.getAttribute('data-passive')).toBe('false');
    expect(other.getAttribute('data-passive')).toBe('true');
    expect(focused.getAttribute('data-tts')).not.toBe(other.getAttribute('data-tts'));
    const ttsBefore = focused.getAttribute('data-tts');
    const mountsBefore = agentViewMounts.length;
    const orderBefore = focused.compareDocumentPosition(other);
    fireEvent.pointerDown(other);
    expect(agentView('m-1')!.getAttribute('data-passive')).toBe('false');
    expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('true');
    expect(agentViewMounts.length).toBe(mountsBefore);
    expect(agentView('ac-2')!.getAttribute('data-tts')).toBe(ttsBefore);
    // The DOM order stays put too: a moved node loses its scroll position.
    expect(agentView('ac-2')!.compareDocumentPosition(agentView('m-1')!)).toBe(orderBefore);
  });

  it('the General pane header names General, not the focused chat in the other pane', () => {
    nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'main', side: 'right' } };
    setup({ chatId: 'g1', chatTitle: 'Plan the week' });
    openPanel();
    expect(panes()).toHaveLength(2);
    expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('false');
    const title = screen.getByRole('button', { name: 'Chats: Plan the week' });
    expect(title.querySelector('[data-chat-identity]')?.textContent).toBe('General - Pi');
  });

  it('a passive General pane still follows its transcript (stick-to-bottom stays enabled)', () => {
    nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'main', side: 'right' } };
    setup();
    openPanel();
    expect(panes()).toHaveLength(2);
    expect(chatScrollEnabled.at(-1)).toBe(true);
    // Unsplit: General is hidden behind the agent chat again, and stops following.
    fireEvent.click(splitButton());
    expect(chatScrollEnabled.at(-1)).toBe(false);
  });

  it('AC9: too narrow for two chats -- one pane, Split disabled and saying why, the saved split kept', async () => {
    setPanelWidth(700);
    nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'main', side: 'right' } };
    const { updateSettings } = await import('../lib/api');
    (updateSettings as ReturnType<typeof vi.fn>).mockClear();
    setup();
    openPanel();
    expect(panes()).toHaveLength(1);
    expect((splitButton() as HTMLButtonElement).disabled).toBe(true);
    expect(splitButton().getAttribute('title')).toContain('Too narrow for two chats');
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', ctrlKey: true });
    const writes = (updateSettings as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => (c[0] as { chat_tabs?: unknown }).chat_tabs).filter(Boolean);
    expect(writes).toEqual([]);
  });

  it('B5: Ctrl+click on a General chat while a terminal is in front opens General BESIDE the terminal; the terminal keeps focus', () => {
    nav.savedTabs = twoTabs;
    setup();
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    const tabs = () => within(screen.getByRole('tablist', { name: 'Open chats' })).getAllByRole('tab');
    expect(tabs()[0].getAttribute('aria-selected')).toBe('false'); // a terminal is in front, not main
    fireEvent.click(screen.getByLabelText('Show chat history'));
    const row = document.querySelector<HTMLElement>('[data-chat-key="general/g1"][role="button"]')!;
    fireEvent.click(row, { ctrlKey: true });
    expect(tabs()[0].getAttribute('aria-selected')).toBe('false'); // the terminal stays in front
    // General beside it, passive: as the main surface, or -- when the main socket has
    // not named its chat yet, as here -- as a pinned General pane on its own socket.
    expect(panes()).toHaveLength(2);
    expect(panes().filter((p) => p.getAttribute('data-focused') === 'true')).toHaveLength(1);
    expect(panes().find((p) => p.getAttribute('data-focused') === 'true')!.querySelector('[data-testid="terminal"]')).not.toBeNull();
  });

  describe('any chat in either pane, General included (owner 2026-10-30)', () => {
    const twoGeneral = () => {
      const [, ...rest] = nav.projects;
      nav.projects = [projectRow('general', [{ id: 'g1', title: 'Morning' }, { id: 'g2', title: 'Evening' }], 'general'), ...rest];
    };
    const row = (key: string) => {
      if (!document.querySelector(`[data-chat-key="${key}"][role="button"]`)) fireEvent.click(screen.getByLabelText('Show chat history'));
      return document.querySelector<HTMLElement>(`[data-chat-key="${key}"][role="button"]`)!;
    };
    const pinned = () => screen.queryByTestId('general-pinned-pane');

    it('agent focused, General in the other pane: a General pick loads into the FOCUSED pane; the other keeps its chat', () => {
      twoGeneral();
      nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'main', side: 'right' } }; // General left, ac-2 right focused
      const socket = setup({ chatId: 'g1' });
      openPanel();
      fireEvent.click(row('general/g2'));
      expect(socket.openChat).toHaveBeenCalledWith('g2');
      expect(mainPane().getAttribute('data-split-pane')).toBe('right');
      expect(mainPane().getAttribute('data-focused')).toBe('true');
      expect(pinned()!.getAttribute('data-chat')).toBe('g1');
      expect(paneOf(pinned()!).getAttribute('data-split-pane')).toBe('left');
      expect(agentView('ac-2')).toBeNull();
    });

    it('Ctrl+click a second General chat while General is focused: two General chats side by side, focus stays', () => {
      twoGeneral();
      const socket = setup({ chatId: 'g1' });
      openPanel();
      fireEvent.click(row('general/g2'), { ctrlKey: true });
      expect(socket.openChat).not.toHaveBeenCalled();
      expect(panes()).toHaveLength(2);
      expect(pinned()!.getAttribute('data-chat')).toBe('g2');
      expect(mainPane().getAttribute('data-focused')).toBe('true');
    });

    // Owner 2026-11-09 (regression report): "click a side, then choose from the
    // pane on the left which terminal or chat I want to see there". A press on a
    // side makes it the TARGET of the next navigator pick, whichever side it is.
    describe('a press picks the side the next navigator pick fills', () => {
      it('the RIGHT side holding an agent chat: press it, pick a chat -- it replaces the right side only', () => {
        nav.savedTabs = { ...twoAgents, split: { open: true, otherKey: 'agent:money/m-1', side: 'left' } }; // ac-2 left focused, m-1 right
        setup({ chatId: 'g1' });
        openPanel();
        fireEvent.pointerDown(paneOf(agentView('m-1')!));
        fireEvent.click(row('fw-work/ac-1'));
        expect(agentView('ac-2')).not.toBeNull();
        expect(agentView('m-1')).toBeNull();
        expect(paneOf(agentView('ac-1')!).getAttribute('data-split-pane')).toBe('right');
      });

      it('the RIGHT side holding a pinned General chat: press it, pick an agent chat -- it fills the right side, the left keeps its chat', () => {
        twoGeneral();
        nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } }; // ac-2 left focused, g2 pinned right
        const socket = setup({ chatId: 'g1' });
        openPanel();
        fireEvent.pointerDown(pinned()!);
        fireEvent.click(row('money/m-1'));
        expect(agentView('ac-2')).not.toBeNull();
        expect(paneOf(agentView('ac-2')!).getAttribute('data-split-pane')).toBe('left');
        expect(paneOf(agentView('m-1')!).getAttribute('data-split-pane')).toBe('right');
        expect(socket.openChat).not.toHaveBeenCalled();
      });

      it('the RIGHT side holding a pinned General chat: press it, pick another General chat -- it shows there', () => {
        nav.projects = [projectRow('general', [{ id: 'g1', title: 'Morning' }, { id: 'g2', title: 'Evening' }, { id: 'g3', title: 'Night' }], 'general'), ...nav.projects.slice(1)];
        nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } };
        const socket = setup({ chatId: 'g1' });
        openPanel();
        fireEvent.pointerDown(pinned()!);
        fireEvent.click(row('general/g3'));
        expect(pinned()!.getAttribute('data-chat')).toBe('g3');
        expect(agentView('ac-2')).not.toBeNull();
        expect(socket.openChat).not.toHaveBeenCalled();
      });

      // Verifier 2026-11-09: the target is for NAVIGATOR picks only. A chat link
      // tapped inside the pinned pane (a pointerdown there first) still opens in
      // the focused pane -- a pinned Chief beside a worker chat must stay.
      it('a chat link tapped in the pinned pane still opens in the focused pane; the pinned chat stays', () => {
        twoGeneral();
        nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } }; // ac-2 left focused, g2 pinned right
        setup({ chatId: 'g1' });
        openPanel();
        fireEvent.pointerDown(pinned()!);
        act(() => { openChatFromLink('money/m-1', false); });
        expect(pinned()!.getAttribute('data-chat')).toBe('g2');
        expect(paneOf(agentView('m-1')!).getAttribute('data-split-pane')).toBe('left');
      });

      it('Ctrl+K after a press in the pinned pane still opens in the focused pane', () => {
        twoGeneral();
        nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } };
        setup({ chatId: 'g1' });
        openPanel();
        fireEvent.pointerDown(pinned()!);
        act(() => { openChatInPanel('money/m-1'); });
        expect(pinned()!.getAttribute('data-chat')).toBe('g2');
        expect(paneOf(agentView('m-1')!).getAttribute('data-split-pane')).toBe('left');
      });

      // Verifier: "Use mic here" moves focus; a target left set would jump to the
      // side the owner did not touch.
      it('after Use mic here the next pick goes to the newly focused pane', () => {
        twoGeneral();
        nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } };
        setup({ chatId: 'g1' });
        openPanel();
        fireEvent.pointerDown(screen.getByTestId('pinned-use-voice'));
        fireEvent.click(screen.getByTestId('pinned-use-voice'));
        const target = panes().filter((p) => p.getAttribute('data-pick-target') === 'true');
        expect(target).toHaveLength(1);
        expect(target[0].getAttribute('data-focused')).toBe('true');
      });

      // Verifier: the target must not survive the split going away and coming back.
      it('unsplit and split again: the target is the focused pane again', () => {
        twoGeneral();
        nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } };
        setup({ chatId: 'g1' });
        openPanel();
        fireEvent.pointerDown(pinned()!);
        fireEvent.click(splitButton());
        fireEvent.click(splitButton());
        const target = panes().filter((p) => p.getAttribute('data-pick-target') === 'true');
        expect(target).toHaveLength(1);
        expect(target[0].getAttribute('data-focused')).toBe('true');
      });

      // Verifier: the focused pane (mic, read-aloud) keeps its solid accent; the
      // pick target, when it is the other pane, is marked dashed.
      it('focus keeps the solid accent; a different pick target is dashed', () => {
        twoGeneral();
        nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } };
        setup({ chatId: 'g1' });
        openPanel();
        fireEvent.pointerDown(pinned()!);
        const focused = paneOf(agentView('ac-2')!).className.split(/\s+/);
        const target = paneOf(pinned()!).className.split(/\s+/);
        expect(focused).toContain('border-t-accent');
        expect(focused).not.toContain('border-dashed');
        expect(target).toEqual(expect.arrayContaining(['border-t-accent', 'border-dashed']));
      });

      it('the accent edge marks the side the next pick fills; a press back on the focused side moves it back', () => {
        twoGeneral();
        nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } };
        setup({ chatId: 'g1' });
        openPanel();
        const target = () => panes().filter((p) => p.getAttribute('data-pick-target') === 'true').map((p) => p.getAttribute('data-split-pane'));
        expect(target()).toEqual(['left']);
        fireEvent.pointerDown(pinned()!);
        expect(target()).toEqual(['right']);
        fireEvent.pointerDown(paneOf(agentView('ac-2')!));
        expect(target()).toEqual(['left']);
        fireEvent.click(row('money/m-1'));
        expect(paneOf(agentView('m-1')!).getAttribute('data-split-pane')).toBe('left');
        expect(pinned()!.getAttribute('data-chat')).toBe('g2');
      });
    });

    // Owner 2026-11-01: a press swapped the two chats (both reloaded, the layout
    // jumped, a text selection could never start). The pane types for itself now.
    it('a press in the pinned General pane changes nothing: no chat moves, the pane stays', () => {
      twoGeneral();
      nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } };
      const socket = setup({ chatId: 'g1' });
      openPanel();
      fireEvent.pointerDown(pinned()!);
      expect(socket.openChat).not.toHaveBeenCalled();
      expect(pinned()!.getAttribute('data-chat')).toBe('g2');
      expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('false');
    });

    it('a General voice turn with Chief on the main surface takes the pinned General pane (as Use mic here does)', () => {
      nav.projects = [projectRow('general', [
        { id: 'g1', title: 'Morning', updatedAt: '2026-11-09T11:00:00.000Z' },
        { id: 'g2', title: 'Evening', updatedAt: '2026-11-08T10:00:00.000Z' },
        { id: 'gm', title: 'Chief', agent: 'general-manager', updatedAt: '2026-11-09T12:00:00.000Z' },
      ], 'general'), ...nav.projects.slice(1)];
      nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } };
      const socket = setup({ chatId: 'gm' });
      openPanel();
      act(() => { openGeneralChat(); });
      expect(socket.openChat).toHaveBeenCalledWith('g2');
      expect(socket.openChat).not.toHaveBeenCalledWith('g1');
    });

    it("the pinned pane's Use mic here focuses it: the main surface moves onto that chat, in that pane", () => {
      twoGeneral();
      nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } }; // ac-2 left focused, g2 right
      const socket = setup({ chatId: 'g1' });
      openPanel();
      expect(paneOf(pinned()!).getAttribute('data-split-pane')).toBe('right');
      fireEvent.click(screen.getByTestId('pinned-use-voice'));
      expect(socket.openChat).toHaveBeenCalledWith('g2');
      expect(mainPane().getAttribute('data-split-pane')).toBe('right');
      expect(mainPane().getAttribute('data-focused')).toBe('true');
      expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('true');
      expect(pinned()).toBeNull();
    });

    it('a pinned chat continued in a new one: the pane follows its socket to the new chat', () => {
      twoGeneral();
      nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g2', side: 'left' } };
      setup({ chatId: 'g1' });
      openPanel();
      fireEvent.click(screen.getByTestId('pinned-moved'));
      expect(pinned()!.getAttribute('data-chat')).toBe('g9');
      expect(panes()).toHaveLength(2);
    });

    it('a restored split pinning the chat main already shows is dropped: one chat never shows twice', () => {
      twoGeneral();
      nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'general:g1', side: 'left' } };
      // The socket names its chat BEFORE the settings load (the order a fresh tab sees).
      nav.settingsPending = true;
      setup({ chatId: 'g1' });
      nav.settingsPending = false;
      openPanel();
      expect(pinned()).toBeNull();
      expect(panes()).toHaveLength(1);
    });

    it('a pick while a switch is still loading is not swallowed: clicking the chat being left goes back to it', () => {
      twoGeneral();
      nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'main', side: 'right' } };
      const socket = setup({ chatId: 'g1' });
      openPanel();
      fireEvent.click(row('general/g2')); // open_chat(g2) sent; the fake socket stays on g1
      expect(socket.openChat).toHaveBeenLastCalledWith('g2');
      fireEvent.click(row('general/g1'));
      expect(socket.openChat).toHaveBeenLastCalledWith('g1');
    });
  });

  it('AC4: Ctrl+click on a tab opens it to the side without moving focus', () => {
    nav.savedTabs = twoAgents;
    setup();
    openPanel();
    const tab = within(screen.getByRole('tablist', { name: 'Open chats' })).getByRole('tab', { name: /Budgets/ });
    fireEvent.click(tab, { ctrlKey: true });
    expect(panes()).toHaveLength(2);
    expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('false');
    expect(agentView('m-1')!.getAttribute('data-passive')).toBe('true');
  });

  it('AC4: Ctrl+click on a navigator row opens it to the side', () => {
    nav.savedTabs = twoTabs;
    setup();
    openPanel();
    fireEvent.click(screen.getByLabelText('Show chat history'));
    const row = screen.getAllByText('Budgets', { selector: 'span' })[0].closest('[role="button"]') as HTMLElement;
    fireEvent.click(row, { ctrlKey: true });
    expect(panes()).toHaveLength(2);
    expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('false');
    expect(agentView('m-1')!.getAttribute('data-passive')).toBe('true');
  });

  // A TERMINAL PANE (docs/plans/2026-11-09-split-terminal-pane.md).
  describe('a terminal pane', () => {
    const idle = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null };
    const withTerminal = (row: ReturnType<typeof projectRow>, id: string) =>
      ({ ...row, terminals: [{ id, name: id, alive: true, color: null, activity: idle }] });
    const terminalEls = (project: string) => document.querySelectorAll(`[data-testid="terminal"][data-project="${project}"]`);
    beforeEach(() => {
      nav.projects = [
        withTerminal(projectRow('general', [{ id: 'g1', title: 'Morning' }], 'general'), 'gt1'),
        withTerminal(projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }, { id: 'ac-2', title: 'Flake' }]), 't1'),
      ];
    });

    it('AC1/AC5: a saved terminal pane shows beside the chat; the chat keeps focus and the terminal no voice', () => {
      nav.savedTabs = {
        tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }, { kind: 'terminal', projectId: 'fw-work', id: 't1' }],
        activeKey: 'agent:fw-work/ac-2',
        split: { open: true, otherKey: 'terminal:fw-work/t1', side: 'left' },
      };
      setup();
      openPanel();
      expect(panes()).toHaveLength(2);
      const termPane = paneOf(terminalEls('fw-work')[0] as HTMLElement);
      expect(termPane.getAttribute('data-split-pane')).toBe('right');
      expect(termPane.getAttribute('data-focused')).toBe('false');
      expect(terminalOf('fw-work')).toMatchObject({ isVisible: true, focusTerminalId: 't1' });
      expect(terminalOf('fw-work')!.serverStt).toBeUndefined();
      expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('false');
    });

    it('AC3: a press in the terminal pane focuses it: voice moves there and the chat goes passive', () => {
      nav.savedTabs = {
        tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }, { kind: 'terminal', projectId: 'fw-work', id: 't1' }],
        activeKey: 'agent:fw-work/ac-2',
        split: { open: true, otherKey: 'terminal:fw-work/t1', side: 'left' },
      };
      setup();
      openPanel();
      fireEvent.pointerDown(terminalEls('fw-work')[0]);
      const termPane = paneOf(terminalEls('fw-work')[0] as HTMLElement);
      expect(termPane.getAttribute('data-focused')).toBe('true');
      expect(termPane.getAttribute('data-split-pane')).toBe('right');
      expect(terminalOf('fw-work')!.serverStt).toBeDefined();
      expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('true');
    });

    // Owner 2026-11-09 (regression report): press a side, then pick from the
    // navigator what that side shows -- a chat or a terminal.
    const navRow = (key: string) => {
      if (!document.querySelector(`[data-chat-key="${key}"][role="button"]`)) fireEvent.click(screen.getByLabelText('Show chat history'));
      return document.querySelector<HTMLElement>(`[data-chat-key="${key}"][role="button"]`)!;
    };
    it('press the terminal side, pick a chat: the chat fills the terminal side, the other side keeps its chat', () => {
      nav.savedTabs = {
        tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }, { kind: 'terminal', projectId: 'fw-work', id: 't1' }],
        activeKey: 'agent:fw-work/ac-2',
        split: { open: true, otherKey: 'terminal:fw-work/t1', side: 'left' },
      };
      setup();
      openPanel();
      fireEvent.pointerDown(terminalEls('fw-work')[0]);
      fireEvent.click(navRow('fw-work/ac-1'));
      expect(paneOf(agentView('ac-2')!).getAttribute('data-split-pane')).toBe('left');
      expect(paneOf(agentView('ac-1')!).getAttribute('data-split-pane')).toBe('right');
    });

    it('press the terminal side, pick another terminal: it shows on that side', () => {
      nav.savedTabs = {
        tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }, { kind: 'terminal', projectId: 'fw-work', id: 't1' }],
        activeKey: 'agent:fw-work/ac-2',
        split: { open: true, otherKey: 'terminal:fw-work/t1', side: 'left' },
      };
      setup();
      openPanel();
      fireEvent.pointerDown(terminalEls('fw-work')[0]);
      fireEvent.click(navRow('general/terminal:gt1'));
      expect(paneOf(agentView('ac-2')!).getAttribute('data-split-pane')).toBe('left');
      const shown = Array.from(terminalEls('general')).find((el) => paneOf(el as HTMLElement)?.getAttribute('data-split-pane') === 'right');
      expect(shown).toBeTruthy();
    });

    // TWO TERMINALS SIDE BY SIDE (docs/plans/2026-11-09-two-terminal-panes.md).
    describe('two terminals (2026-11-09)', () => {
      const twoProjects = {
        tabs: [{ kind: 'terminal', projectId: 'fw-work', id: 't1' }, { kind: 'terminal', projectId: 'general', id: 'gt1' }],
        activeKey: 'terminal:fw-work/t1',
        split: { open: true, otherKey: 'terminal:general/gt1', side: 'left' },
      };
      const paneOfProject = (project: string) => paneOf(terminalEls(project)[0] as HTMLElement);

      it('AC1: terminals of two projects show one per side, both visible', () => {
        nav.savedTabs = twoProjects;
        setup();
        openPanel();
        expect(panes()).toHaveLength(2);
        expect(paneOfProject('fw-work').getAttribute('data-split-pane')).toBe('left');
        expect(paneOfProject('general').getAttribute('data-split-pane')).toBe('right');
        expect(terminalOf('fw-work')).toMatchObject({ isVisible: true, focusTerminalId: 't1' });
        expect(terminalOf(null)).toMatchObject({ isVisible: true, focusTerminalId: 'gt1' });
      });

      it('AC2: the mic follows the pressed terminal; the other is passive', () => {
        nav.savedTabs = twoProjects;
        setup();
        openPanel();
        expect(paneOfProject('fw-work').getAttribute('data-focused')).toBe('true');
        expect(terminalOf('fw-work')!.serverStt).toBeDefined();
        expect(terminalOf(null)!.serverStt).toBeUndefined();
        fireEvent.pointerDown(terminalEls('general')[0]);
        expect(paneOfProject('general').getAttribute('data-focused')).toBe('true');
        expect(paneOfProject('general').getAttribute('data-split-pane')).toBe('right');
        expect(terminalOf(null)!.serverStt).toBeDefined();
        expect(terminalOf('fw-work')!.serverStt).toBeUndefined();
      });

      it('AC1: press the chat side, pick another project\'s terminal -- it fills that side', () => {
        nav.savedTabs = {
          tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }, { kind: 'terminal', projectId: 'fw-work', id: 't1' }],
          activeKey: 'agent:fw-work/ac-2',
          split: { open: true, otherKey: 'terminal:fw-work/t1', side: 'left' }, // ac-2 left focused, t1 right
        };
        setup();
        openPanel();
        fireEvent.click(navRow('general/terminal:gt1'));
        expect(paneOfProject('general').getAttribute('data-split-pane')).toBe('left');
        expect(paneOfProject('fw-work').getAttribute('data-split-pane')).toBe('right');
      });

      it('AC4: a second terminal of the SAME project shows side by side in that project pane; the other side keeps its chat', () => {
        nav.projects = [
          withTerminal(projectRow('general', [{ id: 'g1', title: 'Morning' }], 'general'), 'gt1'),
          { ...projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }, { id: 'ac-2', title: 'Flake' }]),
            terminals: [{ id: 't1', name: 't1', alive: true, color: null, activity: idle }, { id: 't2', name: 't2', alive: true, color: null, activity: idle }] },
        ];
        nav.savedTabs = {
          tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }, { kind: 'terminal', projectId: 'fw-work', id: 't1' }],
          activeKey: 'agent:fw-work/ac-2',
          split: { open: true, otherKey: 'terminal:fw-work/t1', side: 'right' }, // t1 left, ac-2 right focused
        };
        setup();
        openPanel();
        fireEvent.click(navRow('fw-work/terminal:t2'));
        expect(terminalOf('fw-work')!.showPair).toMatchObject({ first: 't1', second: 't2' });
        expect(paneOfProject('fw-work').getAttribute('data-split-pane')).toBe('left');
        expect(agentView('ac-2')).not.toBeNull();
        expect(paneOf(agentView('ac-2')!).getAttribute('data-split-pane')).toBe('right');
        expect(screen.getByRole('status', { name: 'Chat notices' }).textContent).toMatch(/side by side/i);
      });

      // The passive guard had no test: the front project defaults to General, so a
      // fw-work terminal never got the mic by accident. Focus it FIRST, then the chat.
      it('a terminal pane loses the mic when the chat beside it is pressed', () => {
        nav.savedTabs = {
          tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }, { kind: 'terminal', projectId: 'fw-work', id: 't1' }],
          activeKey: 'terminal:fw-work/t1',
          split: { open: true, otherKey: 'agent:fw-work/ac-2', side: 'right' },
        };
        setup();
        openPanel();
        expect(terminalOf('fw-work')!.serverStt).toBeDefined();
        fireEvent.pointerDown(paneOf(agentView('ac-2')!));
        expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('false');
        expect(terminalOf('fw-work')!.serverStt).toBeUndefined();
      });

      // Review 2026-11-09: one host PER PROJECT, all in the main slot when not in a
      // pane -- a host that is not shown must take no space, or the shown one sits
      // below an empty full-height block (the plain one-terminal view broke).
      it('a project surface that is not on screen is hidden at its host, not just inside it', () => {
        nav.savedTabs = { tabs: [{ kind: 'terminal', projectId: 'fw-work', id: 't1' }], activeKey: 'terminal:fw-work/t1' };
        setup();
        openPanel();
        const hostOf = (project: string) => (terminalEls(project)[0] as HTMLElement).parentElement!.parentElement!;
        expect(hostOf('general').className.split(/\s+/)).toContain('hidden');
        expect(hostOf('fw-work').className.split(/\s+/)).not.toContain('hidden');
      });

      // Review: a pane keyed by its TERMINAL remounts when the terminal inside it
      // changes, which drops the host out of the document and loses keyboard focus.
      it('a pane keeps its node when the terminal shown in it changes', () => {
        nav.savedTabs = twoProjects;
        setup();
        openPanel();
        const before = paneOfProject('fw-work');
        act(() => { terminalOf('fw-work')!.onFocusedTerminalChange!('t9'); });
        expect(paneOfProject('fw-work')).toBe(before);
      });

      // Review: a hidden surface must never hold the voice socket (one consumer).
      it('a hidden terminal surface gets no voice while a passive terminal pane shows', () => {
        nav.savedTabs = {
          tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }, { kind: 'terminal', projectId: 'fw-work', id: 't1' }],
          activeKey: 'agent:fw-work/ac-2',
          split: { open: true, otherKey: 'terminal:fw-work/t1', side: 'left' },
        };
        setup();
        openPanel();
        expect(terminalOf(null)!.isVisible).toBe(false);
        expect(terminalOf(null)!.serverStt).toBeUndefined();
        expect(terminalOf('fw-work')!.serverStt).toBeUndefined();
      });

      // Review: the tab strip's Ctrl+click went straight to the reducer, which
      // REPLACED the shown terminal instead of pairing the two.
      it('Ctrl+click on a same-project terminal TAB pairs the two in that project pane', () => {
        nav.projects = [
          withTerminal(projectRow('general', [{ id: 'g1', title: 'Morning' }], 'general'), 'gt1'),
          { ...projectRow('fw-work', [{ id: 'ac-1', title: 'Redesign' }, { id: 'ac-2', title: 'Flake' }]),
            terminals: [{ id: 't1', name: 't1', alive: true, color: null, activity: idle }, { id: 't2', name: 't2', alive: true, color: null, activity: idle }] },
        ];
        nav.savedTabs = {
          tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }, { kind: 'terminal', projectId: 'fw-work', id: 't1' }, { kind: 'terminal', projectId: 'fw-work', id: 't2' }],
          activeKey: 'terminal:fw-work/t1', // t1 focused left; Ctrl+click sends t2 to the chat's side
          split: { open: true, otherKey: 'agent:fw-work/ac-2', side: 'left' },
        };
        setup();
        openPanel();
        const t2Tab = within(screen.getByRole('tablist', { name: 'Open chats' })).getAllByRole('tab').find((t) => /t2/.test(t.textContent ?? ''))!;
        fireEvent.click(t2Tab, { ctrlKey: true });
        expect(terminalOf('fw-work')!.showPair).toMatchObject({ first: 't1', second: 't2' });
        expect(agentView('ac-2')).not.toBeNull();
      });

      it('AC6: docked, only the focused terminal shows', () => {
        nav.savedTabs = twoProjects;
        localStorage.setItem('secretary-panel-mode', 'docked');
        setup();
        openPanel();
        expect(panes().length).toBeLessThan(2);
        expect(terminalOf('fw-work')).toMatchObject({ isVisible: true });
        expect(terminalOf(null)!.isVisible).toBe(false);
      });
    });

    it('a terminal beside General: the General chat and the terminal both show, General without the mic', () => {
      nav.savedTabs = {
        tabs: [{ kind: 'terminal', projectId: 'general', id: 'gt1' }],
        activeKey: 'terminal:general/gt1',
        split: { open: true, otherKey: 'main', side: 'left' },
      };
      setup();
      openPanel();
      expect(panes()).toHaveLength(2);
      expect(paneOf(terminalEls('general')[0] as HTMLElement).getAttribute('data-split-pane')).toBe('left');
      expect(mainPane().getAttribute('data-split-pane')).toBe('right');
      expect(screen.getByTestId('composer-input').closest('.hidden')).toBeNull();
      expect(lastComposer().voice).toBe(false);
      expect(terminalOf(null)).toMatchObject({ isVisible: true, focusTerminalId: 'gt1' });
    });

    it('with the terminal focused, the General pane header still names General (review)', () => {
      nav.savedTabs = {
        tabs: [{ kind: 'terminal', projectId: 'general', id: 'gt1' }],
        activeKey: 'terminal:general/gt1',
        split: { open: true, otherKey: 'main', side: 'left' },
      };
      setup({ chatId: 'g1', chatTitle: 'Plan the week' });
      openPanel();
      expect(panes()).toHaveLength(2);
      const title = screen.getByRole('button', { name: 'Chats: Plan the week' });
      expect(title.querySelector('[data-chat-identity]')?.textContent).toBe('General - Pi');
    });

    it('the terminal surface is mounted ONCE, before, during and after the split', () => {
      nav.savedTabs = {
        tabs: [{ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-2' }, { kind: 'terminal', projectId: 'fw-work', id: 't1' }],
        activeKey: 'agent:fw-work/ac-2',
        split: { open: true, otherKey: 'terminal:fw-work/t1', side: 'left' },
      };
      setup();
      openPanel();
      expect(terminalEls('fw-work')).toHaveLength(1);
      const el = terminalEls('fw-work')[0];
      fireEvent.click(splitButton());
      expect(panes()).toHaveLength(1);
      expect(terminalEls('fw-work')).toHaveLength(1);
      // The same node: moved, never remounted (a remount re-attaches and resizes the shell).
      expect(terminalEls('fw-work')[0]).toBe(el);
      fireEvent.click(splitButton());
      expect(terminalEls('fw-work')[0]).toBe(el);
    });
  });

  it('Ctrl+Backslash toggles the split', () => {
    nav.savedTabs = twoTabs;
    setup();
    openPanel();
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', ctrlKey: true });
    expect(panes()).toHaveLength(2);
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', ctrlKey: true });
    expect(panes()).toHaveLength(1);
  });

  it('AC2: with only General open, Split is disabled and says why', () => {
    setup();
    openPanel();
    expect((splitButton() as HTMLButtonElement).disabled).toBe(true);
    expect(splitButton().getAttribute('title')).toContain('Open a second chat first');
  });

  it('AC8: docked shows the focused chat only, offers no Split, and writes nothing over the saved split', async () => {
    localStorage.setItem('secretary-panel-mode', 'docked');
    nav.savedTabs = { ...twoTabs, split: { open: true, otherKey: 'main', side: 'right' } };
    const { updateSettings } = await import('../lib/api');
    (updateSettings as ReturnType<typeof vi.fn>).mockClear();
    setup();
    openPanel();
    expect(panes()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^(Split view|Single view)/ })).toBeNull();
    expect(agentView('ac-2')!.getAttribute('data-passive')).toBe('false');
    const writes = (updateSettings as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => (c[0] as { chat_tabs?: unknown }).chat_tabs).filter(Boolean);
    expect(writes).toEqual([]);
  });
});
