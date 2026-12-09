// @vitest-environment jsdom
/**
 * Home's heartbeat row (calm redesign, 2026-10-27). One row says the state, the
 * agent, the schedule, the last and next run, and carries Resume or Pause --
 * the same `enabled` flag Settings > Heartbeat writes through
 * `PUT /api/heartbeat/config`. Every detail the old panel showed (last-run
 * result, error, multi-agent, findings, deliverables, metrics) is still one
 * click away under "Show details"; a failed run's error is shown without it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HeartbeatStatus } from '../lib/types';

const api = vi.hoisted(() => ({
  fetchHeartbeatStatus: vi.fn(),
  updateHeartbeatConfig: vi.fn(),
}));
vi.mock('../lib/api', () => api);
const showToast = vi.fn();
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));

import HeartbeatMonitor from './HeartbeatMonitor';

const BASE: HeartbeatStatus = {
  configured: true, agent: 'admin-assistant', schedule: 'every 15 minutes',
  lastRun: new Date(Date.now() - 3 * 86_400_000).toISOString(), status: 'paused',
  minutesUntilNext: null, nextRun: null,
};

function renderWith(hb: HeartbeatStatus) {
  api.fetchHeartbeatStatus.mockResolvedValue(hb);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><HeartbeatMonitor /></QueryClientProvider>);
}

beforeEach(() => {
  api.updateHeartbeatConfig.mockReset().mockResolvedValue({ enabled: true });
  showToast.mockReset();
});
afterEach(cleanup);

describe('HeartbeatMonitor row', () => {
  it('a paused heartbeat says so and offers Resume, which enables it', async () => {
    renderWith(BASE);
    expect(await screen.findByText('Paused')).toBeTruthy();
    expect(screen.getByText('admin-assistant')).toBeTruthy();
    expect(screen.getByText(/every 15 minutes/)).toBeTruthy();
    expect(screen.getByText(/last run 3d ago/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(api.updateHeartbeatConfig).toHaveBeenCalledWith({ enabled: true }));
  });

  it('an active heartbeat shows its next run and offers Pause, which disables it', async () => {
    renderWith({ ...BASE, status: 'active', minutesUntilNext: 12 });
    expect(await screen.findByText('Active')).toBeTruthy();
    expect(screen.getByText(/next in 12m/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(api.updateHeartbeatConfig).toHaveBeenCalledWith({ enabled: false }));
  });

  it('says plainly when there is no heartbeat task, with nothing to toggle', async () => {
    renderWith({ configured: false });
    expect(await screen.findByText('No heartbeat task configured')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Resume|Pause/ })).toBeNull();
  });

  it('a failed last run shows its error without opening details', async () => {
    renderWith({ ...BASE, resultStatus: 'Failed', error: { type: 'Timeout', message: 'took too long' } });
    expect(await screen.findByText(/Timeout/)).toBeTruthy();
    expect(screen.getByText(/took too long/)).toBeTruthy();
  });

  it('keeps every detail of the last run behind Show details', async () => {
    renderWith({
      ...BASE, resultStatus: 'Completed', durationMs: 65_000, cost: { usd: 0.0123, tokens: 4567 },
      multiAgent: { pattern: 'fanout', agents: 3 }, summary: ['**Inbox** is clear'], deliverables: ['report.md'],
      metrics: { tokensUsed: 1200, costUsd: 0.5, filesCreated: 2 },
    });
    const toggle = await screen.findByRole('button', { name: 'Show heartbeat details' });
    expect(screen.queryByText('report.md')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Completed')).toBeTruthy();
    expect(screen.getByText('1m 5s')).toBeTruthy();
    expect(screen.getByText('4,567')).toBeTruthy();
    expect(screen.getByText('$0.0123')).toBeTruthy();
    expect(screen.getByText('fanout - 3 agents')).toBeTruthy();
    expect(screen.getByText('Inbox is clear')).toBeTruthy();
    expect(screen.getByText('report.md')).toBeTruthy();
    expect(screen.getByText('1,200')).toBeTruthy();
    expect(screen.getByText('$0.5000')).toBeTruthy();
  });
});

describe('HeartbeatMonitor when the server cannot be reached', () => {
  it('says it could not load, never "No heartbeat task configured" (calm test HOME-01)', async () => {
    api.fetchHeartbeatStatus.mockRejectedValue(new Error('Failed to fetch'));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><HeartbeatMonitor /></QueryClientProvider>);
    expect(await screen.findByText("Couldn't load")).toBeTruthy();
    expect(screen.getByText('Heartbeat')).toBeTruthy();
    expect(screen.queryByText('No heartbeat task configured')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });
});
