// @vitest-environment jsdom
/**
 * Home "Today" (spec docs/plans/2026-10-28-home-today.md): the sentence, the
 * links on every row (AC6), the panel layout from settings, each source's
 * state (loading, failed, refreshing, a failed account's last good data), and
 * the task and todo edits with their rollback (AC7, AC8). The server is mocked
 * at `lib/api/home`; the stream at the hub context, as every snapshot hook is.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StreamHubContext } from '../contexts/stream-hub-context-value';
import type { StreamHubClient } from '../lib/stream-hub-client';
import { ApiError } from '../lib/api/base';
import type { HomeSettings, HomeSnapshot, HomeTask, HomeTodo } from '../lib/types/home';
import type { Favorite } from '../lib/types/favorite';

const api = vi.hoisted(() => ({
  fetchHome: vi.fn(),
  refreshHome: vi.fn(),
  createHomeTask: vi.fn(),
  patchHomeTask: vi.fn(),
  addHomeTodo: vi.fn(),
  patchHomeTodo: vi.fn(),
  saveHomeSettings: vi.fn(),
}));
vi.mock('../lib/api/home', () => api);

const favs = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock('../hooks/useFavorites', () => ({ useFavorites: () => ({ data: favs.data, isError: false }) }));
vi.mock('../components/QuickMenu', () => ({
  default: (p: { startEditing?: boolean }) => <div data-testid="quick-menu" data-editing={String(p.startEditing)} />,
}));
vi.mock('../hooks/useEvents', () => ({
  useStatus: () => ({ data: { isRunning: false, taskCounts: { pending: 0, inProgress: 2, completed: 0, failed: 0 }, dailyCost: { today: 1.84, budget: 0, budgetEnabled: false, remaining: 0, sessionCount: 1 } } }),
  useSchedule: () => ({ data: [{ taskName: 'desk-check.md', schedule: 'every 5h', status: 'Pending', enabled: true, nextRun: new Date(2026, 9, 28, 9, 0).toISOString() }] }),
}));
vi.mock('../hooks/useTasks', () => ({ useTasks: () => ({ data: [{ name: 'G/x.md', project: 'GENERAL', status: 'Failed', priority: 'High', title: 'Broken' }] }) }));
vi.mock('../hooks/useRalphLoops', () => ({ useRalphLoops: () => ({ data: [] }) }));
vi.mock('../hooks/useAutomations', () => ({ useAutomations: () => ({ data: [] }) }));
vi.mock('../components/home/useAllWorkspaceThreads', () => ({ useAllWorkspaceThreads: () => ({ threads: [], isLoading: false, isError: false }) }));

import DashboardPage from './DashboardPage';

const at = (h: number, m = 0, day = 28) => new Date(2026, 9, day, h, m).toISOString();

const SETTINGS: HomeSettings = {
  googleRefreshAt: '06:00',
  accounts: null,
  weather: { enabled: true, mode: 'last', lat: null, lon: null, label: null, units: 'F' },
  tasks: { lists: [], overdueDays: 30, includeUndated: true },
  todos: { cli: 'E:/PROJECTS/toolbox/manager.py' },
  panels: [
    { id: 'agenda', visible: true, rows: 6 }, { id: 'mail', visible: true, rows: 3 },
    { id: 'tasks', visible: true, rows: 5 }, { id: 'todos', visible: true, rows: 4 },
    { id: 'links', visible: true, rows: 4 }, { id: 'projects', visible: true, rows: 4 },
  ],
};

const task = (over: Partial<HomeTask>): HomeTask => ({
  id: 't1', account: 'me@x.com', listId: 'L1', listTitle: 'My tasks', title: 'Send board agenda', notes: null,
  due: '2026-10-27', status: 'needsAction', webViewLink: 'https://tasks.google.com/task/t1', ...over,
});
const todo = (over: Partial<HomeTodo>): HomeTodo => ({
  line: 12, raw: '- [ ] Book the youth retreat cabin #church | why | 2026-10-18 owner', text: 'Book the youth retreat cabin',
  route: 'church', why: 'why', date: '2026-10-18', who: 'owner', done: false, ...over,
});

function snapshot(over: { settings?: Partial<HomeSettings>; google?: Partial<HomeSnapshot['google']>; weather?: Partial<HomeSnapshot['weather']>; todos?: Partial<HomeSnapshot['todos']> } = {}): HomeSnapshot {
  return {
    settings: { ...SETTINGS, ...over.settings },
    google: {
      refreshing: false, lastAttemptAt: at(6), nextAutoAt: at(6, 0, 29),
      accounts: [
        { email: 'me@x.com', label: 'Personal', asOf: at(8, 11), error: null },
        { email: 'professor@church.org', label: 'Church', asOf: at(8, 11), error: null },
      ],
      agenda: [
        { id: 'e1', account: 'me@x.com', calendarId: 'primary', calendarSummary: 'Me', summary: 'Staff meeting', start: at(9, 30), end: at(10, 15), allDay: false, location: 'Zoom', htmlLink: 'https://calendar.google.com/event?eid=e1' },
        { id: 'e2', account: 'professor@church.org', calendarId: 'primary', calendarSummary: 'Church', summary: 'Prayer meeting', start: at(19), end: at(20), allDay: false, location: '', htmlLink: 'https://calendar.google.com/event?eid=e2' },
      ],
      tasks: [task({}), task({ id: 't2', title: 'Renew domain', due: '2026-10-30', webViewLink: null })],
      tasksTotal: 2, overdueHidden: 0,
      taskLists: [{ account: 'me@x.com', id: 'L1', title: 'My tasks' }, { account: 'professor@church.org', id: 'L2', title: 'Church' }],
      mail: [{ id: 'm1', threadId: 'th1', account: 'professor@church.org', from: '"Pat Example" <m@church.org>', subject: 'Roster', snippet: 'Can you confirm', date: at(7, 42), url: 'https://mail.google.com/mail/u/professor@church.org/#inbox/th1' }],
      unread: [{ email: 'me@x.com', count: 4, capped: false }, { email: 'professor@church.org', count: 7, capped: false }],
      ...over.google,
    },
    weather: {
      asOf: at(8), error: null, noLocation: false,
      data: {
        place: 'Lakeside', lat: 38.5, lon: -97.2, units: 'F',
        current: { temp: 48, code: 2, text: 'Partly cloudy' }, today: { high: 58, low: 39, precipMax: 60 },
        hours: [{ time: at(12), temp: 55, code: 2, precip: 10 }], link: 'https://open-meteo.com/forecast?lat=38.5',
      },
      ...over.weather,
    },
    todos: { asOf: at(8), error: null, openCount: 41, items: [todo({})], file: 'MEMORY/TODO.md', ...over.todos },
  };
}

function makeHub() {
  const handlers = new Map<string, (s: unknown) => void>();
  const client = {
    subscribe: (topic: string, h: (s: unknown) => void) => { handlers.set(topic, h); return () => handlers.delete(topic); },
    isConnected: () => true,
    onStatusChange: () => () => {},
  } as unknown as StreamHubClient;
  return { client, handlers };
}

let hub = makeHub();
function renderPage() {
  hub = makeHub();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <StreamHubContext.Provider value={hub.client}>
      <QueryClientProvider client={qc}>
        <MemoryRouter><DashboardPage /></MemoryRouter>
      </QueryClientProvider>
    </StreamHubContext.Provider>,
  );
}
/** The summary's bold lead renders only once the snapshot is in. */
const loaded = () => screen.findByText((_, el) => el?.tagName === 'STRONG');
const region = async (name: string) => { await loaded(); return screen.getByRole('region', { name }); };
const fail = (msg: string) => new ApiError(502, JSON.stringify({ error: msg }));

// jsdom has no matchMedia; the Customize sheet's entrance spring asks for reduced motion.
window.matchMedia = ((query: string) => ({
  matches: true, media: query, onchange: null,
  addEventListener: () => {}, removeEventListener: () => {},
  addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 28, 8, 12));
  for (const fn of Object.values(api)) fn.mockReset();
  api.fetchHome.mockResolvedValue(snapshot());
  favs.data = [];
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Today: the top', () => {
  it('greets, says the day in one sentence, and keeps Refresh and Customize neutral (C1)', async () => {
    renderPage();
    expect(await screen.findByText('2 events today, the first at 09:30.')).toBeTruthy();
    expect(screen.getByText(/1 task is overdue, and 11 emails are unread\./)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Good morning' })).toBeTruthy();
    for (const name of ['Refresh', 'Customize']) {
      expect(screen.getByRole('button', { name }).className).not.toMatch(/bg-accent/);
    }
  });

  it('the Agents line counts from the bench definitions and links to /bench', async () => {
    renderPage();
    const line = await screen.findByRole('group', { name: 'Agents' });
    expect(line.textContent).toMatch(/Needs you\s*1/);
    expect(line.textContent).toMatch(/Running\s*2/);
    expect(line.textContent).toMatch(/\$1\.84/);
    expect(within(line).getByRole('link', { name: /Open the bench/ }).getAttribute('href')).toBe('/bench');
  });

  it('Refresh asks the server and the Google panels say "Refreshing" while the read runs', async () => {
    api.refreshHome.mockResolvedValue({ refreshing: true });
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(api.refreshHome).toHaveBeenCalledTimes(1));
    for (const name of ['Today', 'Inbox', 'Tasks']) {
      await waitFor(() => expect(within(screen.getByRole('region', { name })).getByText('Refreshing')).toBeTruthy());
    }
  });

  it('a stream push replaces the snapshot', async () => {
    renderPage();
    await screen.findByText('2 events today, the first at 09:30.');
    act(() => { hub.handlers.get('home')!(snapshot({ google: { agenda: [] } })); });
    expect(await screen.findAllByText('Nothing on the calendar today.')).toHaveLength(2);
  });

  it('weather: hidden when switched off; "No location yet" when there is none', async () => {
    api.fetchHome.mockResolvedValue(snapshot({ settings: { weather: { ...SETTINGS.weather, enabled: false } } }));
    renderPage();
    await screen.findByText('2 events today, the first at 09:30.');
    expect(screen.queryByText('Lakeside')).toBeNull();
    cleanup();
    api.fetchHome.mockResolvedValue(snapshot({ weather: { data: null, asOf: null, error: 'No location yet: turn on location on your phone, or set a fixed place in Settings > Home', noLocation: true } }));
    renderPage();
    expect(await screen.findByText('No location yet')).toBeTruthy();
    cleanup();
    // Not read yet (boot, before the first fetch) is NOT "no location".
    api.fetchHome.mockResolvedValue(snapshot({ weather: { data: null, asOf: null, error: null, noLocation: false } }));
    renderPage();
    await screen.findByText('2 events today, the first at 09:30.');
    expect(screen.queryByText('No location yet')).toBeNull();
    expect(screen.getByLabelText('Weather not read yet')).toBeTruthy();
  });

  it('Customize opens the settings form in a sheet', async () => {
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    const sheet = await screen.findByRole('dialog', { name: 'Customize Home' });
    expect(within(sheet).getByRole('form', { name: 'Home settings' })).toBeTruthy();
  });
});

describe('Today: every row is a link to the real item (AC6)', () => {
  it('event, mail, task (own link and fallback), todo, favorites, weather', async () => {
    favs.data = [
      { id: 'f1', type: 'url', ref: 'https://docs.example.org', label: 'Casual docs', order: 0, addedAt: 0 },
      { id: 'f2', type: 'file', ref: 'MEMORY/NOTES.md', label: 'NOTES', order: 1, addedAt: 0 },
      { id: 'f3', type: 'page', ref: '/schedule', label: 'Calendar page', order: 2, addedAt: 0 },
      { id: 'f4', type: 'prompt', ref: 'p1', label: 'A prompt', order: 3, addedAt: 0 },
    ] satisfies Favorite[];
    renderPage();
    const external = (el: HTMLElement, href: string) => {
      expect(el.getAttribute('href')).toBe(href);
      expect(el.getAttribute('target')).toBe('_blank');
      expect(el.getAttribute('rel')).toBe('noreferrer');
    };

    const today = await region('Today');
    external(within(today).getByText('Staff meeting').closest('a')!, 'https://calendar.google.com/event?eid=e1');
    const inbox = await region('Inbox');
    external(within(inbox).getByText('Pat Example').closest('a')!, 'https://mail.google.com/mail/u/professor@church.org/#inbox/th1');
    const tasks = await region('Tasks');
    external(within(tasks).getByText('Send board agenda').closest('a')!, 'https://tasks.google.com/task/t1');
    external(within(tasks).getByText('Renew domain').closest('a')!, 'https://tasks.google.com/');
    const todos = await region('My todos');
    expect(within(todos).getByText('Book the youth retreat cabin').closest('a')!.getAttribute('href')).toBe('/files?path=MEMORY%2FTODO.md');
    const links = await region('Notes and links');
    external(within(links).getByText('Casual docs').closest('a')!, 'https://docs.example.org');
    expect(within(links).getByText('NOTES').closest('a')!.getAttribute('href')).toBe('/files?path=MEMORY%2FNOTES.md');
    expect(within(links).getByText('Calendar page').closest('a')!.getAttribute('href')).toBe('/schedule');
    expect(within(links).queryByText('A prompt')).toBeNull();
    external(screen.getByText('Lakeside').closest('a')!, 'https://open-meteo.com/forecast?lat=38.5');
  });

  it('Edit on Notes and links opens the Quick menu in edit mode', async () => {
    renderPage();
    fireEvent.click(within(await region('Notes and links')).getByRole('button', { name: 'Edit' }));
    expect(screen.getByTestId('quick-menu').getAttribute('data-editing')).toBe('true');
  });
});

describe('Today: layout from settings', () => {
  it('hidden panels are omitted, projects renders nothing, order follows settings, lists stop at rows with "N more"', async () => {
    api.fetchHome.mockResolvedValue(snapshot({
      settings: {
        panels: [
          { id: 'tasks', visible: true, rows: 1 }, { id: 'todos', visible: true, rows: 4 },
          { id: 'mail', visible: false, rows: 3 }, { id: 'agenda', visible: true, rows: 1 },
          { id: 'links', visible: true, rows: 4 }, { id: 'projects', visible: true, rows: 4 },
        ],
      },
    }));
    const { container } = renderPage();
    const tasks = await region('Tasks');
    expect(screen.queryByRole('region', { name: 'Inbox' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Projects' })).toBeNull();
    expect(within(tasks).queryByText('Renew domain')).toBeNull();
    expect(within(tasks).getByText(/more/).textContent).toMatch(/1\s*more/);
    expect(within(await region('Today')).getByText(/more today/).textContent).toMatch(/1\s*more today/);
    const sideHeadings = [...container.querySelectorAll('[data-home-grid] > div:nth-child(2) h2')].map((h) => h.textContent);
    expect(sideHeadings).toEqual(['Tasks', 'My todos', 'Notes and links']);
    const grid = container.querySelector('[data-home-grid]') as HTMLElement;
    expect(grid.className).toMatch(/@min-\[880px\]:grid/);
    expect((container.firstElementChild as HTMLElement).className.split(/\s+/)).toContain('@container');
  });
});

describe('Today: where each source stands', () => {
  it('a failed account shows its last good time and the error, glyph and words, on the Google panels (AC5)', async () => {
    api.fetchHome.mockResolvedValue(snapshot({
      google: {
        accounts: [
          { email: 'me@x.com', label: 'Personal', asOf: at(8, 11), error: null },
          { email: 'professor@church.org', label: 'Church', asOf: at(16, 58, 27), error: 'token revoked' },
        ],
      },
    }));
    renderPage();
    for (const name of ['Today', 'Inbox', 'Tasks']) {
      const r = await region(name);
      expect(within(r).getByText('Church synced yesterday 16:58')).toBeTruthy();
      expect(within(r).getByText(/token revoked/)).toBeTruthy();
    }
  });

  it('while loading, panels draw skeletons and claim nothing', () => {
    api.fetchHome.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.queryByText('Nothing on the calendar today.')).toBeNull();
    expect(screen.getByRole('region', { name: 'Today' }).querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it('when the snapshot never arrives, says so once and the panels say "Not loaded"', async () => {
    api.fetchHome.mockRejectedValue(fail('home service not running'));
    renderPage();
    expect(await screen.findByText(/Couldn't load Home: home service not running/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Today' })).getByText('Not loaded')).toBeTruthy();
  });
});

describe('Today: Google Tasks edits (AC7)', () => {
  it('tick completes in Google, the row says Completed with Undo, and Undo reopens it', async () => {
    api.patchHomeTask.mockImplementation(async (id: string, p: { status: HomeTask['status'] }) => ({ task: task({ id, status: p.status }) }));
    renderPage();
    const tasks = await region('Tasks');
    fireEvent.click(within(tasks).getByRole('button', { name: 'Complete Send board agenda' }));
    await waitFor(() => expect(api.patchHomeTask).toHaveBeenCalledWith('t1', { account: 'me@x.com', listId: 'L1', status: 'completed' }));
    expect(await within(tasks).findByText('Completed')).toBeTruthy();
    fireEvent.click(within(tasks).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(api.patchHomeTask).toHaveBeenLastCalledWith('t1', { account: 'me@x.com', listId: 'L1', status: 'needsAction' }));
    expect(await within(tasks).findByRole('button', { name: 'Complete Send board agenda' })).toBeTruthy();
  });

  it('a refused write restores the row and says why', async () => {
    api.patchHomeTask.mockRejectedValue(fail('Google said no'));
    renderPage();
    const tasks = await region('Tasks');
    fireEvent.click(within(tasks).getByRole('button', { name: 'Complete Send board agenda' }));
    expect(await within(tasks).findByText("Couldn't complete it: Google said no")).toBeTruthy();
    expect(within(tasks).getByRole('button', { name: 'Complete Send board agenda' })).toBeTruthy();
    expect(within(tasks).queryByText('Completed')).toBeNull();
  });

  it('edits the title and due date inline', async () => {
    api.patchHomeTask.mockImplementation(async (id: string) => ({ task: task({ id, title: 'Send the agenda', due: '2026-10-29' }) }));
    renderPage();
    const tasks = await region('Tasks');
    fireEvent.click(within(tasks).getByRole('button', { name: 'Edit Send board agenda' }));
    fireEvent.change(within(tasks).getByLabelText('Title'), { target: { value: 'Send the agenda' } });
    fireEvent.change(within(tasks).getByLabelText('Due date'), { target: { value: '2026-10-29' } });
    fireEvent.click(within(tasks).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.patchHomeTask).toHaveBeenCalledWith('t1', { account: 'me@x.com', listId: 'L1', title: 'Send the agenda', due: '2026-10-29' }));
    expect(await within(tasks).findByText('Send the agenda')).toBeTruthy();
  });

  it('adds a task to the chosen account and list', async () => {
    api.createHomeTask.mockResolvedValue({ task: task({ id: 'new', title: 'Call Dana Reed', account: 'professor@church.org', listId: 'L2', due: null }) });
    renderPage();
    const tasks = await region('Tasks');
    fireEvent.click(within(tasks).getByRole('button', { name: 'Add a task' }));
    fireEvent.change(within(tasks).getByLabelText('New task'), { target: { value: 'Call Dana Reed' } });
    fireEvent.change(within(tasks).getByLabelText('List'), { target: { value: 'professor@church.org\nL2' } });
    fireEvent.click(within(tasks).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.createHomeTask).toHaveBeenCalledWith({ account: 'professor@church.org', listId: 'L2', title: 'Call Dana Reed', due: null }));
    expect(await within(tasks).findByText('Call Dana Reed')).toBeTruthy();
  });
});

describe('Today: todo edits (AC8)', () => {
  it('Undo waits for the tick to reach Google: a reopen sent first would be overtaken by the tick', async () => {
    let finish: (v: unknown) => void = () => {};
    api.patchHomeTask.mockImplementation((id: string, p: { status: HomeTask['status'] }) =>
      new Promise((r) => { finish = () => r({ task: task({ id, status: p.status }) }); }));
    renderPage();
    const tasks = await region('Tasks');
    fireEvent.click(within(tasks).getByRole('button', { name: 'Complete Send board agenda' }));
    const undo = await within(tasks).findByRole('button', { name: 'Undo' });
    expect((undo as HTMLButtonElement).disabled).toBe(true);
    finish(undefined);
    await waitFor(() => expect((within(tasks).getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(false));
  });

  const RAW = todo({}).raw;

  it('Reopen waits for the tick to reach TODO.md (found live: a fast Reopen raced the tick and lost)', async () => {
    let finish: (v: unknown) => void = () => {};
    api.patchHomeTodo.mockImplementation(() => new Promise((r) => { finish = r; }));
    renderPage();
    const todos = await region('My todos');
    fireEvent.click(within(todos).getByRole('button', { name: 'Tick Book the youth retreat cabin' }));
    const reopen = await within(todos).findByRole('button', { name: 'Reopen' });
    expect((reopen as HTMLButtonElement).disabled).toBe(true);
    finish({ todos: { ...snapshot().todos, items: [], openCount: 40 } });
    await waitFor(() => expect((within(todos).getByRole('button', { name: 'Reopen' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('tick marks it done with Reopen, and Reopen sends the ticked line back', async () => {
    api.patchHomeTodo.mockResolvedValue({ todos: { ...snapshot().todos, items: [], openCount: 40 } });
    renderPage();
    const todos = await region('My todos');
    fireEvent.click(within(todos).getByRole('button', { name: 'Tick Book the youth retreat cabin' }));
    await waitFor(() => expect(api.patchHomeTodo).toHaveBeenCalledWith({ raw: RAW, action: 'done' }));
    expect(await within(todos).findByText('Done')).toBeTruthy();
    api.patchHomeTodo.mockResolvedValue({ todos: snapshot().todos });
    fireEvent.click(within(todos).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(api.patchHomeTodo).toHaveBeenLastCalledWith({ raw: RAW.replace('[ ]', '[x]'), action: 'reopen' }));
    await waitFor(() => expect(within(todos).queryByText('Done')).toBeNull());
    expect(within(todos).getByRole('button', { name: 'Tick Book the youth retreat cabin' })).toBeTruthy();
  });

  it('a refused tick puts the row back and says why', async () => {
    api.patchHomeTodo.mockRejectedValue(fail('line changed on disk'));
    renderPage();
    const todos = await region('My todos');
    fireEvent.click(within(todos).getByRole('button', { name: 'Tick Book the youth retreat cabin' }));
    expect(await within(todos).findByText("Couldn't tick it: line changed on disk")).toBeTruthy();
    expect(within(todos).getByRole('button', { name: 'Tick Book the youth retreat cabin' })).toBeTruthy();
  });

  it('edits the text and adds a todo', async () => {
    api.patchHomeTodo.mockResolvedValue({ todos: { ...snapshot().todos, items: [todo({ text: 'Book the cabin' })] } });
    api.addHomeTodo.mockResolvedValue({ todos: { ...snapshot().todos, items: [todo({ raw: '- [ ] New one', text: 'New one' }), todo({})] } });
    renderPage();
    const todos = await region('My todos');
    fireEvent.click(within(todos).getByRole('button', { name: 'Edit Book the youth retreat cabin' }));
    fireEvent.change(within(todos).getByLabelText('Todo'), { target: { value: 'Book the cabin' } });
    fireEvent.click(within(todos).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.patchHomeTodo).toHaveBeenCalledWith({ raw: RAW, action: 'edit', text: 'Book the cabin' }));
    expect(await within(todos).findByText('Book the cabin')).toBeTruthy();

    fireEvent.change(within(todos).getByLabelText('New todo'), { target: { value: 'New one' } });
    fireEvent.click(within(todos).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.addHomeTodo).toHaveBeenCalledWith('New one'));
    expect(await within(todos).findByText('New one')).toBeTruthy();
  });
});
