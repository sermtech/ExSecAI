// @vitest-environment jsdom
/**
 * "Save chat activity" -- what of an agent's activity (thinking, tool steps,
 * tool output) is written to disk with each reply. Owner ruling 2026-09-28:
 * default is NOT to save tool output ('steps'). The live view always shows
 * everything; this only governs disk. Plan: docs/plans/2026-09-28-agent-activity.md
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import ChatActivitySaveCard from './ChatActivitySaveCard';

const fetchSettings = vi.fn();
const updateSettings = vi.fn();
vi.mock('../lib/api', () => ({
  fetchSettings: () => fetchSettings(),
  updateSettings: (patch: unknown) => updateSettings(patch),
}));

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  fetchSettings.mockReset();
  updateSettings.mockReset().mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe('ChatActivitySaveCard', () => {
  it('offers the three levels, each with its explanation', async () => {
    fetchSettings.mockResolvedValue({});
    render(wrap(<ChatActivitySaveCard />));
    for (const label of ['Nothing', 'Steps, not output', 'Everything']) {
      expect(await screen.findByRole('radio', { name: new RegExp(label) })).toBeTruthy();
    }
    expect(screen.getByText(/never written to disk/i)).toBeTruthy();
  });

  it('defaults to Steps (tool output NOT saved) when the setting is unset', async () => {
    fetchSettings.mockResolvedValue({});
    render(wrap(<ChatActivitySaveCard />));
    const steps = await screen.findByRole('radio', { name: /Steps, not output/ }) as HTMLInputElement;
    await waitFor(() => expect(steps.checked).toBe(true));
  });

  it('shows the saved level and saves a change at once', async () => {
    fetchSettings.mockResolvedValue({ chat_activity_save: 'none' });
    render(wrap(<ChatActivitySaveCard />));
    const none = await screen.findByRole('radio', { name: /Nothing/ }) as HTMLInputElement;
    await waitFor(() => expect(none.checked).toBe(true));
    fireEvent.click(screen.getByRole('radio', { name: /Everything/ }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ chat_activity_save: 'full' }));
  });
});
