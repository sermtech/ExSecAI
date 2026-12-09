// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import CalendarLayerPanel from './CalendarLayerPanel';
import type { CalendarsConfig } from '../../lib/types/calendar';

afterEach(cleanup);

const CONFIG = {
  autoSyncEnabled: true,
  layers: [
    { id: 'exsecai-tasks', type: 'internal', label: 'ExSecAI Tasks', color: '#22c55e', visible: true },
    { id: 'gcal-me-primary', type: 'google', account: 'me@x.com', calendarId: 'primary', calendarName: 'Home', label: 'Home (me@x.com)', color: '#3b82f6', visible: false },
  ],
} as unknown as CalendarsConfig;

function setup() {
  const h = {
    onToggleLayer: vi.fn(), onSync: vi.fn(), onToggleAutoSync: vi.fn(),
    onAddCalendar: vi.fn(), onRemoveLayer: vi.fn(),
  };
  render(<CalendarLayerPanel config={CONFIG} isSyncing={false} {...h} />);
  return h;
}

describe('CalendarLayerPanel', () => {
  it('the remove control is reachable without hover (Rule H4) and names its layer', () => {
    const h = setup();
    // Was rendered only after onMouseEnter, so a finger could never reach it.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Home (me@x.com)' }));
    expect(h.onRemoveLayer).toHaveBeenCalledWith('gcal-me-primary');
    // The internal layer has no remove.
    expect(screen.queryByRole('button', { name: 'Remove ExSecAI Tasks' })).toBeNull();
  });

  it('toggles a layer through its checkbox', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Home (me@x.com)' }));
    expect(h.onToggleLayer).toHaveBeenCalledWith('gcal-me-primary', true);
  });

  it('auto-sync is a switch carrying its state', () => {
    const h = setup();
    const sw = screen.getByRole('switch', { name: 'Auto-sync' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    expect(h.onToggleAutoSync).toHaveBeenCalledWith(false);
  });

  it('sync and add are named controls', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Sync Google Calendars' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Calendar' }));
    expect(h.onSync).toHaveBeenCalled();
    expect(h.onAddCalendar).toHaveBeenCalled();
  });
});
