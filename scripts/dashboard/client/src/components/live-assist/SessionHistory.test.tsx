// @vitest-environment jsdom
/**
 * Session history (D-051) in the calm redesign: rows separated by hairlines, no
 * duration-coloured left edge (the duration is mono text instead), mode and agent
 * as plain muted text, the time filter a segmented group, and the row's actions
 * (Resume, Replay, "..." with Edit label / Delete) all still reachable.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SessionHistory from './SessionHistory';

const now = new Date().toISOString();
vi.mock('../../lib/api', () => ({
  fetchLiveAssistSessions: async () => [
    { id: 's1', label: 'Board call', sessionMode: 'sliding', agentName: 'admin-assistant', createdAt: now, duration: 1250, totalChunks: 40, totalCards: 6, totalRuns: 2 },
    { id: 's2', label: 'Quick note', sessionMode: 'fresh', agentName: 'custom', createdAt: now, duration: 30, totalChunks: 1, totalCards: 1, totalRuns: 1 },
  ],
  deleteLiveAssistSession: vi.fn(),
  updateLiveAssistSessionLabel: vi.fn(),
}));

afterEach(cleanup);

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView = () => {};
});

function renderHistory(onReplay = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionHistory onReplay={onReplay} onResume={vi.fn()} />
    </QueryClientProvider>,
  );
  return onReplay;
}

describe('SessionHistory', () => {
  it('rows carry no coloured left edge and show the duration as mono text', async () => {
    renderHistory();
    const row = (await screen.findByText('Board call')).closest('[data-session-row]') as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.className).not.toMatch(/border-l-/);
    const duration = within(row).getByText(/20m|20:50|1250/);
    expect(duration.className).toMatch(/font-mono/);
  });

  it('mode and agent are muted text, not accent chips', async () => {
    renderHistory();
    const agent = await screen.findByText('admin-assistant');
    expect(agent.className).not.toMatch(/accent/);
    expect(agent.className).toMatch(/text-fg-muted/);
  });

  it('the time filter is a group of pressed buttons', async () => {
    renderHistory();
    const group = await screen.findByRole('group', { name: 'Time filter' });
    const week = within(group).getByRole('button', { name: 'This week' });
    expect(week.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(week);
    expect(week.getAttribute('aria-pressed')).toBe('true');
  });

  it('the row itself replays, and Resume / Replay are labelled menu items (LIBB-17)', async () => {
    const onReplay = renderHistory();
    await screen.findByText('Board call');
    // Unlabelled look-alike icons used to squeeze the title on a phone.
    expect(screen.queryByRole('button', { name: 'Resume session' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Board call/ }));
    expect(onReplay).toHaveBeenCalledWith('s1');
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Board call' }));
    expect(screen.getByRole('menuitem', { name: 'Resume' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Replay' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Edit label' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Delete session' })).toBeTruthy();
  });

  it('counts take the singular for one (LIBB-28)', async () => {
    renderHistory();
    const row = (await screen.findByText('Quick note')).closest('[data-session-row]') as HTMLElement;
    expect(within(row).getByText('1 chunk')).toBeTruthy();
    expect(within(row).getByText('1 card')).toBeTruthy();
  });
});
