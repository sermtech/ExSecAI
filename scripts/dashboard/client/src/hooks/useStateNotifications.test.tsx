// @vitest-environment jsdom
/*
 * ONE TASK WRITE, ONE REFETCH PER QUERY (TASKS-42, 2026-10-27).
 *
 * A single task PUT reaches the client as a burst of `task_changed` messages
 * (the file watcher reports the task file and its _output writes separately),
 * and each message invalidated ['projects'], ['tasks'] and ['status'] on the
 * spot: measured about 7 back-to-back GET /api/projects for one schedule
 * toggle. The invalidations are now collected and flushed once per window,
 * one call per distinct query key.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useStateNotifications, INVALIDATE_BATCH_MS } from './useStateNotifications';

let deliver: (msg: Record<string, unknown>) => void = () => {};
vi.mock('./useWebSocketBase', () => ({
  useWebSocketBase: (opts: { onMessage: (msg: Record<string, unknown>) => void }) => {
    deliver = opts.onMessage;
    return {};
  },
}));

let client: QueryClient;
let invalidate: MockInstance<QueryClient['invalidateQueries']>;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const calls = () => invalidate.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
const count = (key: unknown[]) => calls().filter((k) => k === JSON.stringify(key)).length;

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient();
  invalidate = vi.spyOn(client, 'invalidateQueries');
});
afterEach(() => { vi.useRealTimers(); });

describe('useStateNotifications task_changed batching', () => {
  it('collapses a burst of task_changed into one invalidation per query key', () => {
    renderHook(() => useStateNotifications(), { wrapper });
    act(() => {
      for (let i = 0; i < 7; i++) deliver({ type: 'task_changed', taskName: 'a.md' });
      deliver({ type: 'task_changed', taskName: 'b.md' });
    });
    expect(invalidate).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(INVALIDATE_BATCH_MS); });
    expect(count(['projects'])).toBe(1);
    expect(count(['tasks'])).toBe(1);
    expect(count(['status'])).toBe(1);
    expect(count(['task', 'a.md'])).toBe(1);
    expect(count(['task', 'b.md'])).toBe(1);
    expect(count(['outputFiles', 'a.md'])).toBe(1);
    expect(count(['outputFiles', 'b.md'])).toBe(1);
  });

  it('a change after the flush is not lost: it starts the next window', () => {
    renderHook(() => useStateNotifications(), { wrapper });
    act(() => { deliver({ type: 'task_changed', taskName: 'a.md' }); });
    act(() => { vi.advanceTimersByTime(INVALIDATE_BATCH_MS); });
    act(() => { deliver({ type: 'task_changed', taskName: 'a.md' }); });
    act(() => { vi.advanceTimersByTime(INVALIDATE_BATCH_MS); });
    expect(count(['projects'])).toBe(2);
  });

  it('drops the pending flush on unmount', () => {
    const { unmount } = renderHook(() => useStateNotifications(), { wrapper });
    act(() => { deliver({ type: 'task_changed', taskName: 'a.md' }); });
    unmount();
    act(() => { vi.advanceTimersByTime(INVALIDATE_BATCH_MS * 4); });
    expect(invalidate).not.toHaveBeenCalled();
  });
});
