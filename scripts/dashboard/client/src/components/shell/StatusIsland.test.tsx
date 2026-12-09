// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({
  fetchHeartbeatStatus: vi.fn(),
  updateHeartbeatConfig: vi.fn(),
  triggerSupervisor: vi.fn(),
}));
const sched = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), enabled: true, isError: false, loaded: true }));
const loc = vi.hoisted(() => ({ degraded: false, enabled: false, toggle: vi.fn() }));
const fast = vi.hoisted(() => ({ toggle: vi.fn(), enabled: false }));
const theme = vi.hoisted(() => ({ toggle: vi.fn(), isDark: true }));
const toast = vi.hoisted(() => vi.fn());
const stream = vi.hoisted(() => ({ status: 'live' as 'live' | 'reconnecting' | 'disconnected' }));
const compact = vi.hoisted(() => ({ on: false }));

vi.mock('../../lib/api', () => api);
vi.mock('../../hooks/useEvents', () => ({
  useSchedulerStatus: () => ({ data: sched.loaded ? { enabled: sched.enabled } : undefined, isError: sched.isError }),
  useStartScheduler: () => ({ mutate: sched.start, isPending: false }),
  useStopScheduler: () => ({ mutate: sched.stop, isPending: false }),
  useStatus: () => ({ data: { dailyCost: { today: 2.91, budget: 0, budgetEnabled: false, remaining: 0, sessionCount: 1 } }, isError: false }),
}));
vi.mock('../../hooks/useFastMode', () => ({ useFastMode: () => ({ enabled: fast.enabled, toggle: fast.toggle, isPending: false }) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: theme.isDark, toggle: theme.toggle }) }));
vi.mock('../../hooks/useHudData', () => ({
  useHudData: () => ({ runningTasks: [], activeRalphLoops: [], heartbeat: undefined, lastLogLine: null, factoryStatus: null }),
}));
vi.mock('../../hooks/useCommands', () => ({
  useCommands: () => ({ data: [{ id: 'a', running: true }, { id: 'b', running: false }, { id: 'c', running: true }] }),
}));
vi.mock('../../hooks/useCaptureDevice', () => ({ useCaptureDevice: () => ({ device: { deviceId: 'd1', deviceName: 'Desk PC' } }) }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsCompact: () => compact.on }));
vi.mock('./useStreamStatus', () => ({ useStreamStatus: () => stream.status }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock('../LocationToggle', () => ({
  useLocationSwitch: () => ({ enabled: loc.enabled, degraded: loc.degraded, blocked: false, detail: 'Off', isPending: false, toggle: loc.toggle }),
}));

import { installMatchMedia } from '../../test-utils/chat-surface-fixtures';
import StatusIsland from './StatusIsland';

function renderIsland() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><div data-testid="header"><StatusIsland /></div></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.fetchHeartbeatStatus.mockResolvedValue({ configured: true, agent: 'admin-assistant', schedule: 'every 15 minutes', status: 'paused' });
  api.updateHeartbeatConfig.mockResolvedValue({});
  api.triggerSupervisor.mockResolvedValue({});
  sched.enabled = true;
  sched.isError = false;
  sched.loaded = true;
  loc.degraded = false;
  fast.enabled = false;
  stream.status = 'live';
  compact.on = false;
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('StatusIsland', () => {
  it('the pill reads as a sentence and warns when location is on but not working', () => {
    loc.degraded = true;
    renderIsland();
    const pill = screen.getByRole('button', { expanded: false });
    expect(pill.textContent).toContain('Auto on');
    // Icon only (owner, 2026-10-27): a crossed-out pin, the reason on hover.
    expect(pill.textContent).not.toContain('Location');
    const pin = screen.getByTestId('pill-location');
    expect(pin.className).toContain('text-warn');
    expect(pin.getAttribute('title')).toBe('Off');
    expect(pill.getAttribute('aria-label')).toContain('Location not working');
  });

  it('opens one panel holding every former header control', async () => {
    renderIsland();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    const panel = screen.getByRole('dialog', { name: 'System' });
    for (const label of ['Scheduler', 'Fast mode', 'Run now']) {
      expect(panel.textContent).toContain(label);
    }
    expect(screen.getByRole('switch', { name: /Location/ })).toBeTruthy();
    expect(panel.textContent).toContain('2 running');
    expect(panel.textContent).toContain('1 stopped');
    expect(panel.textContent).toContain('Desk PC');
    await waitFor(() => expect(panel.textContent).toContain('Resume'));
  });

  it('the Scheduler switch stops a running scheduler', () => {
    renderIsland();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    fireEvent.click(screen.getByRole('switch', { name: /Scheduler/ }));
    expect(sched.stop).toHaveBeenCalled();
    expect(sched.start).not.toHaveBeenCalled();
  });

  it('Resume sends ONLY {enabled:true} to the heartbeat config (the server merges)', async () => {
    renderIsland();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    const resume = await screen.findByRole('button', { name: 'Resume' });
    fireEvent.click(resume);
    await waitFor(() => expect(api.updateHeartbeatConfig).toHaveBeenCalledWith({ enabled: true }));
  });

  it('Run now triggers one supervisor run', async () => {
    renderIsland();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    fireEvent.click(screen.getByRole('button', { name: /Run now/ }));
    await waitFor(() => expect(api.triggerSupervisor).toHaveBeenCalledTimes(1));
  });

  it('Escape closes the panel', () => {
    renderIsland();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.queryByRole('dialog', { name: 'System' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'System' })).toBeNull();
  });

  it('the panel renders outside the header, so no page chrome can cover it (SHELL-02)', () => {
    renderIsland();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    const panel = screen.getByRole('dialog', { name: 'System' });
    expect(screen.getByTestId('header').contains(panel)).toBe(false);
    expect(panel.parentElement).toBe(document.body);
  });

  it('the phone sheet renders outside the header too (SHELL-02)', () => {
    compact.on = true;
    installMatchMedia(true); // reduced motion: the sheet skips its spring
    renderIsland();
    fireEvent.click(screen.getByRole('button', { name: /System status/ }));
    const sheet = screen.getByRole('dialog', { name: 'System' });
    expect(screen.getByTestId('header').contains(sheet)).toBe(false);
  });

  it('opening moves focus into the panel; Escape gives it back to the pill (SHELL-05)', () => {
    renderIsland();
    const pill = screen.getByRole('button', { expanded: false });
    pill.focus();
    fireEvent.click(pill);
    const panel = screen.getByRole('dialog', { name: 'System' });
    expect(panel.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.activeElement).toBe(pill);
  });

  it('the pill names its whole sentence, including "not working" (CROSS-14)', () => {
    loc.degraded = true;
    renderIsland();
    const pill = screen.getByRole('button', { expanded: false });
    expect(pill.getAttribute('aria-label')).toBe('System status: Auto on, Location not working');
  });

  it('says Fast in the sentence while fast mode is on (SHELL-21)', () => {
    fast.enabled = true;
    renderIsland();
    const pill = screen.getByRole('button', { expanded: false });
    expect(pill.textContent).toContain('Fast');
    expect(pill.getAttribute('aria-label')).toContain('Fast');
  });

  it('the live word follows the stream, not the scheduler (SHELL-07)', () => {
    stream.status = 'disconnected';
    renderIsland();
    const pill = screen.getByRole('button', { expanded: false });
    expect(pill.textContent).toContain('Disconnected');
    fireEvent.click(pill);
    const panel = screen.getByRole('dialog', { name: 'System' });
    expect(panel.textContent).toContain('Disconnected');
    expect(panel.textContent).not.toContain('Live');
  });

  it('an unconfigured heartbeat offers a set-up link (SHELL-18)', async () => {
    api.fetchHeartbeatStatus.mockResolvedValue({ configured: false });
    renderIsland();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    const link = await screen.findByRole('link', { name: /Set up/ });
    expect(link.getAttribute('href')).toBe('/settings?section=budget&setting=heartbeat');
  });

  it('the heartbeat detail wraps instead of truncating (SHELL-18)', async () => {
    renderIsland();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    const detail = await screen.findByText(/every 15 minutes/);
    expect(detail.className).not.toContain('truncate');
  });

  it('never says "Auto off" when the scheduler status request failed (orchestrator request)', () => {
    sched.enabled = false;
    sched.isError = true;
    renderIsland();
    const pill = screen.getByRole('button', { expanded: false });
    expect(pill.textContent).not.toContain('Auto off');
    expect(pill.textContent).toContain('Status unknown');
    expect(pill.getAttribute('aria-label')).toContain('Scheduler status unknown');
    fireEvent.click(pill);
    const sw = screen.getByRole('switch', { name: /Scheduler/ }) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    expect(sw.textContent).toContain('unknown');
  });

  it('says nothing about the scheduler before its status has loaded', () => {
    sched.loaded = false;
    renderIsland();
    const pill = screen.getByRole('button', { expanded: false });
    expect(pill.textContent).not.toContain('Auto off');
    expect(pill.textContent).not.toContain('Auto on');
  });
});

