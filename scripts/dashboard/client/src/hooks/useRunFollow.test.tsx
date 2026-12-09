// @vitest-environment jsdom
/**
 * The stream half of following a run. The hub is doubled at the seam every
 * snapshot hook uses; what is pinned is the TOPIC name, the automatic/offered
 * split, and that an ended run is reported exactly once.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ReactNode } from 'react';

import { useRunFollow } from './useRunFollow';
import { StreamHubContext } from '../contexts/stream-hub-context-value';
import type { StreamHubClient } from '../lib/stream-hub-client';
import type { AutomationRunSnapshot } from '../lib/types';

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

const snap = (over: Partial<AutomationRunSnapshot> = {}): AutomationRunSnapshot => ({
  name: 'demo', runId: 'r1', source: 'preview', status: 'running',
  startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  nodes: { a: { status: 'running', startedAt: null, completedAt: null, items: null, error: null } }, edges: {}, ...over,
});

function setup(chosen: string | null = null) {
  const { client, handlers } = makeHub();
  const onEnded = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <StreamHubContext.Provider value={client}>{children}</StreamHubContext.Provider>
  );
  const view = renderHook(({ chosen: c }) => useRunFollow('demo', c, onEnded), { wrapper, initialProps: { chosen } });
  const push = (s: AutomationRunSnapshot) => act(() => handlers.get('automation-run:demo')!(s));
  return { handlers, onEnded, view, push };
}

describe('useRunFollow', () => {
  it('subscribes to the topic the server registers', () => {
    const { handlers } = setup();
    expect(handlers.has('automation-run:demo')).toBe(true);
  });

  it('follows a pushed running preview with no question', () => {
    const { view, push } = setup();
    expect(view.result.current.mode).toBe('none');
    push(snap());
    expect(view.result.current.mode).toBe('following');
    expect(view.result.current.overlay.nodes['a'].status).toBe('running');
  });

  it('only offers a live run, and follows it after follow()', () => {
    const { view, push } = setup();
    push(snap({ source: 'live' }));
    expect(view.result.current.mode).toBe('prompt');
    act(() => view.result.current.follow());
    expect(view.result.current.mode).toBe('following');
  });

  it('dismiss() turns the run away for good', () => {
    const { view, push } = setup();
    push(snap());
    act(() => view.result.current.dismiss());
    expect(view.result.current.mode).toBe('none');
    push(snap({ nodes: {} }));
    expect(view.result.current.mode).toBe('none');
  });

  it('reports a followed run that ended exactly once', () => {
    const { view, push, onEnded } = setup();
    push(snap());
    expect(onEnded).not.toHaveBeenCalled();
    push(snap({ status: 'complete' }));
    push(snap({ status: 'complete', updatedAt: new Date(Date.now() + 1).toISOString() }));
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(onEnded).toHaveBeenCalledWith('r1');
    expect(view.result.current.mode).toBe('following');
    view.rerender({ chosen: 'r1' });
    expect(view.result.current.mode).toBe('none');
  });

  it('never reports a run it was not following', () => {
    const { push, onEnded } = setup();
    push(snap({ source: 'live', status: 'complete' }));
    expect(onEnded).not.toHaveBeenCalled();
  });
});
