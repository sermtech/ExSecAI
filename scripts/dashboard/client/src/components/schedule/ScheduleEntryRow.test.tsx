// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ScheduleEntryRow, { type ScheduleRowEntry } from './ScheduleEntryRow';

afterEach(cleanup);

const ENTRY = {
  taskName: 'daily-brief.md', title: 'daily-brief', schedule: 'daily 7:00 AM', humanLabel: 'Every day at 7:00 AM',
  status: 'Pending', enabled: true, project: 'Personal', nextRun: '2099-01-01T07:00:00Z',
  lastRun: '2026-10-18T07:00:00Z', isRunning: false,
} as unknown as ScheduleRowEntry;

function setup(over: Partial<ScheduleRowEntry> = {}) {
  const h = { onToggle: vi.fn(), onRun: vi.fn() };
  render(
    <MemoryRouter>
      <ScheduleEntryRow entry={{ ...ENTRY, ...over }} navIndex={0} highlighted={false} runDisabled={false} {...h} />
    </MemoryRouter>,
  );
  return h;
}

describe('ScheduleEntryRow', () => {
  it('the power toggle names the action and the task, and carries its state', () => {
    const h = setup();
    const power = screen.getByRole('button', { name: 'Pause daily-brief' });
    expect(power.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(power);
    expect(h.onToggle).toHaveBeenCalledWith('daily-brief.md', true);
  });

  it('a paused task offers Enable', () => {
    setup({ enabled: false });
    expect(screen.getByRole('button', { name: 'Enable daily-brief' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('Run now names its task and calls onRun', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Run daily-brief now' }));
    expect(h.onRun).toHaveBeenCalledWith('daily-brief.md');
  });

  it('Outputs stays a visible link to the task page', () => {
    setup();
    const link = screen.getByRole('link', { name: 'Outputs of daily-brief' });
    expect(link.getAttribute('href')).toContain('daily-brief');
  });

  it('a gated task says what its gate last decided', () => {
    setup({ gate: 'inbox.py', lastGateAt: new Date().toISOString(), lastGateResult: 'skip' });
    expect(screen.getByText(/gate inbox\.py: checked .* - nothing new/)).toBeTruthy();
  });

  it('a gate error is shown with its message', () => {
    setup({ gate: 'inbox.py', lastGateAt: new Date().toISOString(), lastGateResult: 'error', gateError: 'exited 1: auth failed' });
    expect(screen.getByText('gate error: exited 1: auth failed')).toBeTruthy();
  });

  it('an ungated task shows no gate line', () => {
    setup();
    expect(screen.queryByText(/^gate /)).toBeNull();
  });

  it('the task name keeps its full string when truncated', () => {
    setup();
    const link = screen.getByRole('link', { name: 'daily-brief' });
    expect(link.getAttribute('title')).toBe('daily-brief');
    // The name link measured 21px tall in WebKit at 430: 44 on a finger.
    expect(link.className).toContain('coarse:min-h-11');
  });
});
