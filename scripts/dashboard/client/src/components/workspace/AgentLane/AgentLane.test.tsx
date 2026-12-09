// @vitest-environment jsdom
/**
 * Characterization suite for AgentLane -- Phase 0 of the chat-surface
 * consolidation (docs/plans/2026-08-09-chat-surface-consolidation-design.md).
 *
 * AgentLane had no test file. It carries the two things AgentDock does not and
 * that Phase 1 extracts wholesale into shared hooks:
 *
 *   - the ~135-line TTS block, which is near-verbatim identical to ChatPanel's
 *     and becomes `useChatTts`
 *   - the send path's workspace fork (contextLevel, "Run as isolated task")
 *
 * The most valuable test here is the SOURCE TAG isolation. ChatPanel is mounted
 * in Layout at all times, so on a workspace page two TTS consumers are alive on
 * the same window at once, and the ONLY thing keeping them apart is the
 * `__ttsSource` tag on each event. That is Risk 3 in the design doc. The
 * extraction must preserve it exactly; get it wrong and the symptom is an
 * answer read aloud by the wrong surface, or double playback.
 *
 * As in AgentDock.test.tsx, the shared leaves are prop-capturing stubs: the
 * contract between a surface and those leaves is what the refactor changes.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import type { ChatComposerProps } from '../../chat/ChatComposer';
import type { ChatMessageListProps } from '../../chat/ChatMessageList';
import { WorkspaceHarness } from '../../../test-utils/ChatSurfaceHarness';
import {
  makeWorkspaceAgentValue,
  makeMessage,
  installMatchMedia,
  installResizeObserver,
} from '../../../test-utils/chat-surface-fixtures';
import type { WorkspaceAgentSocketValue } from '../workspace-agent-context-value';
import { CHAT_TTS_SOURCE, WORKSPACE_AGENT_TTS_SOURCE } from '../../../lib/tts-event-source';
import {
  WorkspaceExplorerContext, type WorkspaceExplorerValue,
} from '../workspace-explorer-context';
import { WorkspaceSurfaceContext } from '../workspace-surface-context';
import AgentLane from './AgentLane';
import { ConfirmProvider } from '../../../contexts/ConfirmContext';

// --- Prop capture for the shared leaves ------------------------------------

const composerProps: ChatComposerProps[] = [];
const messageListProps: ChatMessageListProps[] = [];

vi.mock('../../chat/ChatComposer', () => ({
  default: (props: ChatComposerProps) => {
    composerProps.push(props);
    return (
      <div data-testid="composer">
        <textarea
          data-testid="composer-input"
          value={props.input}
          onChange={(e) => props.onInputChange(e.target.value)}
          onKeyDown={props.onKeyDown}
        />
        {props.children}
        {props.tools}
      </div>
    );
  },
}));

vi.mock('../../chat/ChatMessageList', () => ({
  default: (props: ChatMessageListProps) => {
    messageListProps.push(props);
    return <div data-testid="message-list">{props.messages.length} messages</div>;
  },
}));

vi.mock('../../VoiceSettingsPanel', () => ({
  default: (props: { isOpen: boolean }) => (
    <div data-testid="voice-settings" data-open={String(props.isOpen)} />
  ),
}));

// The history pane's terminal section is its own unit (ChatHistoryPanel.test.tsx);
// here only what AgentLane hands it matters.
const terminalSectionProps: Array<{ workspaceId: string; onOpen: (id: string) => void }> = [];
vi.mock('../../terminals/TerminalRowsSection', () => ({
  default: (props: { workspaceId: string; onOpen: (id: string) => void }) => {
    terminalSectionProps.push(props);
    return <button data-testid="terminal-section" onClick={() => props.onOpen('t-7')}>terminals of {props.workspaceId}</button>;
  },
}));

vi.mock('../../../hooks/useWorkspaceFileList', () => ({
  useWorkspaceFileList: () => [],
}));

const threadsState = { data: [] as unknown[] };
const mutation = () => ({ mutate: vi.fn(), isPending: false });
vi.mock('../../../hooks/useThreads', () => ({
  useThreads: () => ({ data: threadsState.data }),
  useThreadRecord: () => ({ isPending: true, isError: false }),
  useThreadCommands: () => ({
    comment: mutation(), markDone: mutation(), merge: mutation(), requestChanges: mutation(), stop: mutation(),
  }),
}));
vi.mock('../../../hooks/useThreadDiff', () => ({
  useThreadDiff: () => ({
    data: { base: 'main', files: [{ path: 'a.txt', added: 1, removed: 0, binary: false, patch: ['@@ -1 +1,2 @@', ' x', '+y'].join('\n') }] },
    isError: false, error: null,
  }),
}));

// pdfjs-dist at module scope needs DOMMatrix and cannot load in jsdom.
const attachState = { images: [] as unknown[], textParts: [] as string[], hasAttachments: false };
const toastSpy = vi.fn();
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: toastSpy, hideToast: vi.fn(), toasts: [] }) }));
vi.mock('../../../hooks/useAttachments', () => ({
  useAttachments: () => ({
    attachments: [],
    addFiles: vi.fn(),
    addImage: vi.fn(),
    removeAttachment: vi.fn(),
    clearAll: vi.fn(),
    getProcessedData: () => ({ images: attachState.images, textParts: attachState.textParts }),
    hasAttachments: attachState.hasAttachments,
  }),
}));

// --- TTS doubles -----------------------------------------------------------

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
  enabled: true, backend: 'kokoro', autoPlay: true,
  voice: 'af', speed: 1, volume: 1,
};
const chime = { enabled: true, toggle: vi.fn() };
const playChime = vi.fn();

vi.mock('../../../hooks/useSpeechOutput', () => ({ useSpeechOutput: () => speech }));
/** THIS device's "Speak replies on this device" (speech.autoplay, per device since
 *  2026-10-27); the global ttsSettings.autoPlay is the desk PC's switch only. */
const deviceSpeech = { autoplay: true, isDeclared: true, update: vi.fn(), saving: false };
vi.mock('../../../hooks/useDeviceSpeech', () => ({ useDeviceSpeech: () => deviceSpeech }));
vi.mock('../../../hooks/useTtsSettings', () => ({
  useTtsSettings: () => [ttsSettings, vi.fn(), vi.fn()],
}));
vi.mock('../../../hooks/useSettings', () => ({
  useChimeSetting: () => chime,
  useSettings: () => ({ data: null }),
  useChatVersesSetting: () => ({ value: undefined, set: vi.fn() }),
}));
vi.mock('../../../hooks/useVoiceConfig', () => ({ useVoiceConfig: () => ({ language: 'en' }) }));
vi.mock('../../../lib/chime', () => ({ playChime: () => playChime() }));

const lastComposer = () => composerProps[composerProps.length - 1];
const lastMessageList = () => messageListProps[messageListProps.length - 1];

// --- Harness ---------------------------------------------------------------

// The page-owned explorer (WorkspaceExplorer) AgentLane drives but no longer
// mounts. A fake value here, so these tests see only what AgentLane asks of it;
// the explorer itself is exercised in pages/WorkspaceMissionPage.explorer.test.tsx.
function makeExplorer(over: Partial<WorkspaceExplorerValue> = {}): WorkspaceExplorerValue {
  return {
    filesOpen: true,
    toggleFiles: vi.fn(),
    changesOpen: false,
    toggleChanges: vi.fn(),
    changedCount: 0,
    openPalette: vi.fn(),
    ...over,
  };
}

const surface = { showTerminal: vi.fn() };

function setup(over: Partial<WorkspaceAgentSocketValue> = {}, explorer = makeExplorer(), workspaceName?: string) {
  const agent = makeWorkspaceAgentValue(over);
  // ConfirmProvider: the history pane's chat rows ask before a delete.
  render(
    <ConfirmProvider>
      <WorkspaceHarness agent={agent}>
        <WorkspaceSurfaceContext.Provider value={surface}>
          <WorkspaceExplorerContext.Provider value={explorer}>
            <AgentLane workspaceId="ws-1" workspaceName={workspaceName} />
          </WorkspaceExplorerContext.Provider>
        </WorkspaceSurfaceContext.Provider>
      </WorkspaceHarness>
    </ConfirmProvider>,
  );
  return agent;
}

function typeAndSend(text: string) {
  const input = screen.getByTestId('composer-input');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
}

/** A tts_started exactly as the socket dispatches it, tagged for `source`. */
function dispatchTtsStarted(source: string) {
  act(() => {
    window.dispatchEvent(new CustomEvent('tts_started', {
      detail: { __ttsSource: source, ttsSessionId: 'sess-9', totalSegments: 3 },
    }));
  });
}

beforeEach(() => {
  installMatchMedia(false);
  installResizeObserver();
  threadsState.data = [];
  composerProps.length = 0;
  messageListProps.length = 0;
  terminalSectionProps.length = 0;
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

// --- Risk 3: the source tag ------------------------------------------------

describe('AgentLane: TTS event source isolation', () => {
  /**
   * ChatPanel is mounted in Layout at ALL times, so on a workspace page two TTS
   * consumers listen on the same window. Only `__ttsSource` separates them.
   */
  it('reacts to a tts_started tagged for the workspace agent', () => {
    setup();
    dispatchTtsStarted(WORKSPACE_AGENT_TTS_SOURCE);
    expect(speech.beginSession).toHaveBeenCalledWith('sess-9');
  });

  it('IGNORES a tts_started tagged for the main chat', () => {
    setup();
    dispatchTtsStarted(CHAT_TTS_SOURCE);
    expect(speech.beginSession).not.toHaveBeenCalled();
  });

  it('ignores an UNTAGGED event, rather than defaulting to acting on it', () => {
    setup();
    act(() => {
      window.dispatchEvent(new CustomEvent('tts_started', {
        detail: { ttsSessionId: 'sess-9' },
      }));
    });
    expect(speech.beginSession).not.toHaveBeenCalled();
  });

  it('enqueues audio only for its own source', () => {
    setup();
    const buf = new ArrayBuffer(8);
    act(() => {
      window.dispatchEvent(new CustomEvent('tts_audio', {
        detail: { __ttsSource: CHAT_TTS_SOURCE, audioBuffer: buf },
      }));
    });
    expect(speech.enqueuePcmChunk).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new CustomEvent('tts_audio', {
        detail: { __ttsSource: WORKSPACE_AGENT_TTS_SOURCE, audioBuffer: buf },
      }));
    });
    expect(speech.enqueuePcmChunk).toHaveBeenCalledTimes(1);
  });

  it('drops audio for a session it has already stopped, before any decode', () => {
    setup();
    speech.isSessionStopped.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new CustomEvent('tts_audio', {
        detail: {
          __ttsSource: WORKSPACE_AGENT_TTS_SOURCE,
          audioBuffer: new ArrayBuffer(8),
          ttsSessionId: 'dead',
        },
      }));
    });
    expect(speech.enqueuePcmChunk).not.toHaveBeenCalled();
  });
});

describe('AgentLane: agent_end auto-play and chime', () => {
  it('installs an agent_end handler that chimes and speaks the final text (a turn this tab started)', () => {
    const agent = setup({ ownTurn: true, isOwnTurn: () => true });
    expect(agent.onAgentEndRef.current).toBeTypeOf('function');
    // Per-turn is deliberately unused: chime + TTS both ride agent_end, so an
    // answer with N tool turns chimes once.
    expect(agent.onTurnEndRef.current).toBeNull();

    act(() => { agent.onAgentEndRef.current?.('the final answer', 'm-9'); });
    expect(playChime).toHaveBeenCalledTimes(1);
    expect(speech.speak).toHaveBeenCalledWith('the final answer', 'm-9', { autoPlay: true });
  });

  it('chimes but does not speak when the response had no text', () => {
    const agent = setup();
    act(() => { agent.onAgentEndRef.current?.('', 'm-9'); });
    expect(playChime).toHaveBeenCalledTimes(1);
    expect(speech.speak).not.toHaveBeenCalled();
  });

  it("installs NO handler when both this device's auto-play and chime are off", () => {
    deviceSpeech.autoplay = false;
    chime.enabled = false;
    const agent = setup();
    expect(agent.onAgentEndRef.current).toBeNull();
  });

  it('still chimes with TTS off entirely', () => {
    ttsSettings.enabled = false;
    const agent = setup();
    act(() => { agent.onAgentEndRef.current?.('text', 'm-9'); });
    expect(playChime).toHaveBeenCalledTimes(1);
    expect(speech.speak).not.toHaveBeenCalled();
  });
});

describe('AgentLane: kokoro session', () => {
  it('starts a server TTS session on the kokoro backend, naming no voice (the server reads voice.json)', () => {
    const agent = setup();
    expect(agent.startTts).toHaveBeenCalledWith({});
  });

  it('does NOT start one on the browser backend -- that would load kokoro for nothing', () => {
    ttsSettings.backend = 'browser';
    const agent = setup();
    expect(agent.startTts).not.toHaveBeenCalled();
  });

  it('does not start one while disconnected', () => {
    const agent = setup({ isConnected: false });
    expect(agent.startTts).not.toHaveBeenCalled();
  });
});

describe('AgentLane: sending', () => {
  // A socket still connecting (a chat switch, a phone waking) drops the frame;
  // the typed words must stay in the composer rather than vanish as "sent".
  it('keeps the draft when the socket refuses the send', () => {
    setup({ sendPrompt: vi.fn(() => false) });
    typeAndSend('explain this repo');
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe('explain this repo');
  });

  it('sends inline with the current context level', () => {
    const agent = setup();
    typeAndSend('explain this repo');
    expect(agent.sendPrompt).toHaveBeenCalledWith(
      'explain this repo', undefined, { contextLevel: 'standard' },
    );
    expect(agent.runAsTask).not.toHaveBeenCalled();
  });

  it('routes to an isolated worktree task when the composer toggle is on', () => {
    const agent = setup();
    fireEvent.click(screen.getByText('Run as isolated task'));
    typeAndSend('rewrite the parser');
    expect(agent.runAsTask).toHaveBeenCalledWith({ prompt: 'rewrite the parser', mode: 'worktree' });
    expect(agent.sendPrompt).not.toHaveBeenCalled();
  });

  it('turns "Run as isolated task" off after the send it applied to (CODE-28)', () => {
    const agent = setup();
    const toggle = screen.getByRole('button', { name: /Run as isolated task/ });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    typeAndSend('rewrite the parser');
    expect(screen.getByRole('button', { name: /Run as isolated task/ }).getAttribute('aria-pressed')).toBe('false');
    typeAndSend('and explain it');
    expect(agent.sendPrompt).toHaveBeenCalledWith('and explain it', undefined, { contextLevel: 'standard' });
    expect(agent.runAsTask).toHaveBeenCalledTimes(1);
  });

  it('refuses an isolated send that carries images, keeping the draft, instead of dropping them (CODE-28)', () => {
    attachState.images = [{ type: 'image', data: 'x', mimeType: 'image/png' }];
    attachState.hasAttachments = true;
    const agent = setup();
    fireEvent.click(screen.getByRole('button', { name: /Run as isolated task/ }));
    typeAndSend('look at this');
    expect(agent.runAsTask).not.toHaveBeenCalled();
    expect(toastSpy).toHaveBeenCalledWith('error', expect.stringMatching(/text only/));
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe('look at this');
  });

  it('forwards a changed context level to the server and uses it on the next send', () => {
    const agent = setup();
    fireEvent.click(screen.getByTitle('Context injection level'));
    fireEvent.click(screen.getByText('Full'));
    expect(agent.setContextLevel).toHaveBeenCalledWith('full');
    typeAndSend('go');
    expect(agent.sendPrompt).toHaveBeenCalledWith('go', undefined, { contextLevel: 'full' });
  });

  it('merges attached document text into the outgoing prompt', () => {
    attachState.textParts = ['CONTENTS OF report.txt'];
    attachState.hasAttachments = true;
    const agent = setup();
    typeAndSend('summarise this');
    expect(agent.sendPrompt).toHaveBeenCalledWith(
      'summarise this\n\nCONTENTS OF report.txt', undefined, { contextLevel: 'standard' },
    );
  });

  it('warms the audio context during the send gesture, so auto-play can speak later', () => {
    const agent = setup();
    typeAndSend('hello');
    expect(speech.warmUp).toHaveBeenCalled();
    expect(agent.sendPrompt).toHaveBeenCalled();
  });
});

describe('AgentLane: voice input', () => {
  /** The contrast with AgentDock, which passes none. The bundled socket carries
   *  captureClaim, which arbitrates the connection's single STT stream. */
  it('hands the composer the shared voiceSocket', () => {
    const agent = setup();
    expect(lastComposer().serverStt).toBe(agent.voiceSocket);
  });
});

describe('AgentLane: transcript', () => {
  it('offers rewind and fork while idle', () => {
    const agent = setup({ messages: [makeMessage()] });
    expect(lastMessageList().onRewindToMessage).toBe(agent.rewindToMessage);
    expect(lastMessageList().onForkFromMessage).toBe(agent.forkFromMessage);
  });

  it('HIDES rewind and fork mid-stream -- tearing the session down would drop the reply', () => {
    setup({ messages: [makeMessage()], isStreaming: true });
    expect(lastMessageList().onRewindToMessage).toBeUndefined();
    expect(lastMessageList().onForkFromMessage).toBeUndefined();
  });

  it('a rewind refills the composer and offers an Undo that restores in place', () => {
    const agent = setup({ messages: [makeMessage()] });
    act(() => { agent.onRewoundPromptRef.current?.('the dropped prompt'); });
    expect(lastComposer().input).toBe('the dropped prompt');
    fireEvent.click(screen.getByText('Undo'));
    expect(agent.undoRewind).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Undo')).toBeNull();
  });

  it('passes per-message play controls while TTS is on, and none when it is off', () => {
    setup({ messages: [makeMessage()] });
    expect(lastMessageList().onPlayMessage).toBeTypeOf('function');

    cleanup();
    messageListProps.length = 0;
    ttsSettings.enabled = false;
    setup({ messages: [makeMessage()] });
    expect(lastMessageList().onPlayMessage).toBeUndefined();
    expect(lastMessageList().playingMessageId).toBeNull();
  });
});

describe('AgentLane: fast mode (Phase 3)', () => {
  /**
   * The workspace agent gained the main chat's tri-state Fast button once its
   * socket carried a fastOverride. Auto -> On -> Off -> Auto, same cycle.
   */
  it('cycles Auto -> On', () => {
    const agent = setup({ fastOverride: null });
    fireEvent.click(screen.getByTitle(/Fast mode: Auto/i));
    expect(agent.setFastOverride).toHaveBeenCalledWith(true);
  });

  it('cycles On -> Off', () => {
    const agent = setup({ fastOverride: true });
    fireEvent.click(screen.getByTitle(/Fast mode: On/i));
    expect(agent.setFastOverride).toHaveBeenCalledWith(false);
  });

  it('cycles Off -> Auto', () => {
    const agent = setup({ fastOverride: false });
    fireEvent.click(screen.getByTitle(/Fast mode: Off/i));
    expect(agent.setFastOverride).toHaveBeenCalledWith(null);
  });

  it('names what Auto currently resolves to, from the global setting', () => {
    setup({ fastOverride: null, fastGlobal: true });
    expect(screen.getByTitle(/following global: On/i)).toBeTruthy();
  });
});

describe('AgentLane: the header fits the LANE, not the viewport (CODE-05)', () => {
  /** A ResizeObserver that reports one lane width as soon as it observes. */
  function laneWidth(width: number) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      private cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) { this.cb = cb; }
      observe() { this.cb([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
      unobserve() {}
      disconnect() {}
    };
  }

  it('a wide lane keeps Context inline and the voice buttons in the row', () => {
    laneWidth(900);
    setup();
    expect(screen.getByRole('button', { name: /Context: Standard/ })).toBeTruthy();
    expect(screen.getByLabelText('Voice settings')).toBeTruthy();
  });

  it('a lane narrowed on a wide screen folds Context into More and voice into the kebab', () => {
    laneWidth(420);
    setup();
    expect(screen.queryByRole('button', { name: /Context: Standard/ })).toBeNull();
    expect(screen.queryByLabelText('Voice settings')).toBeNull();
    // Still reachable: Files and Changes stay as icons, the More menu holds Context.
    expect(screen.getByTitle('Toggle the Files rail (Ctrl+B)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: /Minimal/ })).toBeTruthy();
  });

  it('labels the lane with its workspace, so a docked main chat beside it is not a twin (CODE-31)', () => {
    setup({}, makeExplorer(), 'code-fixture');
    expect(screen.getByText('code-fixture agent')).toBeTruthy();
  });

  it('names the palette shortcut the way this platform writes it (CODE-21)', () => {
    const spy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    setup();
    expect(screen.getByTitle('Find files (Ctrl/Cmd+P)').textContent).toContain('Ctrl P');
    spy.mockRestore();
  });
});

// One model sheet for every chat surface (shell/ModelSheet.tsx): the lane had
// its own copy, with the list floating over the sheet instead of in it.
describe('AgentLane: on a phone', () => {
  it('keeps the model out of the phone composer; the kebab Model row opens the shared sheet with the list in it', () => {
    installMatchMedia(true);
    setup();
    fireEvent.click(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByText(/^Model:/));
    expect(screen.getByRole('dialog', { name: 'Chat model' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Search models' })).toBeTruthy();
  });
});

describe('AgentLane: drives the page explorer, mounts none of it', () => {
  /**
   * The file rail, the Changes panel, the editor modal and the Ctrl+P palette
   * moved to WorkspaceExplorer so the Terminal surface shares them. AgentLane
   * keeps its controls and calls the explorer; a second copy here would put two
   * rails on the Agent surface.
   */
  it('renders no rail, no collapsed strip and no Changes panel of its own', () => {
    setup({}, makeExplorer({ filesOpen: false, changesOpen: true, changedCount: 2 }));
    expect(screen.queryByLabelText('Show files panel')).toBeNull();
    expect(screen.queryByText('Explorer')).toBeNull();
    expect(screen.queryByTitle('Close panel')).toBeNull();
  });

  it('header Files and Changes call the explorer', () => {
    const explorer = makeExplorer();
    setup({}, explorer);
    fireEvent.click(screen.getByTitle('Toggle the Files rail (Ctrl+B)'));
    expect(explorer.toggleFiles).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTitle('Toggle the Changes panel'));
    expect(explorer.toggleChanges).toHaveBeenCalledTimes(1);
  });

  it('the dock Files button opens the palette, and the change count comes from the explorer', () => {
    const explorer = makeExplorer({ changedCount: 3 });
    setup({}, explorer);
    fireEvent.click(screen.getByTitle('Find files (Ctrl/Cmd+P)'));
    expect(explorer.openPalette).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTitle('Review changes'));
    expect(explorer.toggleChanges).toHaveBeenCalledTimes(1);
  });

  it('does not own Ctrl+P / Ctrl+B any more -- the explorer does', () => {
    const explorer = makeExplorer();
    setup({}, explorer);
    fireEvent.keyDown(document.body, { key: 'b', ctrlKey: true });
    fireEvent.keyDown(document.body, { key: 'p', ctrlKey: true });
    expect(explorer.toggleFiles).not.toHaveBeenCalled();
    expect(explorer.openPalette).not.toHaveBeenCalled();
  });
});

describe('AgentLane: the history pane lists this project\'s terminals', () => {
  it('hands the pane THIS project and the page\'s showTerminal, so a row click opens it on the Terminal surface', () => {
    setup();
    fireEvent.click(screen.getByLabelText('Show chat history'));
    expect(terminalSectionProps[terminalSectionProps.length - 1].workspaceId).toBe('ws-1');
    fireEvent.click(screen.getByTestId('terminal-section'));
    expect(surface.showTerminal).toHaveBeenCalledWith('t-7');
  });

  it('names an untitled chat by its first message, as the wire reports it (CHAT-11)', () => {
    setup({
      chats: [
        { id: 'ac-1', title: null, preview: 'tidy the gitignore', messageCount: 2, updatedAt: 1 },
        { id: 'ac-2', title: 'Release notes', preview: '', messageCount: 0, updatedAt: 2 },
      ],
    });
    fireEvent.click(screen.getByLabelText('Show chat history'));
    expect(screen.getByText('tidy the gitignore')).toBeTruthy();
    expect(screen.getByText('Release notes')).toBeTruthy();
    expect(screen.queryByText('New chat')).toBeNull();
  });

  it('mounts no terminal section while the history pane is closed', () => {
    setup();
    expect(screen.queryByTestId('terminal-section')).toBeNull();
  });
});

describe('AgentLane: a thread review sits beside the transcript (calm redesign)', () => {
  const thread = {
    id: 'th-1', title: 'Tidy gitignore', prompt: 'p', mode: 'local', status: 'needs_review',
    planFirst: false, source: 'automation', model: null, agent: 'pi', worktree: null, branch: null,
    baseBranch: null, plan: null, parentId: null, planStyle: 'text', planTasks: null,
    attemptGroup: null, createdAt: '2026-06-19T14:57:00Z', startedAt: null, endedAt: null,
    readAt: null, result: { summary: '', source: 'agent', files: 1, added: 1, removed: 0 },
    mergedDiff: null, cost: null,
  };

  it('lists a thread needing review as a row; pressing it opens the review pane with one primary action', () => {
    threadsState.data = [thread];
    setup();
    expect(screen.getByText('Tasks needing review')).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: 'Review changes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review Tidy gitignore' }));
    const pane = screen.getByRole('complementary', { name: 'Review changes' });
    expect(pane.textContent).toContain('a.txt');
    expect(screen.getByRole('button', { name: 'Mark done' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review Tidy gitignore' }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Close review' }));
    expect(screen.queryByRole('complementary', { name: 'Review changes' })).toBeNull();
  });

  it('closes the workspace Changes panel when a review opens, so one review pane sits beside the thread', () => {
    threadsState.data = [thread];
    const explorer = makeExplorer({ changesOpen: true, changedCount: 3 });
    setup({}, explorer);
    fireEvent.click(screen.getByRole('button', { name: 'Review Tidy gitignore' }));
    expect(explorer.toggleChanges).toHaveBeenCalledTimes(1);
  });

  it('lists recently settled threads behind a toggle, so a merged diff survives a reload (CODE-18)', () => {
    const merged = { ...thread, id: 'th-9', title: 'Add hello', status: 'merged', source: 'user',
      endedAt: new Date().toISOString(), mergedDiff: { base: 'main', files: [] } };
    const old = { ...thread, id: 'th-8', title: 'Ancient', status: 'merged', source: 'user',
      endedAt: '2020-01-01T00:00:00Z' };
    threadsState.data = [merged, old];
    setup();
    expect(screen.queryByRole('button', { name: 'Review Add hello' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Recently finished \(1\)/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Review Add hello' }));
    expect(screen.getByRole('complementary', { name: 'Review changes' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review Ancient' })).toBeNull();
  });

  it('on a compact width the review is a pushed screen with a back button', () => {
    installMatchMedia(true);
    threadsState.data = [thread];
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Review Tidy gitignore' }));
    const screenEl = screen.getByRole('dialog', { name: 'Review changes' });
    expect(screenEl.textContent).toContain('a.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Back to thread' }));
    expect(screen.queryByRole('dialog', { name: 'Review changes' })).toBeNull();
  });
});

