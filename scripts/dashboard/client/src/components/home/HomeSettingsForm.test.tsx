// @vitest-environment jsdom
/**
 * Home settings (AC9): one form for Settings > Home and the Customize sheet.
 * It saves the whole `home` key through PUT /api/settings and shows the
 * server's refusal as written.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '../../lib/api/base';
import type { HomeSettings } from '../../lib/types/home';

const api = vi.hoisted(() => ({ saveHomeSettings: vi.fn() }));
vi.mock('../../lib/api/home', () => api);

import { HomeSettingsForm } from './HomeSettingsForm';

const SETTINGS: HomeSettings = {
  googleRefreshAt: '06:00',
  accounts: null,
  weather: { enabled: true, mode: 'last', lat: null, lon: null, label: null, units: 'F' },
  tasks: { lists: [], overdueDays: 30, includeUndated: true },
  todos: { cli: null },
  panels: [
    { id: 'agenda', visible: true, rows: 6 }, { id: 'mail', visible: true, rows: 3 },
    { id: 'tasks', visible: true, rows: 5 },
  ],
};
const ACCOUNTS = [
  { email: 'me@x.com', label: 'Personal', asOf: null, error: null },
  { email: 'professor@church.org', label: 'Church', asOf: null, error: null },
];
const LISTS = [{ account: 'me@x.com', id: 'L1', title: 'My tasks' }, { account: 'professor@church.org', id: 'L2', title: 'Board' }];

function renderForm(settings = SETTINGS) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <HomeSettingsForm settings={settings} accounts={ACCOUNTS} taskLists={LISTS} />
    </QueryClientProvider>,
  );
}
const saveButton = () => screen.getByRole('button', { name: /Save/ }) as HTMLButtonElement;
const saved = () => api.saveHomeSettings.mock.calls.at(-1)![0] as HomeSettings;

beforeEach(() => { api.saveHomeSettings.mockReset(); api.saveHomeSettings.mockResolvedValue({ ok: true }); });
afterEach(cleanup);

describe('HomeSettingsForm', () => {
  it('starts from the effective settings, Save off until something changes', () => {
    renderForm();
    expect((screen.getByLabelText('Read Google every morning at') as HTMLInputElement).value).toBe('06:00');
    expect(screen.getByRole('checkbox', { name: 'Show the weather' }).getAttribute('aria-checked')).toBe('true');
    expect(saveButton().disabled).toBe(true);
  });

  it('saves the whole home key with the edited morning time', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Read Google every morning at'), { target: { value: '05:30' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.saveHomeSettings).toHaveBeenCalledTimes(1));
    expect(saved()).toEqual({ ...SETTINGS, googleRefreshAt: '05:30' });
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  it("shows the server's refusal as written", async () => {
    api.saveHomeSettings.mockRejectedValue(new ApiError(400, JSON.stringify({ error: 'Morning time must be HH:MM, 00:00-23:59' })));
    renderForm();
    fireEvent.change(screen.getByLabelText('Read Google every morning at'), { target: { value: '23:59' } });
    fireEvent.click(saveButton());
    expect((await screen.findByRole('alert')).textContent).toBe('Morning time must be HH:MM, 00:00-23:59');
  });

  it('accounts: the default list, or a custom one seeded from the accounts Home reads', async () => {
    renderForm();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Every account in the calendar settings' }));
    const labels = screen.getAllByLabelText('Label') as HTMLInputElement[];
    expect(labels.map((i) => i.value)).toEqual(['Personal', 'Church']);
    fireEvent.change(labels[1], { target: { value: 'ORG' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove me@x.com' }));
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.saveHomeSettings).toHaveBeenCalled());
    expect(saved().accounts).toEqual([{ email: 'professor@church.org', label: 'ORG' }]);
  });

  it('weather: a fixed place with coordinates and units', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'fixed' } });
    fireEvent.change(screen.getByLabelText('Place name'), { target: { value: 'Lakeside' } });
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '38.56' } });
    fireEvent.change(screen.getByLabelText('Longitude'), { target: { value: '-97.27' } });
    fireEvent.change(screen.getByLabelText('Units'), { target: { value: 'C' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.saveHomeSettings).toHaveBeenCalled());
    expect(saved().weather).toEqual({ enabled: true, mode: 'fixed', lat: 38.56, lon: -97.27, label: 'Lakeside', units: 'C' });
  });

  it('tasks: list ticks, overdue days, undated; todos: the CLI path', async () => {
    renderForm();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Church: Board' }));
    fireEvent.change(screen.getByLabelText('Hide overdue tasks older than (days)'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show tasks with no due date' }));
    fireEvent.change(screen.getByLabelText('Manager CLI path'), { target: { value: 'E:/PROJECTS/toolbox/manager.py' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.saveHomeSettings).toHaveBeenCalled());
    expect(saved().tasks).toEqual({ lists: ['L2'], overdueDays: 7, includeUndated: false });
    expect(saved().todos).toEqual({ cli: 'E:/PROJECTS/toolbox/manager.py' });
  });

  it('panels: order, visibility and rows', async () => {
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Move Inbox up' }));
    const inbox = screen.getByLabelText('Inbox rows').closest('li') as HTMLElement;
    fireEvent.click(within(inbox).getByRole('checkbox', { name: 'Show' }));
    fireEvent.change(screen.getByLabelText('Tasks rows'), { target: { value: '8' } });
    expect((screen.getByRole('button', { name: 'Move Inbox up' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.saveHomeSettings).toHaveBeenCalled());
    expect(saved().panels).toEqual([
      { id: 'mail', visible: false, rows: 3 }, { id: 'agenda', visible: true, rows: 6 }, { id: 'tasks', visible: true, rows: 8 },
    ]);
  });
});
