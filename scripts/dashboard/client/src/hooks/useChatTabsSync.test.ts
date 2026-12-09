// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, useReducer, type ReactNode } from 'react';

import { useChatTabsSync } from './useChatTabsSync';
import { chatTabsReducer, initialTabsState, tabKey, type ChatTab } from '../components/chat/chat-tabs';
import type { ChatProject } from '../lib/api/chat-projects';

const fetchSettings = vi.fn();
const updateSettings = vi.fn();
vi.mock('../lib/api', () => ({
  fetchSettings: (...args: unknown[]) => fetchSettings(...args),
  updateSettings: (...args: unknown[]) => updateSettings(...args),
  fetchGlobalGuardrails: vi.fn(),
  updateGlobalGuardrails: vi.fn(),
}));

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
}

/** The panel's own reducer, driven through the hook exactly as ChatPanel does. */
function usePanelTabs(projects: ChatProject[] | null, opts: { terminal?: boolean } = {}) {
  const [state, dispatch] = useReducer(chatTabsReducer, undefined, () => initialTabsState(opts));
  useChatTabsSync({ state, dispatch, projects });
  return { state, dispatch };
}

const project = (id: string, chatIds: string[]): ChatProject => ({
  id, name: id, directory: `/${id}`, kind: 'workspace', terminals: [],
  chats: chatIds.map((cid) => ({
    id: cid, title: cid, backend: 'pi', updatedAt: '2026-10-01T00:00:00Z', pinned: false, archived: false,
    preview: null, parentChatId: null, model: null, agent: null, messageCount: null, costUsd: null,
  })),
});
const agent = (workspaceId: string, chatId: string): ChatTab => ({ kind: 'agent', workspaceId, chatId });
const savedSet = {
  tabs: [{ kind: 'agent', workspaceId: 'w', chatId: 'a' }, { kind: 'agent', workspaceId: 'v', chatId: 'b' }],
  activeKey: 'agent:v/b',
};

beforeEach(() => {
  fetchSettings.mockReset().mockResolvedValue({});
  updateSettings.mockReset().mockResolvedValue({ ok: true, config: {} });
});
afterEach(() => cleanup());

describe('useChatTabsSync', () => {
  it('a fresh window adopts the saved set once settings load, and writes nothing back for it', async () => {
    fetchSettings.mockResolvedValue({ chat_tabs: savedSet });
    const { result } = renderHook(() => usePanelTabs(null), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.state.tabs.map(tabKey)).toEqual(['main', 'agent:w/a', 'agent:v/b']));
    expect(result.current.state.activeKey).toBe('agent:v/b');
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('never writes before adoption -- a fresh window must not wipe the saved set with just [main]', async () => {
    let release: (v: unknown) => void = () => {};
    fetchSettings.mockReturnValue(new Promise((r) => { release = r; }));
    const { result } = renderHook(() => usePanelTabs(null), { wrapper: makeWrapper() });
    act(() => result.current.dispatch({ type: 'open', tab: agent('x', 'early') }));
    expect(updateSettings).not.toHaveBeenCalled();
    await act(async () => { release({ chat_tabs: savedSet }); });
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    // The merged set: saved tabs, then the one opened while loading (still active).
    expect(updateSettings).toHaveBeenCalledWith({
      chat_tabs: {
        tabs: [...savedSet.tabs, { kind: 'agent', workspaceId: 'x', chatId: 'early' }],
        activeKey: 'agent:x/early',
      },
    });
  });

  it('writes on every open / activate / close after adoption', async () => {
    const { result } = renderHook(() => usePanelTabs(null), { wrapper: makeWrapper() });
    await waitFor(() => expect(fetchSettings).toHaveBeenCalled());
    // A fresh root: no chat_tabs saved, nothing to write until a tab changes.
    await act(async () => {});
    expect(updateSettings).not.toHaveBeenCalled();

    act(() => result.current.dispatch({ type: 'open', tab: agent('w', 'a') }));
    await waitFor(() => expect(updateSettings).toHaveBeenLastCalledWith({
      chat_tabs: { tabs: [{ kind: 'agent', workspaceId: 'w', chatId: 'a' }], activeKey: 'agent:w/a' },
    }));
    act(() => result.current.dispatch({ type: 'activate', key: 'main' }));
    await waitFor(() => expect(updateSettings).toHaveBeenLastCalledWith({
      chat_tabs: { tabs: [{ kind: 'agent', workspaceId: 'w', chatId: 'a' }], activeKey: 'main' },
    }));
    act(() => result.current.dispatch({ type: 'close', key: 'agent:w/a' }));
    await waitFor(() => expect(updateSettings).toHaveBeenLastCalledWith({ chat_tabs: { tabs: [], activeKey: 'main' } }));
    expect(updateSettings).toHaveBeenCalledTimes(3);
  });

  it('switching to the terminal and back writes nothing new when the saved set is unchanged', async () => {
    fetchSettings.mockResolvedValue({ chat_tabs: { tabs: [], activeKey: 'main' } });
    const { result } = renderHook(() => usePanelTabs(null), { wrapper: makeWrapper() });
    await waitFor(() => expect(fetchSettings).toHaveBeenCalled());
    await act(async () => {});
    act(() => result.current.dispatch({ type: 'open', tab: { kind: 'terminal', id: null, projectId: 'general' } }));
    act(() => result.current.dispatch({ type: 'activate', key: 'main' }));
    await act(async () => {});
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('a window that never splits (docked, phone) writes the adopted split back unchanged (split view AC8)', async () => {
    const split = { open: true, otherKey: 'agent:w/a', side: 'right' as const };
    fetchSettings.mockResolvedValue({ chat_tabs: { ...savedSet, split } });
    const { result } = renderHook(() => usePanelTabs(null), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.state.split).toEqual(split));
    expect(updateSettings).not.toHaveBeenCalled();
    act(() => result.current.dispatch({ type: 'open', tab: agent('x', 'c') }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenLastCalledWith({
      chat_tabs: {
        tabs: [...savedSet.tabs, { kind: 'agent', workspaceId: 'x', chatId: 'c' }],
        activeKey: 'agent:x/c',
        split,
      },
    });
  });

  it('prunes a restored tab whose chat is gone once the project list has loaded, and persists that', async () => {
    fetchSettings.mockResolvedValue({ chat_tabs: savedSet });
    let projects: ChatProject[] | null = null;
    const { result, rerender } = renderHook(() => usePanelTabs(projects), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.state.tabs).toHaveLength(3));
    // Not loaded yet: nothing is pruned.
    expect(updateSettings).not.toHaveBeenCalled();
    projects = [project('w', ['a']), project('v', [])];
    rerender();
    await waitFor(() => expect(result.current.state.tabs.map(tabKey)).toEqual(['main', 'agent:w/a']));
    expect(updateSettings).toHaveBeenLastCalledWith({
      chat_tabs: { tabs: [{ kind: 'agent', workspaceId: 'w', chatId: 'a' }], activeKey: 'agent:w/a' },
    });
  });
});
