// @vitest-environment jsdom
/**
 * Characterization suite for AgentDock -- Phase 0 of the chat-surface
 * consolidation (docs/plans/2026-08-09-chat-surface-consolidation-design.md).
 *
 * AgentDock had NO test file before this. Neither did AgentLane or ChatPanel.
 * That is the whole reason Phase 0 exists: the consolidation moves ~450 lines of
 * handler logic out of three surfaces into shared hooks, and there was nothing
 * anywhere asserting what those handlers currently DO.
 *
 * Design note on what is asserted. The two shared leaves (ChatMessageList,
 * ChatComposer) are replaced by prop-capturing stubs rather than rendered. That
 * is deliberate and is not a shortcut:
 *
 *   - Both already have their own suites, so rendering them again tests them
 *     twice and this surface once.
 *   - The thing the refactor actually changes is the CONTRACT between a surface
 *     and those leaves -- which props it hands over, computed how. Capturing the
 *     props pins exactly that, and a full DOM render would pin it only
 *     indirectly, through whatever the leaf happens to paint.
 *   - The mic is the sharp case. ChatInputBar renders VoiceInput
 *     unconditionally and the refusal happens at PRESS time inside the STT
 *     hook, which needs real audio APIs. `serverStt === undefined` is a wiring
 *     fact, not a DOM fact, so a DOM test could not see the dock's documented
 *     no-voice state at all. The prop capture can, and Phase 4 deliberately
 *     flips it.
 *
 * The header IS rendered for real, because it is this component's own JSX.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { ChatComposerProps } from '../../chat/ChatComposer';
import type { ChatMessageListProps } from '../../chat/ChatMessageList';
import { WorkspaceHarness } from '../../../test-utils/ChatSurfaceHarness';
import {
  makeWorkspaceAgentValue,
  makeMessage,
  installMatchMedia,
} from '../../../test-utils/chat-surface-fixtures';
import type { WorkspaceAgentSocketValue } from '../workspace-agent-context-value';
import { DEFAULT_DOCK_STATE, type DockState } from './useDockState';
import AgentDock from './AgentDock';

// --- Prop capture for the two shared leaves -------------------------------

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

// VoiceSettingsPanel opens a portal full of unrelated hooks (voice config
// fetches, wake tuning). The dock's contract with it is "mounted, closed".
vi.mock('../../VoiceSettingsPanel', () => ({
  default: (props: { isOpen: boolean }) => (
    <div data-testid="voice-settings" data-open={String(props.isOpen)} />
  ),
}));

// The file list is fetched lazily on '@' and is not part of any assertion here.
vi.mock('../../../hooks/useWorkspaceFileList', () => ({
  useWorkspaceFileList: () => [],
}));

/**
 * useAttachments must be faked: it imports pdfjs-dist at module scope, which
 * touches DOMMatrix and so cannot load in jsdom at all. Kept CONTROLLABLE
 * rather than hollow, because the attachment merge inside handleSend (images +
 * textParts + the fallback prompt) is real contract that moves in Phase 1.
 */
const attachState = {
  images: [] as unknown[],
  textParts: [] as string[],
  hasAttachments: false,
  clearAll: vi.fn(),
};

vi.mock('../../../hooks/useAttachments', () => ({
  useAttachments: () => ({
    attachments: [],
    addFiles: vi.fn(),
    addImage: vi.fn(),
    removeAttachment: vi.fn(),
    clearAll: attachState.clearAll,
    getProcessedData: () => ({ images: attachState.images, textParts: attachState.textParts }),
    hasAttachments: attachState.hasAttachments,
  }),
}));

/** The latest props handed to each leaf -- the surface re-renders often. */
const lastComposer = () => composerProps[composerProps.length - 1];
const lastMessageList = () => messageListProps[messageListProps.length - 1];

// --- Harness ---------------------------------------------------------------

function makeDock(over: Partial<DockState> = {}) {
  return {
    ...DEFAULT_DOCK_STATE,
    open: true,
    ...over,
    openDock: vi.fn(),
    closeDock: vi.fn(),
    toggleOpen: vi.fn(),
    setCollapsed: vi.fn(),
    setMode: vi.fn(),
    setWidth: vi.fn(),
    setFloat: vi.fn(),
    setMaximized: vi.fn(),
    toggleMaximized: vi.fn(),
  };
}

function setup(opts: {
  agent?: Partial<WorkspaceAgentSocketValue>;
  dock?: Partial<DockState>;
  transformOutgoing?: (text: string) => string;
  workspaceId?: string;
} = {}) {
  const agent = makeWorkspaceAgentValue(opts.agent);
  const dock = makeDock(opts.dock);
  render(
    <WorkspaceHarness agent={agent}>
      <AgentDock
        dock={dock}
        stagedContext={[]}
        onClearContext={vi.fn()}
        surfaceSize={{ width: 1200, height: 800 }}
        workspaceId={opts.workspaceId ?? 'ws-1'}
        transformOutgoing={opts.transformOutgoing}
      />
    </WorkspaceHarness>,
  );
  return { agent, dock };
}

/** Type a value and press Enter, the way the composer's own keydown does. */
function typeAndSend(text: string) {
  const input = screen.getByTestId('composer-input');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
}

beforeEach(() => {
  // Desktop: the dock's docked mode. Its sheet mode is covered by dockGeometry's
  // own suite plus the surfaceSize branch, not by faking a compact viewport here.
  installMatchMedia(false);
  composerProps.length = 0;
  messageListProps.length = 0;
  attachState.images = [];
  attachState.textParts = [];
  attachState.hasAttachments = false;
  attachState.clearAll = vi.fn();
});
afterEach(cleanup);

// --- The invariants --------------------------------------------------------

describe('AgentDock: voice', () => {
  /**
   * FLIPPED as promised. This used to assert serverStt was absent, with a note
   * saying Phase 4 would reverse it; the dock now has a real microphone.
   *
   * What matters is that the socket is passed WHOLE. It carries `captureClaim`,
   * which arbitrates this connection's single server-side STT stream between
   * the microphones on it -- AgentLane's, the terminal's, and now this one. A
   * hand-assembled bundle is one that can leave the claim out, and then two
   * mics stream into the same turn with nothing reporting it.
   */
  it('hands the composer the workspace voice socket, claim included', () => {
    const { agent } = setup();
    expect(lastComposer().serverStt).toBe(agent.voiceSocket);
  });

  /**
   * STT only. The dock deliberately does NOT mount useChatTts, and that is a
   * safety property rather than an omission: `onTurnEndRef`/`onAgentEndRef` are
   * SINGLE mutable-ref slots on the SHARED workspace socket, so a second writer
   * would silently steal AgentLane's subscription. The two are mutually
   * exclusive tabs today, but relying on that is relying on a tab switcher; not
   * mounting a second writer at all needs no such assumption.
   */
  it('mounts no TTS, so it cannot steal the shared socket ref slots', () => {
    const { agent } = setup();
    expect(agent.onAgentEndRef.current).toBeNull();
    expect(agent.onTurnEndRef.current).toBeNull();
    expect(agent.startTts).not.toHaveBeenCalled();
  });

  it('still offers the voice settings panel, mounted closed', () => {
    setup();
    expect(screen.getByTestId('voice-settings').getAttribute('data-open')).toBe('false');
  });
});

describe('AgentDock: sending', () => {
  it('keeps the draft when the socket refuses the send', () => {
    setup({ agent: { sendPrompt: vi.fn(() => false) } });
    typeAndSend('refactor the header');
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe('refactor the header');
  });

  it('sends the typed text through the shared socket', () => {
    const { agent } = setup();
    typeAndSend('refactor the header');
    expect(agent.sendPrompt).toHaveBeenCalledWith('refactor the header', undefined);
  });

  it('trims and refuses an empty send', () => {
    const { agent } = setup();
    typeAndSend('   ');
    expect(agent.sendPrompt).not.toHaveBeenCalled();
  });

  it('applies transformOutgoing to the text, and only at send time', () => {
    const transformOutgoing = vi.fn((t: string) => `[grounded] ${t}`);
    const { agent } = setup({ transformOutgoing });
    typeAndSend('what is this');
    expect(agent.sendPrompt).toHaveBeenCalledWith('[grounded] what is this', undefined);
    // The composer never showed the transformed text -- the user typed the raw
    // version and the grounding is invisible to them.
    expect(transformOutgoing).toHaveBeenCalledTimes(1);
  });

  it('clears the composer after a send', () => {
    setup();
    typeAndSend('something');
    expect(lastComposer().input).toBe('');
  });

  it('does not send on shift+Enter', () => {
    const { agent } = setup();
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: 'line one' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(agent.sendPrompt).not.toHaveBeenCalled();
  });

  it('aborts on ctrl+c while streaming, and does nothing while idle', () => {
    const { agent } = setup({ agent: { isStreaming: true } });
    fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'c', ctrlKey: true });
    expect(agent.abort).toHaveBeenCalled();

    cleanup();
    composerProps.length = 0;
    const idle = setup({ agent: { isStreaming: false } });
    fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'c', ctrlKey: true });
    expect(idle.agent.abort).not.toHaveBeenCalled();
  });
});

describe('AgentDock: transcript', () => {
  it('shows the empty state instead of the message list when there is nothing yet', () => {
    setup();
    expect(screen.getByText('Talk to your agent')).toBeTruthy();
    expect(screen.queryByTestId('message-list')).toBeNull();
  });

  it('shows the message list once there are messages', () => {
    setup({ agent: { messages: [makeMessage()] } });
    expect(screen.getByTestId('message-list')).toBeTruthy();
    expect(screen.queryByText('Talk to your agent')).toBeNull();
  });

  it('forwards the streaming state to the list, and offers no rewind affordance', () => {
    setup({
      agent: { messages: [makeMessage()], isStreaming: true, currentStreamText: 'partial' },
    });
    const props = lastMessageList();
    expect(props.isStreaming).toBe(true);
    expect(props.currentStreamText).toBe('partial');
    // The dock is a scoped chat: no rewind, unlike AgentLane.
    expect(props.onRewindToMessage).toBeUndefined();
    // And no TTS, so no per-message play control.
    expect(props.onPlayMessage).toBeUndefined();
  });
});

describe('AgentDock: header', () => {
  /**
   * Labels changed when the dock adopted ChatSurfaceHeader: the shell writes
   * "Claude Code" where the dock's hand-rolled header wrote "Claude", and its
   * model control is a ModelPicker rather than a popover trigger showing the
   * raw spec. The BEHAVIOUR asserted is unchanged -- clicking the inactive
   * backend switches, clicking the active one does not.
   */
  it('renders both backend pills and switches only on the inactive one', () => {
    const { agent } = setup({ agent: { backend: 'pi' } });
    fireEvent.click(screen.getByText('Pi'));
    expect(agent.setBackend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Claude'));
    expect(agent.setBackend).toHaveBeenCalledWith('claude-code');
  });

  it('shows the model control, labelled Default when nothing is pinned', () => {
    setup({ agent: { model: null } });
    expect(screen.getByText('Default')).toBeTruthy();
  });

  it('resets the session from the header', () => {
    const { agent } = setup();
    fireEvent.click(screen.getByLabelText('New session'));
    expect(agent.reset).toHaveBeenCalled();
  });

  it('collapses to a rail, and the rail expands again', () => {
    const { dock } = setup();
    fireEvent.click(screen.getByLabelText('Collapse chat panel'));
    expect(dock.setCollapsed).toHaveBeenCalledWith(true);

    cleanup();
    const collapsed = setup({ dock: { collapsed: true } });
    expect(screen.queryByTestId('composer')).toBeNull();
    fireEvent.click(screen.getByLabelText('Show chat panel'));
    expect(collapsed.dock.setCollapsed).toHaveBeenCalledWith(false);
  });

  it('collapses on Escape', () => {
    const { dock } = setup();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(dock.setCollapsed).toHaveBeenCalledWith(true);
  });
});
