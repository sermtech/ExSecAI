// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { StreamHubContext } from '../../contexts/stream-hub-context-value';
import type { StreamHubClient } from '../../lib/stream-hub-client';
import { useStreamStatus, STREAM_GRACE_MS } from './useStreamStatus';

/** The two members the hook reads, driven by the test. */
function fakeClient(initiallyConnected: boolean) {
  let connected = initiallyConnected;
  const listeners = new Set<(c: boolean) => void>();
  const client = {
    isConnected: () => connected,
    onStatusChange: (l: (c: boolean) => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  } as unknown as StreamHubClient;
  const set = (c: boolean) => { connected = c; listeners.forEach((l) => l(c)); };
  return { client, set };
}

function wrap(client: StreamHubClient) {
  return ({ children }: { children: ReactNode }) => (
    <StreamHubContext.Provider value={client}>{children}</StreamHubContext.Provider>
  );
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('useStreamStatus (SHELL-07)', () => {
  it('is live while the stream is connected', () => {
    const { client } = fakeClient(true);
    const { result } = renderHook(() => useStreamStatus(), { wrapper: wrap(client) });
    expect(result.current).toBe('live');
  });

  it('a drop reads as reconnecting, and as disconnected once the grace runs out', () => {
    const { client, set } = fakeClient(true);
    const { result } = renderHook(() => useStreamStatus(), { wrapper: wrap(client) });
    act(() => set(false));
    expect(result.current).toBe('reconnecting');
    act(() => { vi.advanceTimersByTime(STREAM_GRACE_MS); });
    expect(result.current).toBe('disconnected');
    act(() => set(true));
    expect(result.current).toBe('live');
  });

  it('a stream that never connects ends as disconnected (the 503 case)', () => {
    const { client } = fakeClient(false);
    const { result } = renderHook(() => useStreamStatus(), { wrapper: wrap(client) });
    expect(result.current).toBe('reconnecting');
    act(() => { vi.advanceTimersByTime(STREAM_GRACE_MS); });
    expect(result.current).toBe('disconnected');
  });
});
