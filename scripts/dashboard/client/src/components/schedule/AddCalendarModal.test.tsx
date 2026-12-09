// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AddCalendarModal from './AddCalendarModal';

vi.mock('../../lib/api/calendars', () => ({
  fetchGoogleAccounts: async () => ['me@example.com'],
  fetchAccountCalendars: async () => [
    { id: 'main', summary: 'Main', primary: true },
    { id: 'work', summary: 'Work', primary: false },
  ],
}));

afterEach(cleanup);

const openCalendars = async (existingLayerIds: string[] = []) => {
  const onAdd = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AddCalendarModal existingLayerIds={existingLayerIds} onClose={vi.fn()} onAdd={onAdd} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'me@example.com' }));
  await screen.findByRole('checkbox', { name: /Work/ });
  return onAdd;
};

describe('AddCalendarModal calendar picker', () => {
  it('each calendar is a touch checkbox (ui/TouchCheckbox) named by its row', async () => {
    await openCalendars();
    const work = screen.getByRole('checkbox', { name: /Work/ });
    expect(work.tagName).toBe('BUTTON');
    expect(work.getAttribute('aria-checked')).toBe('false');
  });

  it('toggles a calendar on and off, and adds the picked ones', async () => {
    const onAdd = await openCalendars();
    const work = screen.getByRole('checkbox', { name: /Work/ });
    fireEvent.click(work);
    expect(work.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(work);
    expect(work.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(work);
    fireEvent.click(screen.getByRole('button', { name: 'Add (1)' }));
    expect(onAdd).toHaveBeenCalledWith([expect.objectContaining({ calendarId: 'work', account: 'me@example.com' })]);
  });

  it('an already-added calendar shows checked and cannot be toggled', async () => {
    await openCalendars(['gcal-me-main']);
    const main = screen.getByRole('checkbox', { name: /Main/ }) as HTMLButtonElement;
    expect(main.getAttribute('aria-checked')).toBe('true');
    expect(main.disabled).toBe(true);
  });
});
