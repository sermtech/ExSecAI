// @vitest-environment jsdom
/*
 * THE LIVE STREAM SURVIVES A REMOUNT (2026-10-27).
 *
 * React StrictMode (main.tsx) runs every effect, its cleanup, and the effect
 * again on mount in dev. The provider's cleanup called the client's PERMANENT
 * close(), and the client is created once (useState), so the re-run effect
 * found a destroyed client: every subscription was ignored and the dev server
 * showed "Disconnected" for the whole session. This suite uses the REAL client
 * (the sibling suite mocks it) with a fake EventSource, and asserts a
 * connection is actually open after StrictMode's double mount and after an
 * unmount + remount.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StrictMode, useEffect } from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { StreamHubProvider } from './StreamHubProvider';
import { useStreamHubClient } from './stream-hub-context-value';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) { this.url = url; FakeEventSource.instances.push(this); }
  addEventListener() {}
  removeEventListener() {}
  close() { this.closed = true; }
}
const live = () => FakeEventSource.instances.filter((es) => !es.closed);

function Subscriber() {
  const client = useStreamHubClient();
  useEffect(() => client.subscribe('tasks', () => {}), [client]);
  return null;
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = () => act(() => { vi.advanceTimersByTime(1000); });

describe('StreamHubProvider lifecycle', () => {
  it('connects under StrictMode, whose dev double-mount runs the cleanup once', () => {
    render(<StrictMode><StreamHubProvider><Subscriber /></StreamHubProvider></StrictMode>);
    settle();
    expect(live()).toHaveLength(1);
    expect(live()[0].url).toContain('topics=tasks');
  });

  it('reconnects when the provider is unmounted and mounted again', () => {
    const first = render(<StreamHubProvider><Subscriber /></StreamHubProvider>);
    settle();
    expect(live()).toHaveLength(1);
    first.unmount();
    settle();
    expect(live()).toHaveLength(0);
    render(<StreamHubProvider><Subscriber /></StreamHubProvider>);
    settle();
    expect(live()).toHaveLength(1);
  });
});
