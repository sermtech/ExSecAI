// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useVoiceWatch } from './useVoiceWatch';
import { WATCHED_TOPICS } from '../lib/voice-watch';

function fakeHub() {
  const handlers = new Map<string, (d: unknown) => void>();
  const unsubs: string[] = [];
  return {
    handlers,
    unsubs,
    subscribe(topic: string, h: (d: unknown) => void) {
      handlers.set(topic, h);
      return () => { unsubs.push(topic); };
    },
  };
}

const running = [{ id: 'c1', name: 'Pricing council', status: 'running' }];
const done = [{ id: 'c1', name: 'Pricing council', status: 'done' }];

describe('useVoiceWatch', () => {
  it('subscribes to every watched topic when enabled', () => {
    const hub = fakeHub();
    renderHook(() => useVoiceWatch(hub, { enabled: true, speak: vi.fn() }));
    expect([...hub.handlers.keys()].sort()).toEqual([...WATCHED_TOPICS].sort());
  });

  it('subscribes to NOTHING when disabled, so a silent user stays silent', () => {
    const hub = fakeHub();
    renderHook(() => useVoiceWatch(hub, { enabled: false, speak: vi.fn() }));
    expect(hub.handlers.size).toBe(0);
  });

  it('speaks once when a running item reaches a terminal status', () => {
    const hub = fakeHub();
    const speak = vi.fn();
    renderHook(() => useVoiceWatch(hub, { enabled: true, speak }));
    act(() => { hub.handlers.get('councils')!(running); });
    expect(speak).not.toHaveBeenCalled();   // first snapshot only establishes a baseline
    act(() => { hub.handlers.get('councils')!(done); });
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0][0]).toMatch(/Pricing council/);
  });

  it('does not repeat itself when the same snapshot arrives again', () => {
    // snapshot-sse re-sends the WHOLE payload on any watched-file change, so the same
    // finished council arrives many times. Saying it twice is worse than not saying it.
    const hub = fakeHub();
    const speak = vi.fn();
    renderHook(() => useVoiceWatch(hub, { enabled: true, speak }));
    act(() => { hub.handlers.get('councils')!(running); });
    act(() => { hub.handlers.get('councils')!(done); });
    act(() => { hub.handlers.get('councils')!(done); });
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes on unmount rather than leaking a speaking subscriber', () => {
    const hub = fakeHub();
    const { unmount } = renderHook(() => useVoiceWatch(hub, { enabled: true, speak: vi.fn() }));
    unmount();
    expect(hub.unsubs.sort()).toEqual([...WATCHED_TOPICS].sort());
  });
});
