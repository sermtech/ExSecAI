// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useChatProjects } from './useChatProjects';
import type { ChatActivityMap } from './useChatActivity';

const fetchChatProjects = vi.fn();
vi.mock('../lib/api/chat-projects', () => ({ fetchChatProjects: () => fetchChatProjects() }));

const LIST = {
  projects: [{
    id: 'w', name: 'w', directory: 'E:/w', kind: 'workspace', terminals: [],
    chats: [{ id: 'a', title: 'A', backend: 'pi', updatedAt: '2026-09-27T10:00:00.000Z', pinned: false, archived: false, preview: null, parentChatId: null }],
  }],
};

const row = (chatId: string): ChatActivityMap[string] => ({
  workspaceId: 'w', chatId, state: 'running', startedAt: 1, lastAction: null, harness: 'pi', title: null, errorText: null,
});

function wrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  fetchChatProjects.mockReset();
  fetchChatProjects.mockResolvedValue(LIST);
});

describe('useChatProjects', () => {
  it('loads the project list', async () => {
    const { result } = renderHook(() => useChatProjects({ activity: {}, chatListVersion: 0 }), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.projects).toHaveLength(1));
    expect(fetchChatProjects).toHaveBeenCalledTimes(1);
  });

  it('refetches when the main socket reports chat_list_updated', async () => {
    const { result, rerender } = renderHook(
      ({ v }) => useChatProjects({ activity: {}, chatListVersion: v }),
      { wrapper: wrapper(), initialProps: { v: 0 } },
    );
    await waitFor(() => expect(result.current.projects).toHaveLength(1));
    rerender({ v: 1 });
    await waitFor(() => expect(fetchChatProjects).toHaveBeenCalledTimes(2));
  });

  it('refetches ONCE when activity names a chat the list does not contain', async () => {
    const { result, rerender } = renderHook(
      ({ activity }) => useChatProjects({ activity, chatListVersion: 0 }),
      { wrapper: wrapper(), initialProps: { activity: { 'w/a': row('a') } as ChatActivityMap } },
    );
    await waitFor(() => expect(result.current.projects).toHaveLength(1));
    expect(fetchChatProjects).toHaveBeenCalledTimes(1);

    rerender({ activity: { 'w/a': row('a'), 'w/new': row('new') } });
    await waitFor(() => expect(fetchChatProjects).toHaveBeenCalledTimes(2));

    // The list still lacks w/new (the store has not written it); a later
    // snapshot must not loop.
    rerender({ activity: { 'w/a': row('a'), 'w/new': { ...row('new'), lastAction: 'Bash ls' } } });
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchChatProjects).toHaveBeenCalledTimes(2);
  });

  it('refresh() refetches on demand', async () => {
    const { result } = renderHook(() => useChatProjects({ activity: {}, chatListVersion: 0 }), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.projects).toHaveLength(1));
    result.current.refresh();
    await waitFor(() => expect(fetchChatProjects).toHaveBeenCalledTimes(2));
  });
});
