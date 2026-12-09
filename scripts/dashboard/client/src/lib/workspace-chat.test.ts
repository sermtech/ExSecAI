/**
 * WHICH CHAT OF A WORKSPACE a surface opens or a spoken turn reaches when
 * nothing names one (chat UX finding V1, 2026-10-29): the chat on screen if it
 * is that workspace's; else an OPEN tab of it (the most recently updated if
 * several); else the default rule -- pinned first, then most recently UPDATED.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { pickWorkspaceChat, resolveWorkspaceChat, resolveChatByNumber, setChatPendingDiscard } from './workspace-chat';
import type { ChatProject, ChatProjectChat } from './api/chat-projects';

const fetchChatProjects = vi.fn();
const createProjectChat = vi.fn();
vi.mock('./api/chat-projects', () => ({
  GENERAL_PROJECT_ID: 'general',
  fetchChatProjects: () => fetchChatProjects(),
  createProjectChat: (id: string, backend: string) => createProjectChat(id, backend),
}));

const chat = (id: string, updatedAt: string, over: Partial<ChatProjectChat> = {}): ChatProjectChat => ({
  id, title: null, backend: 'pi', updatedAt, pinned: false, archived: false, preview: null,
  parentChatId: null, model: null, agent: null, messageCount: null, costUsd: null, ...over,
});
// Server order is newest-CREATED first; `used` is the chat last spoken in.
const W: ChatProject = {
  id: 'fw-w', name: 'Work', directory: 'E:/w', kind: 'workspace', terminals: [],
  chats: [
    chat('newest', '2026-10-29T08:00:00.000Z'),
    chat('used', '2026-10-29T09:00:00.000Z'),
    chat('older-tab', '2026-10-20T00:00:00.000Z'),
    chat('old-tab', '2026-10-10T00:00:00.000Z'),
  ],
};
const NOTHING = { displayed: null, openChats: [] };

describe('pickWorkspaceChat', () => {
  it('the chat on screen wins when it is this workspace\'s', () => {
    expect(pickWorkspaceChat(W, { displayed: { workspaceId: 'fw-w', chatId: 'old-tab' }, openChats: [] })).toBe('old-tab');
  });

  it('a chat on screen of ANOTHER workspace is ignored', () => {
    expect(pickWorkspaceChat(W, { displayed: { workspaceId: 'fw-x', chatId: 'zzz' }, openChats: [] })).toBe('used');
  });

  it('an OPEN tab of the workspace wins over its most recently updated chat', () => {
    const openChats = [{ workspaceId: 'fw-w', chatId: 'old-tab' }];
    expect(pickWorkspaceChat(W, { displayed: null, openChats })).toBe('old-tab');
  });

  it('of several open tabs, the most recently updated', () => {
    const openChats = [
      { workspaceId: 'fw-w', chatId: 'old-tab' },
      { workspaceId: 'fw-w', chatId: 'older-tab' },
      { workspaceId: 'fw-x', chatId: 'used' },
    ];
    expect(pickWorkspaceChat(W, { displayed: null, openChats })).toBe('older-tab');
  });

  it('an open tab whose chat the list does not hold is not a guess', () => {
    const openChats = [{ workspaceId: 'fw-w', chatId: 'vanished' }];
    expect(pickWorkspaceChat(W, { displayed: null, openChats })).toBe('used');
  });

  it('nothing on screen: the default rule (most recently UPDATED, not newest created)', () => {
    expect(pickWorkspaceChat(W, NOTHING)).toBe('used');
  });

  it('null when the workspace has no live chat', () => {
    expect(pickWorkspaceChat({ ...W, chats: [] }, NOTHING)).toBeNull();
  });
});

describe('resolveWorkspaceChat', () => {
  beforeEach(() => {
    fetchChatProjects.mockReset().mockResolvedValue({ projects: [W] });
    createProjectChat.mockReset().mockResolvedValue({ chat: chat('fresh', '2026-10-29T10:00:00.000Z') });
  });

  it('answers the chat on screen without reading the list', async () => {
    await expect(resolveWorkspaceChat('fw-w', { displayed: { workspaceId: 'fw-w', chatId: 'old-tab' }, openChats: [] }))
      .resolves.toBe('old-tab');
    expect(fetchChatProjects).not.toHaveBeenCalled();
  });

  it('prefers an open tab, then the default rule', async () => {
    await expect(resolveWorkspaceChat('fw-w', { displayed: null, openChats: [{ workspaceId: 'fw-w', chatId: 'old-tab' }] }))
      .resolves.toBe('old-tab');
    await expect(resolveWorkspaceChat('fw-w')).resolves.toBe('used');
  });

  it('creates a pi chat when the workspace has none', async () => {
    fetchChatProjects.mockResolvedValue({ projects: [{ ...W, chats: [] }] });
    await expect(resolveWorkspaceChat('fw-w')).resolves.toBe('fresh');
    expect(createProjectChat).toHaveBeenCalledWith('fw-w', 'pi');
  });

  it('fails loudly on an unknown workspace or an unreadable list', async () => {
    await expect(resolveWorkspaceChat('fw-nope')).rejects.toThrow(/Unknown workspace/);
    fetchChatProjects.mockResolvedValue({ projects: [{ ...W, chats: [], error: 'EACCES' }] });
    await expect(resolveWorkspaceChat('fw-w')).rejects.toThrow(/Cannot read the chats of Work: EACCES/);
    expect(createProjectChat).not.toHaveBeenCalled();
  });
});

describe('resolveChatByNumber and the discard Undo window', () => {
  const numbered: ChatProject = {
    ...W,
    chats: [chat('ac-mhc00003-c', '2026-10-29T08:00:00.000Z'), chat('ac-mhc00002-b', '2026-10-29T08:00:00.000Z'), chat('ac-mhc00001-a', '2026-10-29T08:00:00.000Z')],
  };

  beforeEach(() => fetchChatProjects.mockResolvedValue({ projects: [numbered] }));

  it('numbers the same list the badge shows: a chat pending discard is not counted, and Undo brings it back', async () => {
    expect(await resolveChatByNumber('fw-w', 2)).toEqual({ chatId: 'ac-mhc00002-b', number: 2 });
    setChatPendingDiscard('fw-w/ac-mhc00003-c', true);
    expect(await resolveChatByNumber('fw-w', 1)).toEqual({ chatId: 'ac-mhc00002-b', number: 1 });
    expect(await resolveChatByNumber('fw-w', 3)).toEqual({ error: 'out_of_range', count: 2 });
    setChatPendingDiscard('fw-w/ac-mhc00003-c', false);
    expect(await resolveChatByNumber('fw-w', 3)).toEqual({ chatId: 'ac-mhc00001-a', number: 3 });
  });
});

describe('resolveChatByNumber for General ("agent chat, chat two")', () => {
  const G: ChatProject = {
    id: 'general', name: 'General', directory: 'E:/d', kind: 'general', terminals: [],
    chats: [
      chat('chat-1700000000003-c', '2026-11-09T08:00:00.000Z', { agent: 'general-manager' }),
      chat('chat-1700000000002-b', '2026-11-09T08:00:00.000Z'),
      chat('chat-1700000000001-a', '2026-11-09T08:00:00.000Z'),
    ],
  };
  beforeEach(() => fetchChatProjects.mockResolvedValue({ projects: [G] }));

  it('numbers the General chats under the main-chat id, Chief never counted', async () => {
    expect(await resolveChatByNumber('main-chat', 1)).toEqual({ chatId: 'chat-1700000000002-b', number: 1 });
    expect(await resolveChatByNumber('main-chat', 2)).toEqual({ chatId: 'chat-1700000000001-a', number: 2 });
    expect(await resolveChatByNumber('main-chat', 3)).toEqual({ error: 'out_of_range', count: 2 });
  });
});
