// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
const confirmAnswer = vi.hoisted(() => ({ value: false, calls: 0 }));
vi.mock('../../contexts/confirm-context-value', () => ({
  useConfirm: () => () => { confirmAnswer.calls++; return Promise.resolve(confirmAnswer.value); },
}));

import CreateEventModal from './CreateEventModal';
import EditGoogleEventModal from './EditGoogleEventModal';
import type { GoogleEventPopoverData } from './CalendarView';

afterEach(cleanup);

const GEVENT: GoogleEventPopoverData = {
  isGoogleEvent: true, googleEventId: 'e1', summary: 'Board meeting',
  start: '2026-10-20T19:00:00Z', end: '2026-10-20T20:00:00Z', account: 'me@x.com', calendarId: 'primary',
};

describe('CreateEventModal', () => {
  it('every field is labelled (Field primitives) and text entry is 16px on a finger', () => {
    render(<CreateEventModal onClose={vi.fn()} onSubmit={vi.fn()} />);
    for (const name of ['Task Name', 'Schedule', 'Description (optional)']) {
      const el = screen.getByLabelText(name);
      expect(el.className).toContain('coarse:text-lead');
    }
  });

  it('close is a named control and Cancel never submits', () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn();
    render(<CreateEventModal onClose={onClose} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Escape closes an untouched form at once (TASKS-34)', () => {
    const onClose = vi.fn();
    confirmAnswer.calls = 0;
    render(<CreateEventModal onClose={onClose} onSubmit={vi.fn()} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(confirmAnswer.calls).toBe(0);
  });

  it('Escape asks before discarding typed text, and keeps it when declined', async () => {
    const onClose = vi.fn();
    confirmAnswer.calls = 0;
    confirmAnswer.value = false;
    render(<CreateEventModal onClose={onClose} onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Task Name'), { target: { value: 'Draft' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    await Promise.resolve();
    expect(confirmAnswer.calls).toBe(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('the Google branch labels its fields too', () => {
    const layers = [{ id: 'g1', type: 'google', account: 'me@x.com', calendarId: 'primary', calendarName: 'Home', label: 'Home', color: '#000', visible: true }];
    render(<CreateEventModal onClose={vi.fn()} onSubmit={vi.fn()} googleLayers={layers as never} onCreateGoogleEvent={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Target Calendar'), { target: { value: 'g1' } });
    for (const name of ['Event Title', 'Start', 'End', 'Location (optional)', 'Description (optional)']) {
      expect(screen.getByLabelText(name)).toBeTruthy();
    }
  });
});

describe('EditGoogleEventModal', () => {
  it('prefills a labelled title and keeps the caret there', () => {
    render(<EditGoogleEventModal event={GEVENT} onClose={vi.fn()} onSubmit={vi.fn()} />);
    const title = screen.getByLabelText('Event Title') as HTMLInputElement;
    expect(title.value).toBe('Board meeting');
    expect(document.activeElement).toBe(title);
  });

  it('close is named and Cancel never submits', () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn();
    render(<EditGoogleEventModal event={GEVENT} onClose={onClose} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
