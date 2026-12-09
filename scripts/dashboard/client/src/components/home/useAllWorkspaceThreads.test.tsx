// @vitest-environment jsdom
/**
 * CROSS-16: Home asked for every workspace's threads one request at a time
 * (~21 requests every 30s). It now asks once, `GET /api/threads?status=...`,
 * for only the states Home shows, and names each thread's workspace from the
 * workspace list it already has.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { Thread, ThreadStatus } from '../../lib/types/thread';
import { collectNeedsYou, runningThreads } from './home-model';

const ws = vi.hoisted(() => ({ useWorkspaces: vi.fn() }));
vi.mock('../../hooks/useWorkspaces', () => ws);

import { useAllWorkspaceThreads, HOME_THREAD_STATUSES } from './useAllWorkspaceThreads';

const ALL_STATUSES: ThreadStatus[] = [
  'draft', 'queued', 'planning', 'awaiting_approval', 'running', 'needs_review',
  'merged', 'done', 'failed', 'stopped', 'conflict',
];

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

function stubFetch(status: number, body: unknown) {
  const f = vi.fn().mockResolvedValue({
    ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body),
  });
  vi.stubGlobal('fetch', f);
  return f;
}

beforeEach(() => {
  ws.useWorkspaces.mockReturnValue({
    data: [{ id: 'w1', name: 'One' }, { id: 'w2', name: 'Two' }], isLoading: false, isError: false,
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('useAllWorkspaceThreads (CROSS-16)', () => {
  it('asks once across workspaces, never per workspace, and names the workspace', async () => {
    const thread = { id: 't1', title: 'Fix it', status: 'running', workspaceId: 'w2' };
    const f = stubFetch(200, [thread]);
    const { result } = renderHook(() => useAllWorkspaceThreads(), { wrapper });
    await waitFor(() => expect(result.current.threads).toHaveLength(1));
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0][0]).toBe(`/api/threads?status=${HOME_THREAD_STATUSES.join(',')}`);
    const { workspaceId: _ws, ...record } = thread;
    expect(result.current.threads[0]).toEqual({ workspaceId: 'w2', workspaceName: 'Two', thread: record });
    expect(result.current.isError).toBe(false);
    expect(result.current.isLoading).toBe(false);
  });

  it('a failed read is an error, so Home never says "nothing is waiting"', async () => {
    stubFetch(500, { error: 'boom' });
    const { result } = renderHook(() => useAllWorkspaceThreads(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.threads).toEqual([]);
  });

  it('asks for every thread state Home shows (drift guard against home-model)', () => {
    const shown = ALL_STATUSES.filter((status) => {
      const t = [{ workspaceId: 'w', workspaceName: 'W', thread: { id: 'x', title: 'x', status } as Thread }];
      return collectNeedsYou({ tasks: [], threads: t, automations: [] }).length > 0 || runningThreads(t).length > 0;
    });
    expect([...HOME_THREAD_STATUSES].sort()).toEqual([...shown].sort());
  });
});
