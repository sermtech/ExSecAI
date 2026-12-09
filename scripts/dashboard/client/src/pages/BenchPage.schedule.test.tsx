// @vitest-environment jsdom
/**
 * Home's "Next" (was "Upcoming Schedule") rows on a phone (phone gate G4 on `/`, 2026-10-25).
 *
 * The row was `flex justify-between`: the name + schedule column on the left,
 * the countdown on the right (since 2026-10-27 the countdown leads the schedule
 * line instead; the guarantee is the same). The column had no `min-w-0`, so it could not shrink
 * below its longest unbreakable string -- a task path like
 * `PROMPTS/prompt-suggest-prompts-from-my-life-1200` or a raw
 * `RRULE:FREQ=WEEKLY;BYDAY=...` -- and pushed the countdown past the card's
 * `overflow-hidden` edge: measured 418-425px rows in a 363px card at 375 wide,
 * every countdown cut off. jsdom has no layout, so the class contract is pinned
 * here and the pixels by the gate (`npm run gate:phone`, G4).
 *
 * The raw RRULE is also unreadable; `lib/schedule-utils#rruleToHumanLabel`
 * already says it in words and the row shows that, with the raw rule kept as
 * the title.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScheduleEntry } from '../lib/types/system';

const hooks = vi.hoisted(() => ({
  useStatus: vi.fn(() => ({ data: undefined })),
  useActivities: vi.fn(() => ({ data: [] })),
  useSchedule: vi.fn((): { data: ScheduleEntry[] } => ({ data: [] })),
  useSchedulerStatus: vi.fn(() => ({ data: { enabled: true, jobs: [] } })),
}));
vi.mock('../hooks/useEvents', () => hooks);
vi.mock('../hooks/useTasks', () => ({ useTasks: () => ({ data: [], isLoading: false }) }));
vi.mock('../hooks/useRalphLoops', () => ({ useRalphLoops: () => ({ data: [] }) }));
vi.mock('../hooks/useAutomations', () => ({ useAutomations: () => ({ data: [], isLoading: false }) }));
vi.mock('../components/home/useAllWorkspaceThreads', () => ({ useAllWorkspaceThreads: () => ({ threads: [], isLoading: false }) }));
vi.mock('../components/HeartbeatMonitor', () => ({ default: () => null }));
vi.mock('../components/ServicesPanel', () => ({ default: () => null }));
vi.mock('../components/DashboardStrip', () => ({ default: () => null }));

import BenchPage from './BenchPage';

const RRULE = 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=7;BYMINUTE=0';
// The row shows the task's NAME (calm redesign, 2026-10-27: the folder is not
// part of what the owner reads); the full path stays reachable as the title.
const LONG_PATH = 'PROMPTS/prompt-suggest-prompts-from-my-life-1200';
const LONG_NAME = 'prompt-suggest-prompts-from-my-life-1200';

function entry(over: Partial<ScheduleEntry>): ScheduleEntry {
  return {
    taskName: 'daily.md', schedule: 'every 5h', status: 'Pending', enabled: true,
    nextRun: new Date(Date.now() + 9 * 3600_000).toISOString(), ...over,
  };
}

function renderWith(entries: ScheduleEntry[]) {
  hooks.useSchedule.mockReturnValue({ data: entries });
  render(<MemoryRouter><BenchPage /></MemoryRouter>);
}

const cls = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Home > Next row', () => {
  it('lets the text column shrink and truncate, and never shrinks the countdown', () => {
    renderWith([entry({ taskName: `${LONG_PATH}.md`, schedule: RRULE })]);
    const name = screen.getByText(LONG_NAME);
    const column = name.parentElement!;
    // Calm redesign: the countdown leads the schedule line (the 340px column
    // cannot spare a right-hand slot), and the schedule label is what gives way.
    const scheduleLine = column.lastElementChild!;
    const countdown = scheduleLine.firstElementChild!;
    const label = scheduleLine.lastElementChild!;

    expect(cls(column)).toEqual(expect.arrayContaining(['flex-1', 'min-w-0']));
    // Two lines, not one (calm test HOME-09): one-line titles were cut exactly
    // where two runs of the same task differ ("(12:..." vs "(16:...").
    expect(cls(name)).toEqual(expect.arrayContaining(['line-clamp-2', 'break-words']));
    expect(cls(name)).not.toContain('truncate');
    expect(cls(scheduleLine)).toContain('min-w-0');
    expect(cls(label)).toContain('truncate');
    expect(cls(countdown)).toContain('shrink-0');
    expect(countdown.textContent).toMatch(/^In /);
  });

  it('keeps the full task path reachable as a title when it truncates', () => {
    renderWith([entry({ taskName: `${LONG_PATH}.md` })]);
    expect(screen.getByText(LONG_NAME).getAttribute('title')).toBe(LONG_PATH);
  });

  it('says an RRULE schedule in words, with the raw rule as its title', () => {
    renderWith([entry({ schedule: RRULE })]);
    const label = screen.getByText('Weekdays at 7:00 AM');
    expect(label.getAttribute('title')).toBe(RRULE);
    expect(screen.queryByText(RRULE)).toBeNull();
  });

  it('shows a legacy (non-RRULE) schedule exactly as written', () => {
    renderWith([entry({ schedule: 'every 5h' })]);
    expect(screen.getByText('every 5h')).toBeTruthy();
  });

  it('shows a malformed RRULE as written rather than breaking the page', () => {
    renderWith([entry({ schedule: 'RRULE:FREQ=NOPE' })]);
    expect(screen.getByText('RRULE:FREQ=NOPE')).toBeTruthy();
  });
});
