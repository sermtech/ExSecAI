// @vitest-environment jsdom
/**
 * The mission page's provider OWNS which chat is on screen and binds its one
 * socket to it (2026-10-15). Before, the socket was unbound and `openChat`
 * asked the server to move a shared "viewed chat" -- two quick switches could
 * leave the server on one chat while the lane showed another, and a typed
 * prompt landed in the other agent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useEffect } from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { WorkspaceAgentProvider } from './WorkspaceAgentContext';
import { useWorkspaceAgent } from '../../hooks/useWorkspaceAgent';
import type { WorkspaceAgentSocketValue } from './workspace-agent-context-value';

interface SocketCall {
  workspaceId: string | null;
  chatId: string | null;
  onChatCreated?: (chatId: string, backend: string | null) => void;
  onChatDeleted?: (chatId: string) => void;
}
const socketCalls: SocketCall[] = [];
vi.mock('../../hooks/useWorkspaceAgentSocket', () => ({
  useWorkspaceAgentSocket: (workspaceId: string | null, options: Omit<SocketCall, 'workspaceId'>) => {
    socketCalls.push({ workspaceId, ...options });
    return { chatId: options.chatId };
  },
}));

const resolveWorkspaceChat = vi.fn(async (workspaceId: string) => `${workspaceId}-default`);
vi.mock('../../lib/workspace-chat', () => ({
  resolveWorkspaceChat: (workspaceId: string) => resolveWorkspaceChat(workspaceId),
}));

const showToast = vi.fn();
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));
vi.mock('../../hooks/useComposerScreenShare', () => ({ useComposerScreenShare: () => ({}) }));

let ctx!: WorkspaceAgentSocketValue;
function Probe() {
  const value = useWorkspaceAgent();
  useEffect(() => { ctx = value; });
  return null;
}

const lastBound = () => socketCalls[socketCalls.length - 1];
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  socketCalls.length = 0;
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('WorkspaceAgentProvider: the chat on screen', () => {
  it('opens no socket until the default chat is resolved, then binds to it', async () => {
    render(<WorkspaceAgentProvider workspaceId="fw-a"><Probe /></WorkspaceAgentProvider>);
    expect(lastBound()).toMatchObject({ workspaceId: 'fw-a', chatId: null });
    await flush();
    expect(resolveWorkspaceChat).toHaveBeenCalledWith('fw-a');
    expect(lastBound()).toMatchObject({ workspaceId: 'fw-a', chatId: 'fw-a-default' });
  });

  it('openChat re-binds the socket to that chat -- the client, not the server, picks', async () => {
    render(<WorkspaceAgentProvider workspaceId="fw-a"><Probe /></WorkspaceAgentProvider>);
    await flush();
    act(() => { ctx.openChat('ac-2'); });
    expect(lastBound().chatId).toBe('ac-2');
    // Two quick switches end on the LAST one clicked, whatever order the
    // server would have answered in.
    act(() => { ctx.openChat('ac-3'); ctx.openChat('ac-4'); });
    expect(lastBound().chatId).toBe('ac-4');
  });

  it('a chat made from this one becomes the chat on screen', async () => {
    render(<WorkspaceAgentProvider workspaceId="fw-a"><Probe /></WorkspaceAgentProvider>);
    await flush();
    act(() => { lastBound().onChatCreated?.('ac-new', 'claude-code'); });
    expect(lastBound().chatId).toBe('ac-new');
  });

  it('deleting the chat on screen falls back to the default chat again', async () => {
    render(<WorkspaceAgentProvider workspaceId="fw-a"><Probe /></WorkspaceAgentProvider>);
    await flush();
    act(() => { ctx.openChat('ac-2'); });
    resolveWorkspaceChat.mockResolvedValueOnce('ac-9');
    act(() => { lastBound().onChatDeleted?.('ac-2'); });
    expect(lastBound().chatId).toBe(null);
    await flush();
    expect(lastBound().chatId).toBe('ac-9');
  });

  it('a chat from the previous workspace never binds a socket to the next one', async () => {
    const view = render(<WorkspaceAgentProvider workspaceId="fw-a"><Probe /></WorkspaceAgentProvider>);
    await flush();
    act(() => { ctx.openChat('ac-2'); });
    view.rerender(<WorkspaceAgentProvider workspaceId="fw-b"><Probe /></WorkspaceAgentProvider>);
    expect(lastBound()).toMatchObject({ workspaceId: 'fw-b', chatId: null });
    await flush();
    expect(lastBound()).toMatchObject({ workspaceId: 'fw-b', chatId: 'fw-b-default' });
  });

  it('says so when no chat can be resolved, and opens nothing', async () => {
    resolveWorkspaceChat.mockRejectedValueOnce(new Error('Cannot read the chats of A'));
    render(<WorkspaceAgentProvider workspaceId="fw-a"><Probe /></WorkspaceAgentProvider>);
    await flush();
    expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('Cannot read the chats of A'));
    expect(lastBound().chatId).toBe(null);
  });
});
