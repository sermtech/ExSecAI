// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import RunFollowBanner from './RunFollowBanner';
import type { AutomationRunSnapshot } from '../../lib/types';

const stopMutate = vi.fn();
vi.mock('../../hooks/useAutomations', () => ({
  useStopPreview: () => ({ mutate: stopMutate, isPending: false }),
  useStartPreview: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
  usePreviewJob: () => ({ data: undefined, refetch: vi.fn() }),
}));

afterEach(() => { cleanup(); stopMutate.mockReset(); });

const node = (status: 'ok' | 'running' | 'pending') => ({ status, startedAt: null, completedAt: null, items: null, error: null });
const snap = (over: Partial<AutomationRunSnapshot> = {}): AutomationRunSnapshot => ({
  name: 'demo', runId: 'preview-1', source: 'preview', status: 'running', startedAt: 's', updatedAt: 'u',
  nodes: { a: node('ok'), b: node('ok'), c: node('running'), d: node('pending') }, edges: {}, ...over,
});

const noop = () => {};
const banner = (over: Partial<Parameters<typeof RunFollowBanner>[0]> = {}) => render(
  <RunFollowBanner mode="following" snapshot={snap()} automationName="demo" onFollow={noop} onDismiss={noop} onPin={noop} {...over} />,
);

describe('RunFollowBanner', () => {
  it('shows nothing when there is nothing to follow', () => {
    const { container } = banner({ mode: 'none' });
    expect(container.firstChild).toBeNull();
    cleanup();
    const again = banner({ snapshot: null });
    expect(again.container.firstChild).toBeNull();
  });

  it('following a preview: names the run, the progress, and offers Stop and Pin', () => {
    const onPin = vi.fn();
    banner({ onPin });
    const bar = screen.getByTestId('run-follow-banner');
    expect(bar.textContent).toContain('preview-1');
    expect(bar.textContent).toContain('running 2 of 4');
    fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    expect(stopMutate).toHaveBeenCalledWith({ name: 'demo' });
    fireEvent.click(screen.getByRole('button', { name: /pin to this run/i }));
    expect(onPin).toHaveBeenCalledWith('preview-1');
  });

  it('following a LIVE run offers no Stop -- the scheduler owns it', () => {
    banner({ snapshot: snap({ source: 'live', runId: 'live-1' }) });
    expect(screen.queryByRole('button', { name: /stop/i })).toBeNull();
    expect(screen.getByRole('button', { name: /pin to this run/i })).toBeTruthy();
  });

  it('a live run fired while he looks is an OFFER: Follow or Not now', () => {
    const onFollow = vi.fn();
    const onDismiss = vi.fn();
    banner({ mode: 'prompt', snapshot: snap({ source: 'live', runId: 'live-1' }), onFollow, onDismiss });
    expect(screen.getByTestId('run-follow-banner').textContent).toContain('live run is in progress');
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onFollow).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
