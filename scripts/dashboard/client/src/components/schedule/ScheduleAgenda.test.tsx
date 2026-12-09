// @vitest-environment jsdom
/**
 * TASKS-10 (decision D4): below lg the Schedule is a week strip plus the
 * selected day's agenda, not a month grid of 44x18 time-only chips that
 * mis-tapped. Details open in a bottom sheet instead of a floating popover
 * that covered the tab bar.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ScheduleAgenda from './ScheduleAgenda';
import type { CalendarEntry } from '../../hooks/useCalendarEvents';

const ENTRIES: CalendarEntry[] = [
  { taskName: 'GENERAL/brief.md', title: 'Morning brief', schedule: 'daily 7:00 AM', humanLabel: undefined,
    status: 'Pending', enabled: true, project: 'GENERAL' },
  { taskName: 'PROMPTS/weekday.md', title: 'Weekday prompts',
    schedule: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=16;BYMINUTE=0',
    humanLabel: 'Weekly on Mon, Tue, Wed, Thu, Fri at 4:00 PM', status: 'Pending', enabled: true, project: 'PROMPTS' },
];

const handlers = () => ({
  onRunNow: vi.fn(), onToggle: vi.fn(), onEditSchedule: vi.fn(), onDatesChange: vi.fn(),
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 9, 27, 10, 0), toFake: ['Date'] });
  // BottomSheet asks prefers-reduced-motion; jsdom has no matchMedia.
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

function setup() {
  const h = handlers();
  render(<MemoryRouter><ScheduleAgenda entries={ENTRIES} googleEvents={[]} layers={[]} {...h} /></MemoryRouter>);
  return h;
}

const rowTitles = () => within(screen.getByRole('list', { name: /Agenda/ })).getAllByRole('button').map(b => b.textContent);

describe('ScheduleAgenda', () => {
  it('shows this week, today selected, and asks for the week\'s Google events', () => {
    const h = setup();
    const strip = screen.getByRole('group', { name: 'Week' });
    const days = within(strip).getAllByRole('button', { pressed: undefined });
    expect(days.map(d => d.getAttribute('data-day'))).toEqual(['26', '27', '28', '29', '30', '31', '1']);
    expect(within(strip).getByRole('button', { pressed: true }).getAttribute('data-day')).toBe('27');
    const [start, end] = h.onDatesChange.mock.calls[0] as [Date, Date];
    expect(start.getTime()).toBe(new Date(2026, 9, 26).getTime());
    expect(end.getTime()).toBe(new Date(2026, 10, 2).getTime());
  });

  it('lists the selected day in time order, at local wall-clock time', () => {
    setup();
    expect(screen.getByRole('heading', { name: /Tuesday, Oct 27/ })).toBeTruthy();
    const rows = rowTitles();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/7:00.*Morning brief/);
    expect(rows[1]).toMatch(/4:00.*Weekday prompts/);
  });

  it('picking another day shows that day', () => {
    setup();
    fireEvent.click(within(screen.getByRole('group', { name: 'Week' })).getByRole('button', { name: /Sat 31/ }));
    expect(rowTitles()).toEqual([expect.stringMatching(/Morning brief/)]);
  });

  it('the next-week button moves the strip a week on', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
    const strip = screen.getByRole('group', { name: 'Week' });
    expect(within(strip).getAllByRole('button')[0].getAttribute('data-day')).toBe('2');
  });

  it('a row opens its details in a sheet with the task actions', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: /Morning brief/ }));
    const sheet = screen.getByRole('dialog', { name: 'Morning brief' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Run now' }));
    expect(h.onRunNow).toHaveBeenCalledWith('GENERAL/brief.md');
  });
});
