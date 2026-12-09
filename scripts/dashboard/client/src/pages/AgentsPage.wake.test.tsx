// @vitest-environment jsdom
/** The roster: an agent that has wake-ups gets Pause / Play on its row; an agent without shows nothing. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import { ConfirmContext } from '../contexts/confirm-context-value';
import { NullStreamHub } from '../test-utils/null-stream-hub';
import type { AgentSummary, WakeAgentState } from '../lib/types';

const h = vi.hoisted(() => ({ wake: [] as WakeAgentState[], change: vi.fn() }));
const row = (name: string): AgentSummary =>
  ({ id: name, name, role: 'r', fileName: name, source: 'app', editable: true, external: false, findings: [] });
vi.mock('../lib/api', async (orig) => ({
  ...(await orig<typeof import('../lib/api')>()),
  fetchAgents: vi.fn(async () => [row('active'), row('sleeper'), row('plain')]),
  fetchAgentTrash: vi.fn(async () => []),
  fetchWakeState: vi.fn(async () => h.wake),
  changeAgentWake: (...a: unknown[]) => h.change(...a),
}));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

import AgentsPage from './AgentsPage';

beforeEach(() => {
  installMatchMedia(false);
  h.change.mockReset();
  h.change.mockResolvedValue({ ok: true, changed: [], skipped: [] });
  h.wake = [
    { slug: 'active', state: 'running', tasks: [] },
    { slug: 'sleeper', state: 'paused', tasks: [] },
  ];
});
afterEach(cleanup);

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <NullStreamHub><QueryClientProvider client={qc}>
      <ConfirmContext.Provider value={vi.fn(async () => true)}>
        <MemoryRouter><AgentsPage /></MemoryRouter>
      </ConfirmContext.Provider>
    </QueryClientProvider></NullStreamHub>,
  );
}

describe('AgentsPage wake-ups', () => {
  it('a running agent shows Pause, a paused one Play, an agent with no wake tasks nothing', async () => {
    renderPage();
    expect(await screen.findByRole('button', { name: 'Pause wake-ups for active' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play wake-ups for sleeper' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /wake-ups for plain/ })).toBeNull();
    expect(screen.getAllByTestId('wake-state').map(e => e.textContent)).toEqual(['Wakes on its own', 'Paused']);
  });

  it('pressing Pause calls the API for that agent', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Pause wake-ups for active' }));
    await waitFor(() => expect(h.change).toHaveBeenCalledWith({ slug: 'active', action: 'pause' }));
  });
});
