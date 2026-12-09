// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SchedulePage from './SchedulePage';

const api = vi.hoisted(() => ({
  runTask: vi.fn(() => Promise.resolve({ ok: true, message: '' })),
  createGoogleEvent: vi.fn(), updateGoogleEvent: vi.fn(),
  deleteGoogleEvent: vi.fn(() => Promise.resolve({})),
  createTask: vi.fn(() => Promise.resolve({})),
}));
const confirmAnswer = vi.hoisted(() => ({ value: false, calls: [] as unknown[] }));
const update = vi.hoisted(() => vi.fn());
let viewMode: 'calendar' | 'list' = 'list';

vi.mock('../lib/api', () => api);
vi.mock('../contexts/confirm-context-value', () => ({
  useConfirm: () => (opts: unknown) => { confirmAnswer.calls.push(opts); return Promise.resolve(confirmAnswer.value); },
}));
let compact = false;
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false, useIsCompact: () => compact }));
vi.mock('../hooks/useProjects', () => ({ useProjects: () => ({ data: [{ name: 'GENERAL' }] }) }));
vi.mock('../hooks/useTasks', () => ({
  useUpdateTask: () => ({ mutate: update, isPending: false }),
  useTasks: () => ({ data: [
    { name: 'GENERAL/brief.md', title: 'Morning brief', project: 'GENERAL', status: 'Pending' },
    { name: 'PROMPTS/prompt-weekday.md', title: 'Weekday prompts', project: 'PROMPTS', status: 'Paused', type: 'prompt' },
  ] }),
}));
vi.mock('../hooks/useEvents', () => ({
  useSchedule: () => ({
    data: [{ taskName: 'GENERAL/brief.md', schedule: 'daily 7:00 AM', humanLabel: 'Every day at 7:00 AM',
      status: 'Pending', enabled: true, project: 'GENERAL', nextRun: '2099-01-01T07:00:00Z', lastRun: '' },
    { taskName: 'PROMPTS/prompt-weekday.md', schedule: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=16;BYMINUTE=0',
      humanLabel: 'Weekly on Mon, Tue, Wed, Thu, Fri at 4:00 PM', status: 'Paused', enabled: false, project: 'PROMPTS' }],
    isLoading: false, sseConnected: true, sseLastUpdate: 0,
  }),
  useSchedulerStatus: () => ({ data: { enabled: true, jobs: [] } }),
  useStartScheduler: () => ({ mutate: vi.fn(), isPending: false }),
  useStopScheduler: () => ({ mutate: vi.fn(), isPending: false }),
  useReloadScheduler: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../hooks/useScheduleViewPrefs', () => ({
  useScheduleViewPrefs: () => ({ viewMode, calendarView: 'timeGridWeek', setViewMode: vi.fn(), setCalendarView: vi.fn() }),
}));
vi.mock('../hooks/useCalendarLayers', () => ({
  useCalendarsConfig: () => ({ data: { layers: [], autoSyncEnabled: false } }),
  useGoogleCalendarEvents: () => ({ data: [] }),
  useUpdateCalendarsConfig: () => ({ mutate: vi.fn() }),
  useSyncCalendars: () => ({ mutate: vi.fn(), isPending: false }),
}));
// The calendar itself is FullCalendar; stand in with buttons that fire the
// callbacks the real popovers fire.
vi.mock('../components/schedule/CalendarView', () => ({
  default: (p: { onDeleteGoogleEvent: (id: string, a: string, c: string) => void; onEditSchedule: (n: string) => void }) => (
    <div>
      <button type="button" onClick={() => p.onDeleteGoogleEvent('e1', 'me@x', 'primary')}>fake delete google</button>
      <button type="button" onClick={() => p.onEditSchedule('GENERAL/brief.md')}>fake edit task</button>
    </div>
  ),
}));

beforeAll(() => {
  // jsdom has no scrollIntoView; useKeyboardNav scrolls the highlighted row.
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
beforeEach(() => {
  api.runTask.mockClear(); api.deleteGoogleEvent.mockClear(); api.createTask.mockClear(); update.mockClear();
  confirmAnswer.calls = [];
  compact = false;
});
afterEach(cleanup);

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route path="/schedule" element={<SchedulePage />} />
          <Route path="/tasks/*" element={<div>TASK DETAIL</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('SchedulePage list keyboard: Enter OPENS the task (behaviour change)', () => {
  it('j then Enter navigates to the task and does not run it', async () => {
    viewMode = 'list';
    renderPage();
    fireEvent.keyDown(window, { key: 'j' });
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('TASK DETAIL')).toBeTruthy());
    expect(api.runTask).not.toHaveBeenCalled();
  });
});

describe('SchedulePage calendar actions', () => {
  it('deleting a Google event asks first and does nothing when declined', async () => {
    viewMode = 'calendar';
    confirmAnswer.value = false;
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'fake delete google' }));
    await waitFor(() => expect(confirmAnswer.calls.length).toBe(1));
    expect(api.deleteGoogleEvent).not.toHaveBeenCalled();
  });

  it('deletes the Google event once confirmed', async () => {
    viewMode = 'calendar';
    confirmAnswer.value = true;
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'fake delete google' }));
    await waitFor(() => expect(api.deleteGoogleEvent).toHaveBeenCalledWith('e1', 'me@x', 'primary'));
  });

  it('Edit on a task event opens the recurrence editor and saves the new schedule (B-056 gap)', async () => {
    viewMode = 'calendar';
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'fake edit task' }));
    const dialog = screen.getByRole('dialog', { name: /Edit schedule/ });
    expect(within(dialog).getByRole('link', { name: /Open task/ }).getAttribute('href')).toContain('brief');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Every 1 hour' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
    expect(update).toHaveBeenCalledWith(
      { name: 'GENERAL/brief.md', data: { schedule: 'every 1 hour' } },
      expect.anything(),
    );
  });
});

describe('SchedulePage list view', () => {
  it('groups a weekday RRULE under Weekly, not "Every few minutes" (TASKS-22)', () => {
    viewMode = 'list';
    renderPage();
    const weekly = screen.getByRole('heading', { name: /Weekly/ });
    expect(weekly.nextElementSibling?.textContent).toContain('Weekday prompts');
    expect(screen.queryByRole('heading', { name: /Every few minutes/ })).toBeNull();
  });

  it('names each row by its task title, not its path (TASKS-25)', () => {
    viewMode = 'list';
    renderPage();
    expect(screen.getByRole('link', { name: 'Morning brief' })).toBeTruthy();
    expect(screen.queryByText('GENERAL/brief')).toBeNull();
  });

  it('the power toggle refreshes the schedule itself, not only the task list (TASKS-14)', () => {
    viewMode = 'list';
    const spy = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Enable Weekday prompts' }));
    expect(update).toHaveBeenCalledWith({ name: 'PROMPTS/prompt-weekday.md', data: { status: 'Pending' } }, expect.anything());
    const opts = update.mock.calls[0][1] as { onSuccess: () => void };
    opts.onSuccess();
    expect(spy).toHaveBeenCalledWith({ queryKey: ['schedule'] });
    spy.mockRestore();
  });
});

describe('SchedulePage refuses a schedule the scheduler cannot read (TASKS-04)', () => {
  it('Edit shows the error inline and saves nothing', async () => {
    viewMode = 'calendar';
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'fake edit task' }));
    const dialog = screen.getByRole('dialog', { name: /Edit schedule/ });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Other...' }));
    fireEvent.change(within(dialog).getByLabelText('Custom schedule'), { target: { value: 'every banana' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
    expect(update).not.toHaveBeenCalled();
    expect(within(dialog).getByText('Unrecognized schedule format: "every banana"')).toBeTruthy();
  });

  it('Create shows the error inline and creates nothing', async () => {
    viewMode = 'list';
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    const dialog = screen.getByRole('dialog', { name: /Create/ });
    fireEvent.change(within(dialog).getByLabelText('Task Name'), { target: { value: 'Banana check' } });
    fireEvent.change(within(dialog).getByLabelText('Schedule'), { target: { value: '__custom__' } });
    fireEvent.change(within(dialog).getByLabelText('Custom schedule'), { target: { value: 'every banana' } });
    fireEvent.submit(within(dialog).getByRole('button', { name: 'Create Task' }).closest('form')!);
    await waitFor(() => expect(within(dialog).getByText('Unrecognized schedule format: "every banana"')).toBeTruthy());
    expect(api.createTask).not.toHaveBeenCalled();
  });

  it('Create writes only what the user chose: no Priority, no Agent', async () => {
    viewMode = 'list';
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    const dialog = screen.getByRole('dialog', { name: /Create/ });
    fireEvent.change(within(dialog).getByLabelText('Task Name'), { target: { value: 'Banana check' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create Task' }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalled());
    const { name, content } = (api.createTask.mock.calls[0] as unknown as [{ name: string; content: string }])[0];
    expect(name).toBe('banana-check.md');
    expect(content).toContain('Schedule: daily 9:00 AM');
    expect(content).not.toMatch(/^Priority:/m);
    expect(content).not.toMatch(/^Agent:/m);
  });
});

describe('SchedulePage below lg (TASKS-10, decision D4)', () => {
  it('shows the week strip and agenda instead of the month grid', () => {
    viewMode = 'calendar';
    compact = true;
    renderPage();
    expect(screen.getByRole('group', { name: 'Week' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'fake edit task' })).toBeNull();
  });

  it('keeps FullCalendar on desktop', async () => {
    viewMode = 'calendar';
    compact = false;
    renderPage();
    expect(await screen.findByRole('button', { name: 'fake edit task' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Week' })).toBeNull();
  });
});
