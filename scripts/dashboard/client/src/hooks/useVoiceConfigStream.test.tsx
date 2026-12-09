// @vitest-environment jsdom
/**
 * The push half of the wake lease.
 *
 * `wake.listener` names the one device that listens, so the device that LOSES
 * the lease is not the device that clicked -- without this subscription it would
 * go on holding an open microphone until something else happened to refetch, and
 * two devices would be armed in the meantime. That is the state whose two turns
 * destroyed each other on 2026-08-18.
 *
 * What is pinned here: it takes the topic the SERVER registers, and it lands in
 * the SAME query key useVoiceConfig reads -- one subscriber updating every
 * consumer is why this is mounted once in the shell rather than inside the
 * config hook.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useVoiceConfigStream } from './useVoiceConfigStream';
import { StreamHubContext } from '../contexts/stream-hub-context-value';
import type { StreamHubClient } from '../lib/stream-hub-client';
import { defaultVoiceConfig } from '../lib/voiceTestKit';

/** The hub, doubled at the seam every snapshot hook already uses. */
function makeHub() {
  const handlers = new Map<string, (snapshot: unknown) => void>();
  const client = {
    subscribe: (topic: string, handler: (snapshot: unknown) => void) => {
      handlers.set(topic, handler);
      return () => handlers.delete(topic);
    },
    isConnected: () => true,
    onStatusChange: () => () => {},
  } as unknown as StreamHubClient;
  return { client, handlers };
}

function setup() {
  const { client, handlers } = makeHub();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <StreamHubContext.Provider value={client}>{children}</StreamHubContext.Provider>
    </QueryClientProvider>
  );
  const view = renderHook(() => useVoiceConfigStream(), { wrapper });
  return { qc, handlers, view };
}

describe('useVoiceConfigStream', () => {
  it('subscribes to the voice topic the server registers', () => {
    const { handlers } = setup();
    expect(handlers.has('voice')).toBe(true);
  });

  it('lands a pushed lease change in the cache every voice consumer reads', () => {
    const { qc, handlers } = setup();
    const config = { ...defaultVoiceConfig(), wake: { ...defaultVoiceConfig().wake, listener: 'dev-phone' } };

    act(() => { handlers.get('voice')!(config); });

    // ['voice'] is useVoiceConfig's key: one subscription, every consumer.
    expect((qc.getQueryData(['voice']) as typeof config).wake.listener).toBe('dev-phone');
  });

  it('refuses to open a connection of its own outside the provider', () => {
    // The six-per-origin budget is spent by the shell's single EventSource. A
    // hook that quietly opened a second one is the stall this whole design
    // removed, so being outside the provider must THROW rather than degrade.
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useVoiceConfigStream(), { wrapper })).toThrow(/StreamHubProvider/);
    spy.mockRestore();
  });
});
