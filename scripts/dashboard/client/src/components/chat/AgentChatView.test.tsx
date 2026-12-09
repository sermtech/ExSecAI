// @vitest-environment jsdom
/**
 * The rostered agent's conversation rendered in the MAIN chat window -- the
 * view the chat header's switcher (and a spoken address) puts on screen.
 *
 * The two constraints this suite exists to hold:
 *
 *  - ITS SOCKET IS ITS OWN `useWorkspaceAgentSocket` INSTANCE, never the
 *    mission page's provider. `onTurnEndRef` / `onAgentEndRef` are single
 *    mutable ref slots per socket, so sharing AgentLane's socket would let this
 *    view's useChatTts silently steal AgentLane's subscription. This suite
 *    renders WITHOUT any WorkspaceAgentProvider: if the component ever reaches
 *    for the shared context, every test here throws.
 *  - ITS TTS RIDES ITS OWN SOURCE TAG. The workspace tag is shared by every
 *    workspace socket, and ChatPanel can be open ON the mission page -- two
 *    live consumers filtering on one tag would each enqueue the other's PCM
 *    and play every answer twice.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useEffect } from 'react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../../contexts/ToastContext';
import { ChatViewProvider } from '../../contexts/ChatViewContext';
import {
  makeWorkspaceAgentValue,
  makeQueryClient,
  installMatchMedia,
  installResizeObserver,
  makeMessage,
} from '../../test-utils/chat-surface-fixtures';
import type { WorkspaceAgentSocketValue } from '../workspace/workspace-agent-context-value';
import {
  CHAT_WINDOW_AGENT_TTS_SOURCE,
  CHAT_WINDOW_AGENT_SIDE_TTS_SOURCE,
  WORKSPACE_AGENT_TTS_SOURCE,
} from '../../lib/tts-event-source';
import { useChatView } from '../../hooks/useChatView';
import type { ChatComposerProps } from './ChatComposer';
import AgentChatView from './AgentChatView';

// What the component asked the socket hook for, plus the value it received.
type SocketOptions = {
  ttsSource?: string;
  chatId?: string | null;
  onChatCreated?: (id: string, backend: string | null) => void;
  onChatDeleted?: (id: string) => void;
};
const socketCalls: { workspaceId: string | null; options?: SocketOptions }[] = [];
let socketValue: WorkspaceAgentSocketValue;
vi.mock('../../hooks/useWorkspaceAgentSocket', () => ({
  useWorkspaceAgentSocket: (workspaceId: string | null, options?: SocketOptions) => {
    socketCalls.push({ workspaceId, options });
    return socketValue;
  },
}));

const composerProps: ChatComposerProps[] = [];
vi.mock('./ChatComposer', () => ({
  default: (props: ChatComposerProps) => {
    composerProps.push(props);
    return (
      <div data-testid="agent-composer">
        <textarea
          data-testid="agent-composer-input"
          value={props.input}
          onChange={(e) => props.onInputChange(e.target.value)}
          onKeyDown={props.onKeyDown}
        />
      </div>
    );
  },
}));

vi.mock('./ChatMessageList', () => ({
  default: (props: { messages: unknown[] }) => (
    <div data-testid="agent-message-list">{props.messages.length} messages</div>
  ),
}));

// Must never render: history is the panel's navigator since 2026-09-27.
vi.mock('../ChatHistoryPanel', () => ({
  default: () => <div data-testid="agent-history" />,
}));
vi.mock('../VoiceSettingsPanel', () => ({
  default: (props: { isOpen: boolean }) => (
    <div data-testid="voice-settings" data-open={String(props.isOpen)} />
  ),
}));
// pdfjs-dist at module scope needs DOMMatrix and cannot load in jsdom.
vi.mock('../../hooks/useAttachments', () => ({
  useAttachments: () => ({
    attachments: [],
    addFiles: vi.fn(),
    addImage: vi.fn(),
    removeAttachment: vi.fn(),
    clearAll: vi.fn(),
    getProcessedData: () => ({ images: [], textParts: [] }),
    hasAttachments: false,
  }),
}));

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
  playCueFile: vi.fn(async () => true),
};
vi.mock('../../hooks/useSpeechOutput', () => ({ useSpeechOutput: () => speech }));
vi.mock('../../hooks/useTtsSettings', () => ({
  useTtsSettings: () => [
    { enabled: true, backend: 'kokoro', autoPlay: true, voice: 'af', speed: 1, volume: 1 },
    vi.fn(),
  ],
}));
vi.mock('../../hooks/useSettings', () => ({
  useChimeSetting: () => ({ enabled: false, toggle: vi.fn() }),
  useSettings: () => ({ data: {} }),
  useChatVersesSetting: () => ({ value: undefined, set: vi.fn() }),
}));
vi.mock('../../hooks/useVoiceConfig', () => ({ useVoiceConfig: () => ({ language: 'en' }) }));

const callbacks = {
  onChatCreated: vi.fn(),
  onChatDeleted: vi.fn(),
  onChangesChange: vi.fn(),
  onChatListChanged: vi.fn(),
  onToggleHistory: vi.fn(),
};

function setup(
  over: Partial<WorkspaceAgentSocketValue> = {},
  viewProps: Partial<React.ComponentProps<typeof AgentChatView>> = {},
) {
  socketValue = makeWorkspaceAgentValue(over);
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <ToastProvider>
        <ChatViewProvider>
          <AgentChatView
            workspaceId="fw-work"
            chatId="ac-7"
            watching
            isMobile={false}
            showCollapsed={false}
            onClose={vi.fn()}
            historyOpen={false}
            {...callbacks}
            {...viewProps}
          />
        </ChatViewProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return socketValue;
}

beforeEach(() => {
  installMatchMedia(false);
  installResizeObserver();
  socketCalls.length = 0;
  composerProps.length = 0;
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('AgentChatView: its own socket', () => {
  it('opens its OWN socket to the workspace, tagged with the chat-window TTS source', () => {
    setup();
    expect(socketCalls.length).toBeGreaterThan(0);
    expect(socketCalls[0].workspaceId).toBe('fw-work');
    expect(socketCalls[0].options?.ttsSource).toBe(CHAT_WINDOW_AGENT_TTS_SOURCE);
  });

  it('renders without any WorkspaceAgentProvider -- the mission page owes it nothing', () => {
    // The setup deliberately mounts no workspace context. Reaching for
    // useWorkspaceAgent() would throw here and fail every test in this file.
    setup();
    expect(screen.getByTestId('agent-message-list')).toBeTruthy();
  });
});

describe('AgentChatView: TTS source isolation', () => {
  it('acts on an event tagged for the chat-window agent', () => {
    setup();
    act(() => {
      window.dispatchEvent(new CustomEvent('tts_started', {
        detail: { __ttsSource: CHAT_WINDOW_AGENT_TTS_SOURCE, ttsSessionId: 'sess-9' },
      }));
    });
    expect(speech.beginSession).toHaveBeenCalledWith('sess-9');
  });

  it('IGNORES one tagged for the mission page workspace lane', () => {
    setup();
    act(() => {
      window.dispatchEvent(new CustomEvent('tts_started', {
        detail: { __ttsSource: WORKSPACE_AGENT_TTS_SOURCE, ttsSessionId: 'sess-9' },
      }));
    });
    expect(speech.beginSession).not.toHaveBeenCalled();
  });
});

describe('AgentChatView: capability profile', () => {
  it('draws no chat/terminal tab pair -- the terminal is a main-chat capability', () => {
    setup();
    expect(screen.queryByRole('button', { name: 'Terminal' })).toBeNull();
  });

  it('keeps the panel layout controls in its kebab (desktop Close/Restore sit on the panel tab strip)', () => {
    setup();
    fireEvent.click(screen.getByLabelText('More options'));
    expect(screen.getByText('Fullscreen')).toBeTruthy();
  });

  it('reaches Voice settings from the kebab on a phone with a long chat title (2026-10-21)', () => {
    // The composer gear is hidden on phones, so this menu item is the ONLY
    // path to Voice settings in an agent chat there.
    setup({}, { title: 'y'.repeat(200), isMobile: true, showCollapsed: true });
    fireEvent.click(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByText('Voice settings'));
    expect(screen.getByTestId('voice-settings').getAttribute('data-open')).toBe('true');
  });
});

// CHAT-03 / CHAT-20 (calm fixes, 2026-10-27).
describe('AgentChatView: on a phone', () => {
  it("its title is the button that opens the panel's open-chats sheet", () => {
    const onOpenTabs = vi.fn();
    setup({}, { title: 'Redesign', isMobile: true, showCollapsed: true, onOpenTabs });
    fireEvent.click(screen.getByRole('button', { name: 'Chats: Redesign' }));
    expect(onOpenTabs).toHaveBeenCalledTimes(1);
  });

  it('keeps the model out of the phone composer; the kebab Model row opens a sheet with the list in it', () => {
    setup({}, { title: 'Redesign', isMobile: true, showCollapsed: true, onOpenTabs: vi.fn() });
    fireEvent.click(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByText(/^Model:/));
    expect(screen.getByRole('dialog', { name: 'Chat model' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Search models' })).toBeTruthy();
  });
});

// Chat UX F (U1): a project chat's header names its project and harness.
describe('AgentChatView: the identity line', () => {
  it('reads "<project> - <harness>" inside the title, following the harness', () => {
    setup({ backend: 'claude-code' }, { title: 'Redesign', subtitle: 'Anita', isMobile: true, showCollapsed: true, onOpenTabs: vi.fn() });
    const title = screen.getByRole('button', { name: 'Chats: Redesign' });
    expect(title.querySelector('[data-chat-identity]')?.textContent).toBe('Anita - Claude Code');
  });
});

// Calm D11: in a docked or floating panel this view's header IS the panel's
// one header row -- the title opens Open chats, the window controls end it.
describe('AgentChatView: the one header row on desktop', () => {
  it('the title opens the Open chats menu, and Float / Full screen / Close end the row', () => {
    const onClose = vi.fn();
    setup({}, {
      title: 'Redesign',
      openChatsMenu: () => <button type="button">Open chats row</button>,
      windowControls: { panelMode: 'docked', onToggleFullscreen: vi.fn(), onToggleMode: vi.fn(), onClose },
      onToggleFiles: vi.fn(),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Chats: Redesign' }));
    expect(screen.getByRole('menu', { name: 'Open chats' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Float panel' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeTruthy();
  });
});

describe('AgentChatView: the message column shrinks to its slot', () => {
  it('the message list wrapper carries min-w-0, or a long URL widens it under the right rail', () => {
    setup();
    expect(screen.getByTestId('agent-message-list').parentElement!.classList.contains('min-w-0')).toBe(true);
  });
});

describe('AgentChatView: one chat per view (the three-pane panel)', () => {
  it('BINDS its socket to the chat it shows', () => {
    setup();
    expect(socketCalls[0].options?.chatId).toBe('ac-7');
  });

  it('hands chat_created and chat_deleted to the panel, which owns the tabs', () => {
    setup();
    socketCalls[0].options?.onChatCreated?.('ac-8', 'pi');
    socketCalls[0].options?.onChatDeleted?.('ac-7');
    expect(callbacks.onChatCreated).toHaveBeenCalledWith('ac-8', 'pi');
    expect(callbacks.onChatDeleted).toHaveBeenCalledWith('ac-7');
  });

  it('lifts the live diff to the panel for its Changes pane', () => {
    const diff = { base: 'abc', files: [] } as unknown as NonNullable<WorkspaceAgentSocketValue['changes']>;
    setup({ changes: diff });
    expect(callbacks.onChangesChange).toHaveBeenLastCalledWith(diff);
  });

  it('draws NO history panel of its own -- the header button toggles the navigator', () => {
    setup();
    expect(screen.queryByTestId('agent-history')).toBeNull();
    fireEvent.click(screen.getByLabelText('Show chat history'));
    expect(callbacks.onToggleHistory).toHaveBeenCalledTimes(1);
  });
});

describe('AgentChatView: sending', () => {
  it('keeps the draft when the socket refuses the send', () => {
    setup({ sendPrompt: vi.fn(() => false) });
    const input = screen.getByTestId('agent-composer-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'check the deploy' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    expect(input.value).toBe('check the deploy');
  });

  it('sends typed text to the agent socket', () => {
    const socket = setup();
    const input = screen.getByTestId('agent-composer-input');
    fireEvent.change(input, { target: { value: 'check the deploy' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    expect(socket.sendPrompt).toHaveBeenCalled();
    expect((socket.sendPrompt as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('check the deploy');
  });

  it('hands the composer the socket voice bundle WHOLE', () => {
    const socket = setup();
    expect(composerProps[composerProps.length - 1].serverStt).toBe(socket.voiceSocket);
  });

  it('shows the transcript from its own socket', () => {
    setup({ messages: [makeMessage(), makeMessage({ id: 'm2' })] });
    expect(screen.getByTestId('agent-message-list').textContent).toBe('2 messages');
  });
});

describe('AgentChatView: a prompt queued by the panel (Prompts page Run -> this chat)', () => {
  function view(pendingSend: { id: number; text: string } | null, onPendingSendDone: (id: number) => void) {
    return (
      <QueryClientProvider client={makeQueryClient()}>
        <ToastProvider>
          <ChatViewProvider>
            <AgentChatView
              workspaceId="fw-work"
              chatId="ac-7"
              watching
              isMobile={false}
              showCollapsed={false}
              onClose={vi.fn()}
              historyOpen={false}
              {...callbacks}
              pendingSend={pendingSend}
              onPendingSendDone={onPendingSendDone}
            />
          </ChatViewProvider>
        </ToastProvider>
      </QueryClientProvider>
    );
  }

  it('waits for the history snapshot, which would otherwise replace the sent message on screen', () => {
    socketValue = makeWorkspaceAgentValue({ historyLoaded: false });
    const done = vi.fn();
    const { rerender } = render(view({ id: 1, text: 'summarise the repo' }, done));
    expect(socketValue.sendPrompt).not.toHaveBeenCalled();

    socketValue = { ...socketValue, historyLoaded: true };
    rerender(view({ id: 1, text: 'summarise the repo' }, done));
    expect(socketValue.sendPrompt).toHaveBeenCalledTimes(1);
    expect((socketValue.sendPrompt as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('summarise the repo');
    expect(done).toHaveBeenCalledWith(1);
  });

  it('a refused send keeps the words in the composer instead of losing them', () => {
    socketValue = makeWorkspaceAgentValue({ sendPrompt: vi.fn(() => false) });
    const done = vi.fn();
    render(view({ id: 2, text: 'summarise the repo' }, done));
    expect((screen.getByTestId('agent-composer-input') as HTMLTextAreaElement).value).toBe('summarise the repo');
    expect(done).toHaveBeenCalledWith(2);
  });
});

describe('AgentChatView: draft handed to the panel (unmounted on a tab switch, so it cannot keep its own)', () => {
  it('seeds the composer from initialDraft on mount', () => {
    setup({}, { initialDraft: 'half-typed idea' });
    expect((screen.getByTestId('agent-composer-input') as HTMLTextAreaElement).value).toBe('half-typed idea');
  });

  it('reports every keystroke to onDraftChange, so the panel\'s Map stays current before this view unmounts', () => {
    const onDraftChange = vi.fn();
    setup({}, { onDraftChange });
    fireEvent.change(screen.getByTestId('agent-composer-input'), { target: { value: 'still typing' } });
    expect(onDraftChange).toHaveBeenLastCalledWith('still typing');
  });

  it('clears the draft (reports an empty string) once the message is sent', () => {
    const onDraftChange = vi.fn();
    setup({}, { onDraftChange });
    const input = screen.getByTestId('agent-composer-input');
    fireEvent.change(input, { target: { value: 'check the deploy' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    expect(onDraftChange).toHaveBeenLastCalledWith('');
  });
});

// Split view (docs/plans/2026-10-30-chat-split-view.md AC5): the pane beside
// the focused one is visible and typeable, but owns no mic, never speaks, and
// never takes dictation.
describe('AgentChatView: the passive pane of a split', () => {
  it('draws no mic and is no headset target; the focused pane keeps both', () => {
    setup({}, { passive: true });
    const passive = composerProps[composerProps.length - 1];
    expect(passive.voice).toBe(false);
    expect(passive.serverStt).toBeUndefined();
    expect(passive.headsetTarget).toBe(false);
    cleanup();
    composerProps.length = 0;
    const socket = setup();
    const focused = composerProps[composerProps.length - 1];
    expect(focused.voice).toBe(true);
    expect(focused.serverStt).toBe(socket.voiceSocket);
    expect(focused.headsetTarget).toBe(true);
  });

  it("rides the TTS source it is given, and ignores the focused pane's audio", () => {
    setup({}, { passive: true, ttsSource: CHAT_WINDOW_AGENT_SIDE_TTS_SOURCE });
    expect(socketCalls[0].options?.ttsSource).toBe(CHAT_WINDOW_AGENT_SIDE_TTS_SOURCE);
    act(() => {
      window.dispatchEvent(new CustomEvent('tts_started', {
        detail: { __ttsSource: CHAT_WINDOW_AGENT_TTS_SOURCE, ttsSessionId: 'sess-9' },
      }));
    });
    expect(speech.beginSession).not.toHaveBeenCalled();
  });

  it('two panes of ONE project: dictation lands in the focused one only', () => {
    socketValue = makeWorkspaceAgentValue({});
    const ctxRef: { current: ReturnType<typeof useChatView> | null } = { current: null };
    function Probe() {
      const value = useChatView();
      useEffect(() => { ctxRef.current = value; });
      return null;
    }
    const common = { workspaceId: 'fw-work', watching: true, isMobile: false, showCollapsed: false, onClose: vi.fn(), historyOpen: false, ...callbacks };
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <ToastProvider>
          <ChatViewProvider>
            <Probe />
            <AgentChatView chatId="ac-7" {...common} />
            <AgentChatView chatId="ac-8" passive ttsSource={CHAT_WINDOW_AGENT_SIDE_TTS_SOURCE} {...common} />
          </ChatViewProvider>
        </ToastProvider>
      </QueryClientProvider>,
    );
    act(() => { ctxRef.current!.setView({ kind: 'agent', workspaceId: 'fw-work' }); });
    act(() => { ctxRef.current!.seedDisplayedComposer('hello'); });
    const [focused, passive] = screen.getAllByTestId('agent-composer-input') as HTMLTextAreaElement[];
    expect(focused.value).toBe('hello');
    expect(passive.value).toBe('');
  });
});
