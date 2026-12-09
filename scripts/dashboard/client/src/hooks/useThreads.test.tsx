// @vitest-environment jsdom
/**
 * CODE-15: after "Approve and merge" the open file tree still showed the
 * pre-merge files until a reload. A merge (and Mark done, which settles a
 * local thread whose edits are already in place) rewrites the workspace, so the
 * workspace's file tree and open file contents are refetched.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ToastContext } from '../contexts/toast-context-value';

const listThreads = vi.hoisted(() => vi.fn());
vi.mock('../lib/api/threads', () => ({
  listThreads,
  mergeThread: vi.fn(async () => ({ id: 'th-1', status: 'merged' })),
  markThreadDone: vi.fn(async () => ({ id: 'th-1', status: 'done' })),
}));

import { useThreadCommands, useThreads } from './useThreads';
import { ApiError } from '../lib/api/base';

function wrapper(qc: QueryClient) {
  return function W({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={qc}>
        <ToastContext.Provider value={{ toasts: [], showToast: vi.fn(), hideToast: vi.fn() }}>
          {children}
        </ToastContext.Provider>
      </QueryClientProvider>
    );
  };
}

describe('useThreadCommands: a merge refreshes the workspace files (CODE-15)', () => {
  for (const action of ['merge', 'markDone'] as const) {
    it(`${action} invalidates the workspace file tree and file contents`, async () => {
      const qc = new QueryClient();
      const spy = vi.spyOn(qc, 'invalidateQueries');
      const { result } = renderHook(() => useThreadCommands('ws-1'), { wrapper: wrapper(qc) });
      act(() => { result.current[action].mutate('th-1'); });
      await waitFor(() => expect(result.current[action].isSuccess).toBe(true));
      const keys = spy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
      expect(keys).toContain(JSON.stringify(['fileTree', 'ws-1']));
      expect(keys).toContain(JSON.stringify(['fileContent', 'ws-1']));
      // Home's one cross-workspace list (CROSS-16) shows this thread too.
      expect(keys).toContain(JSON.stringify(['threads-across']));
    });
  }
});

describe('useThreads: a workspace that answers 404 is not polled again', () => {
  it('stops retrying and polling on 404 (the workspace is gone)', async () => {
    listThreads.mockReset().mockRejectedValue(new ApiError(404, '{"error":"Workspace not found"}'));
    const qc = new QueryClient();
    const { result } = renderHook(() => useThreads('ws-gone'), { wrapper: wrapper(qc) });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(listThreads).toHaveBeenCalledTimes(1);
    const query = qc.getQueryCache().find({ queryKey: ['threads', 'ws-gone'] })!;
    // Observer options (refetchInterval) are not on the cache's QueryOptions type.
    const interval = (query.options as { refetchInterval?: unknown }).refetchInterval as (q: typeof query) => number | false;
    expect(interval(query)).toBe(false);
  });

  it('keeps polling through any other failure', async () => {
    listThreads.mockReset().mockResolvedValue([]);
    const qc = new QueryClient();
    const { result } = renderHook(() => useThreads('ws-1'), { wrapper: wrapper(qc) });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const query = qc.getQueryCache().find({ queryKey: ['threads', 'ws-1'] })!;
    const interval = (query.options as { refetchInterval?: unknown }).refetchInterval as (q: unknown) => number | false;
    expect(interval({ state: { error: new ApiError(500, 'boom') } })).toBe(5000);
  });
});
