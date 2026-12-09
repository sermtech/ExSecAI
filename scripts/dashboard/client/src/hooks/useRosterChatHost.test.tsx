// @vitest-environment jsdom
/**
 * The selected-plus-settling socket host, observed from outside.
 *
 * Two things are pinned here. The SETTLING lifecycle: a socket whose agent is
 * still finishing a turn stays held after the view moves away, and is released
 * when it idles -- closing it early drops the reply AND re-arms the wake
 * detector into the app's own voice. And the OBSERVER seam: busy transitions
 * and message counts flow up to the badge bookkeeping, with `onAgentSettled`
 * firing exactly on the busy -> idle edge so the replyFinished cue plays once
 * per finished answer, never on mount and never per render.
 *
 * The mocked socket is REACTIVE (useSyncExternalStore) because that is how the
 * real one behaves: state changes originate inside the socket hook and
 * re-render its own component. Driving them through a parent rerender alone
 * would be blocked by the host's memoized element array -- an artifact of the
 * harness, not a behavior of the host.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useEffect, useSyncExternalStore } from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { useRosterChatHost, type UseRosterChatHostResult, type RosterChatHostObserver, type RosterTarget } from './useRosterChatHost';
import { MAIN_CHAT_WORKSPACE_ID } from '../lib/voiceRouting';
import type { VoiceRoutingAgent } from '../lib/voiceDefaults';

interface FakeSocketState {
  agentPhase: string;
  isStreaming: boolean;
  messages: { id: string }[];
  isConnected: boolean;
}

// Keyed `<workspaceId>/<chatId>`: every socket is bound to one chat.
const socketState = new Map<string, Partial<FakeSocketState>>();
const sendPrompt = vi.fn((..._args: unknown[]) => true);
/** The socket each sendPrompt went down, in order. */
const promptedOn: string[] = [];
/** Every socket key ever mounted, and the ones mounted now. */
const opened = new Set<string>();
const live = new Set<string>();

/** Every rewind a socket was asked for, as `<key> <messageId>`. */
const rewound: string[] = [];
/** Each socket's onRewoundPromptRef, so a test can play the server's answer. */
const rewoundRefs = new Map<string, { current: ((prompt: string) => void) | null }>();

// The API below the REAL resolver (lib/workspace-chat), so the host is tested
// with the one picker it shares with ChatPanel.
const listChat = (id: string, updatedAt: string) => ({
  id, title: null, backend: 'pi', updatedAt, pinned: false, archived: false, preview: null,
  parentChatId: null, model: null, agent: null, messageCount: null, costUsd: null,
});
const fetchChatProjects = vi.fn(async () => ({
  projects: [{
    id: 'fw-personal', name: 'Personal', directory: 'E:/p', kind: 'workspace', terminals: [],
    // Server order is newest-created first; p-used was spoken in last.
    chats: [listChat('p-new', '2026-10-29T08:00:00.000Z'), listChat('p-used', '2026-10-29T09:00:00.000Z'),
      listChat('p-tab', '2026-10-01T00:00:00.000Z')],
  }],
}));
vi.mock('../lib/api/chat-projects', () => ({
  fetchChatProjects: () => fetchChatProjects(),
  createProjectChat: vi.fn(async () => { throw new Error('the test list always has a chat'); }),
}));

// One version counter for every fake socket; bumping it re-renders them all,
// the way the real hook's own setState would.
const listeners = new Set<() => void>();
let version = 0;
function bumpSockets() {
  version++;
  for (const notify of [...listeners]) notify();
}

let mintedIds = 0;
vi.mock('./useWorkspaceAgentSocket', () => ({
  newMessageId: () => `msg-test-${++mintedIds}`,
  useWorkspaceAgentSocket: (workspaceId: string, options: { chatId: string | null }) => {
    const key = `${workspaceId}/${options.chatId}`;
    opened.add(key);
    useEffect(() => {
      live.add(key);
      return () => { live.delete(key); };
    }, [key]);
    useSyncExternalStore(
      (notify) => {
        listeners.add(notify);
        return () => listeners.delete(notify);
      },
      () => version,
    );
    if (!rewoundRefs.has(key)) rewoundRefs.set(key, { current: null });
    return {
      sendPrompt: (...args: unknown[]) => { promptedOn.push(key); return sendPrompt(...args); },
      rewindToMessage: (messageId: string) => { rewound.push(`${key} ${messageId}`); },
      onRewoundPromptRef: rewoundRefs.get(key),
      isConnected: socketState.get(key)?.isConnected ?? true,
      agentPhase: socketState.get(key)?.agentPhase ?? 'idle',
      isStreaming: socketState.get(key)?.isStreaming ?? false,
      messages: socketState.get(key)?.messages ?? [],
    };
  },
}));

const ROSTER = [
  { phrase: 'agent work', workspaceId: 'fw-work' },
  { phrase: 'agent personal', workspaceId: 'fw-personal' },
];

let host!: UseRosterChatHostResult;
const NO_TABS: RosterTarget[] = [];
function Host({ roster: agents = ROSTER, displayed, observer, openChats = NO_TABS }: {
  roster?: readonly VoiceRoutingAgent[];
  displayed: RosterTarget | null;
  observer?: RosterChatHostObserver;
  openChats?: readonly RosterTarget[];
}) {
  const roster = useRosterChatHost(agents, displayed, observer, openChats);
  // Captured in an effect, not during render (React compiler rule).
  useEffect(() => { host = roster; });
  return <>{roster.sockets}</>;
}

const WORK_A: RosterTarget = { workspaceId: 'fw-work', chatId: 'ac-a' };
const WORK_B: RosterTarget = { workspaceId: 'fw-work', chatId: 'ac-b' };

beforeEach(() => {
  socketState.clear();
  listeners.clear();
  promptedOn.length = 0;
  opened.clear();
  live.clear();
  rewound.length = 0;
  rewoundRefs.clear();
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('useRosterChatHost: settling lifecycle', () => {
  it('keeps a busy socket held after the view moves away, and releases it on idle', () => {
    socketState.set('fw-work/ac-a', { agentPhase: 'streaming', isStreaming: true });
    const view = render(<Host displayed={WORK_A} />);
    expect(host.heldIds).toContain('fw-work');

    // The view moves to the main chat mid-answer: the socket must survive.
    view.rerender(<Host displayed={null} />);
    expect(host.heldIds).toContain('fw-work');

    // The turn settles: nothing holds it any more.
    socketState.set('fw-work/ac-a', { agentPhase: 'idle', isStreaming: false });
    act(() => bumpSockets());
    expect(host.heldIds).not.toContain('fw-work');
  });
});

describe('useRosterChatHost: the observer seam', () => {
  it('forwards busy transitions and fires onAgentSettled on the busy -> idle edge only', () => {
    const observer = { onBusyChange: vi.fn(), onAgentSettled: vi.fn() };
    render(<Host displayed={WORK_A} observer={observer} />);

    // Mounting an idle socket is not a finished answer.
    expect(observer.onAgentSettled).not.toHaveBeenCalled();

    socketState.set('fw-work/ac-a', { agentPhase: 'streaming', isStreaming: true });
    act(() => bumpSockets());
    expect(observer.onBusyChange).toHaveBeenCalledWith('fw-work', true);
    expect(observer.onAgentSettled).not.toHaveBeenCalled();

    socketState.set('fw-work/ac-a', { agentPhase: 'idle', isStreaming: false });
    act(() => bumpSockets());
    expect(observer.onAgentSettled).toHaveBeenCalledTimes(1);
    expect(observer.onAgentSettled).toHaveBeenCalledWith('fw-work');

    // Staying idle re-fires nothing.
    act(() => bumpSockets());
    expect(observer.onAgentSettled).toHaveBeenCalledTimes(1);
  });

  it('forwards message counts so the unread badge can see growth', () => {
    const observer = { onMessageCount: vi.fn() };
    socketState.set('fw-work/ac-a', { messages: [{ id: 'm1' }] });
    render(<Host displayed={WORK_A} observer={observer} />);
    expect(observer.onMessageCount).toHaveBeenCalledWith('fw-work', 1);

    socketState.set('fw-work/ac-a', { messages: [{ id: 'm1' }, { id: 'm2' }] });
    act(() => bumpSockets());
    expect(observer.onMessageCount).toHaveBeenCalledWith('fw-work', 2);
  });
});

// Regression (2026-10-15): a spoken turn to an agent went to the workspace's
// DEFAULT chat through an unbound socket, whatever chat of that project was on
// screen. Every socket is now bound, and the host names the chat.
describe('useRosterChatHost: which chat a spoken turn reaches', () => {
  it('delivers to the DISPLAYED chat of the workspace, not a default', async () => {
    render(<Host displayed={WORK_B} />);
    let delivered: boolean | undefined;
    await act(async () => { delivered = await host.deliverToAgent('fw-work', 'for the chat on screen'); });
    expect(delivered).toBe(true);
    expect(promptedOn).toEqual(['fw-work/ac-b']);
    expect(fetchChatProjects).not.toHaveBeenCalled();
  });

  it('resolves the chat of an agent that is NOT displayed before warming its socket', async () => {
    render(<Host displayed={WORK_A} />);
    // Two acts: the first lets the resolved chat's socket MOUNT (act flushes
    // renders only when its callback returns; the browser does not wait).
    let pendingDelivery!: Promise<boolean>;
    await act(async () => {
      pendingDelivery = host.deliverToAgent('fw-personal', 'hello');
      await new Promise((r) => setTimeout(r, 0));
    });
    let delivered: boolean | undefined;
    await act(async () => { delivered = await pendingDelivery; });
    expect(delivered).toBe(true);
    // The chat last spoken in -- not the newest created (V1, 2026-10-29).
    expect(promptedOn).toEqual(['fw-personal/p-used']);
    expect([...opened].some((k) => k.endsWith('/null'))).toBe(false);
  });

  it('an OPEN tab of a workspace not on screen wins over its most recently updated chat', async () => {
    render(<Host displayed={WORK_A} openChats={[{ workspaceId: 'fw-personal', chatId: 'p-tab' }]} />);
    let pendingDelivery!: Promise<boolean>;
    await act(async () => {
      pendingDelivery = host.deliverToAgent('fw-personal', 'hello');
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => { await pendingDelivery; });
    expect(promptedOn).toEqual(['fw-personal/p-tab']);
  });

  it('delivers nothing when the chat cannot be resolved', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchChatProjects.mockRejectedValueOnce(new Error('list unreadable'));
    render(<Host displayed={null} />);
    let delivered: boolean | undefined;
    await act(async () => { delivered = await host.deliverToAgent('fw-personal', 'hello'); });
    expect(delivered).toBe(false);
    expect(promptedOn).toEqual([]);
    err.mockRestore();
  });

  it('reports false when the socket refuses the send', async () => {
    sendPrompt.mockReturnValueOnce(false);
    render(<Host displayed={WORK_A} />);
    let delivered: boolean | undefined;
    await act(async () => { delivered = await host.deliverToAgent('fw-work', 'x'); });
    expect(delivered).toBe(false);
  });

  it("keeps a busy chat's socket when the display moves to ANOTHER chat of the same workspace", () => {
    socketState.set('fw-work/ac-a', { agentPhase: 'streaming', isStreaming: true });
    const view = render(<Host displayed={WORK_A} />);
    view.rerender(<Host displayed={WORK_B} />);
    expect([...live].sort()).toEqual(['fw-work/ac-a', 'fw-work/ac-b']);
    expect(host.heldIds).toEqual(['fw-work']);
  });
});

describe('useRosterChatHost: the main-chat sentinel', () => {
  // A roster entry may point at the RESERVED main-chat id. There is no
  // workspace agent behind it -- delivery goes down the always-mounted chat
  // socket instead -- so the host must neither open a socket for it nor claim
  // it can deliver to it.
  const WITH_MAIN = [...ROSTER, { phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID }];

  it('never opens a socket for the sentinel and refuses to deliver to it', async () => {
    render(<Host roster={WITH_MAIN} displayed={null} />);

    let delivered: boolean | undefined;
    await act(async () => {
      delivered = await host.deliverToAgent(MAIN_CHAT_WORKSPACE_ID, 'what time is it');
    });
    expect(delivered).toBe(false);
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(host.heldIds).not.toContain(MAIN_CHAT_WORKSPACE_ID);
  });

  it('still delivers to a real rostered agent when the sentinel is rostered beside it', async () => {
    render(<Host roster={WITH_MAIN} displayed={WORK_A} />);

    let delivered: boolean | undefined;
    await act(async () => {
      delivered = await host.deliverToAgent('fw-work', 'do the thing');
    });
    expect(delivered).toBe(true);
    expect(sendPrompt).toHaveBeenCalledWith('do the thing', undefined, undefined, { phoenix: true, messageId: expect.stringMatching(/^msg-/) });
  });
});

describe('useRosterChatHost: a voice send can be undone (chat UX C, 2026-10-29)', () => {
  it('sends with a minted message id and records {workspace, chat, message} for the delivered workspace', async () => {
    render(<Host displayed={WORK_B} />);
    expect(host.sentTo('fw-work')).toBeNull();
    await act(async () => { await host.deliverToAgent('fw-work', 'undo me'); });
    const sent = host.sentTo('fw-work');
    expect(sent).toEqual({ workspaceId: 'fw-work', chatId: 'ac-b', messageId: expect.stringMatching(/^msg-/) });
    expect(sendPrompt).toHaveBeenCalledWith('undo me', undefined, undefined, { phoenix: true, messageId: sent!.messageId });
  });

  it('records nothing for a refused send', async () => {
    sendPrompt.mockReturnValueOnce(false);
    render(<Host displayed={WORK_B} />);
    await act(async () => { await host.deliverToAgent('fw-work', 'x'); });
    expect(host.sentTo('fw-work')).toBeNull();
  });

  it("undoSend rewinds THAT message on THAT chat's socket", async () => {
    render(<Host displayed={WORK_B} />);
    await act(async () => { await host.deliverToAgent('fw-work', 'undo me'); });
    const sent = host.sentTo('fw-work')!;
    expect(host.undoSend(sent)).toBe(true);
    expect(rewound).toEqual([`fw-work/ac-b ${sent.messageId}`]);
  });

  it("undoSend is false -- nothing rewound -- when that chat's socket is gone", async () => {
    const view = render(<Host displayed={WORK_B} />);
    await act(async () => { await host.deliverToAgent('fw-work', 'undo me'); });
    const sent = host.sentTo('fw-work')!;
    view.rerender(<Host displayed={null} />);
    expect(live.has('fw-work/ac-b')).toBe(false);
    expect(host.undoSend(sent)).toBe(false);
    expect(rewound).toEqual([]);
  });

  it('reports the rewound words with their chat, for the composer', () => {
    const onRewound = vi.fn();
    render(<Host displayed={WORK_B} observer={{ onRewound }} />);
    act(() => { rewoundRefs.get('fw-work/ac-b')!.current?.('the words back'); });
    expect(onRewound).toHaveBeenCalledWith(WORK_B, 'the words back');
  });
});
