// @vitest-environment jsdom
/**
 * LogViewer (Settings > System Logs). P3: its icon-only download buttons were
 * unnamed 12px glyphs and its search box and task select had no label.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import LogViewer from './LogViewer';

vi.mock('../lib/api', () => ({
  fetchSupervisorLog: vi.fn(async () => ({ lines: ['boot ok', 'tick'] })),
  fetchTaskLog: vi.fn(async () => ({ lines: [] })),
}));
vi.mock('../hooks/useLogStream', () => ({ useLogStream: () => ({ lines: [] }) }));
vi.mock('../hooks/useTasks', () => ({ useTasks: () => ({ data: [{ name: 'GENERAL/a.md' }] }) }));

afterEach(cleanup);

describe('LogViewer', () => {
  it('names every control', async () => {
    render(<LogViewer />);
    expect(screen.getByRole('textbox', { name: 'Search logs' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Task log' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download Supervisor Log' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download Task Log' })).toBeTruthy();
    expect(await screen.findByText('boot ok')).toBeTruthy();
  });

  it('auto-scroll still flips between its two states', () => {
    render(<LogViewer />);
    const btn = screen.getByRole('button', { name: /auto-scroll/i });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(btn);
    expect(screen.getByRole('button', { name: /paused/i }).getAttribute('aria-pressed')).toBe('false');
  });
});
