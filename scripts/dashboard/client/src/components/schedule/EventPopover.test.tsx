// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EventPopover from './EventPopover';

afterEach(cleanup);

describe('EventPopover', () => {
  it('task variant: named close, actions call back with the task name', () => {
    const h = { onClose: vi.fn(), onRunNow: vi.fn(), onToggle: vi.fn(), onEditSchedule: vi.fn() };
    render(
      <MemoryRouter>
        <EventPopover variant="task" position={{ x: 10, y: 10 }}
          event={{ taskName: 'brief.md', schedule: 'daily', status: 'Pending', enabled: true }} {...h} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(h.onRunNow).toHaveBeenCalledWith('brief.md');
    expect(h.onToggle).toHaveBeenCalledWith('brief.md', true);
    expect(h.onClose).toHaveBeenCalled();
    for (const b of screen.getAllByRole('button')) expect(b.className).toContain('coarse:min-h-11');
  });

  it('task variant: titled by the task, and no separator dangles after an empty field (TASKS-21, TASKS-35)', () => {
    render(
      <MemoryRouter>
        <EventPopover variant="task" position={{ x: 10, y: 10 }} onClose={vi.fn()}
          event={{ taskName: 'GENERAL/brief.md', title: 'Morning brief', schedule: '', status: 'Pending', enabled: true, project: 'GENERAL' }} />
      </MemoryRouter>,
    );
    const panel = screen.getByRole('dialog', { name: 'Morning brief' });
    expect(screen.getByRole('link', { name: 'Morning brief' })).toBeTruthy();
    const meta = panel.querySelector('[data-meta]')!;
    expect(meta.textContent).toBe('Pending\u00b7GENERAL');
  });

  it('renders on document.body and stays inside the viewport', () => {
    // Inside .glass (backdrop-filter) a fixed box is positioned against the
    // calendar card, not the screen: measured 2026-10-19 at 375, bottom 886px
    // in a 667px viewport.
    const { container } = render(
      <EventPopover variant="google" position={{ x: 5000, y: 5000 }} onClose={vi.fn()}
        event={{ isGoogleEvent: true, googleEventId: 'e', summary: 'S', start: '2026-10-20', end: '2026-10-21' }} />,
    );
    const panel = screen.getByRole('dialog', { name: 'S' });
    expect(container.contains(panel)).toBe(false);
    expect(panel.parentElement).toBe(document.body);
    expect(parseFloat(panel.style.left)).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(parseFloat(panel.style.top)).toBeLessThanOrEqual(window.innerHeight - 8);
  });

  it('google variant: edit and delete pass the event through', () => {
    const h = { onClose: vi.fn(), onDeleteGoogleEvent: vi.fn(), onEditGoogleEvent: vi.fn() };
    const ev = { isGoogleEvent: true as const, googleEventId: 'e1', summary: 'Board', start: '2026-10-20T19:00:00Z', end: '2026-10-20T20:00:00Z', account: 'a', calendarId: 'c' };
    render(<EventPopover variant="google" position={{ x: 10, y: 10 }} event={ev} {...h} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(h.onEditGoogleEvent).toHaveBeenCalledWith(ev);
    expect(h.onDeleteGoogleEvent).toHaveBeenCalledWith('e1', 'a', 'c');
  });
});
