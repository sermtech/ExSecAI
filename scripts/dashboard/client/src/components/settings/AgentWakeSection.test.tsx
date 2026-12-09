// @vitest-environment jsdom
/**
 * Settings > Agent wake-ups: the explanation, one big Pause all / Resume all control, and every
 * agent's own Pause / Play. State comes from the server; a click calls the API and refetches.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AgentWakeSection } from './AgentWakeSection';
import { fetchWakeState, changeAgentWake } from '../../lib/api';
import type { WakeAgentState } from '../../lib/types';

vi.mock('../../lib/api', () => ({ fetchWakeState: vi.fn(), changeAgentWake: vi.fn() }));
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => toast }));

const st = (slug: string, state: WakeAgentState['state']): WakeAgentState => ({ slug, state, tasks: [] });

function renderSection() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}><MemoryRouter><AgentWakeSection /></MemoryRouter></QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(changeAgentWake).mockResolvedValue({ ok: true, changed: [], skipped: [] });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('AgentWakeSection', () => {
  it('explains what pausing does and does not do', async () => {
    vi.mocked(fetchWakeState).mockResolvedValue([st('a', 'running')]);
    renderSection();
    await screen.findByRole('button', { name: 'Pause all agents' });
    const text = screen.getByRole('heading', { name: 'Agent wake-ups' }).closest('section')!.textContent!;
    expect(text).toMatch(/does not wake on its schedule, on deadlines or on email/);
    expect(text).toMatch(/Chatting with it still works/);
  });

  it('Pause all agents while any agent still wakes; the list shows each agent with its own button', async () => {
    vi.mocked(fetchWakeState).mockResolvedValue([st('a', 'running'), st('b', 'paused'), st('c', 'mixed')]);
    renderSection();
    const list = await screen.findByRole('list', { name: 'Agent wake-ups' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(within(list).getByRole('button', { name: 'Pause wake-ups for a' })).toBeTruthy();
    expect(within(list).getByRole('button', { name: 'Play wake-ups for b' })).toBeTruthy();
    expect(within(list).getByRole('button', { name: 'Play wake-ups for c' })).toBeTruthy(); // mixed shows Play
    fireEvent.click(screen.getByRole('button', { name: 'Pause all agents' }));
    await waitFor(() => expect(changeAgentWake).toHaveBeenCalledWith({ action: 'pause' }));
  });

  it('Resume all agents when every agent is paused', async () => {
    vi.mocked(fetchWakeState).mockResolvedValue([st('a', 'paused'), st('b', 'paused')]);
    renderSection();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume all agents' }));
    await waitFor(() => expect(changeAgentWake).toHaveBeenCalledWith({ action: 'play' }));
    expect(screen.queryByRole('button', { name: 'Pause all agents' })).toBeNull();
  });

  it('one agent button sends that agent only, and the state is read again afterwards', async () => {
    vi.mocked(fetchWakeState).mockResolvedValue([st('a', 'running'), st('b', 'running')]);
    renderSection();
    fireEvent.click(await screen.findByRole('button', { name: 'Pause wake-ups for b' }));
    await waitFor(() => expect(changeAgentWake).toHaveBeenCalledWith({ slug: 'b', action: 'pause' }));
    await waitFor(() => expect(fetchWakeState).toHaveBeenCalledTimes(2));
  });

  it('every control is at least 44px tall', async () => {
    vi.mocked(fetchWakeState).mockResolvedValue([st('a', 'running')]);
    renderSection();
    for (const name of ['Pause all agents', 'Pause wake-ups for a']) {
      expect((await screen.findByRole('button', { name })).className).toMatch(/min-h-1[12]/);
    }
  });

  it('says so when no agent has wake-ups, and shows the server error when the read fails', async () => {
    vi.mocked(fetchWakeState).mockResolvedValue([]);
    const { unmount } = renderSection();
    await screen.findByText(/No agent has wake-ups/);
    expect(screen.queryByRole('button', { name: /all agents/ })).toBeNull();
    unmount();
    vi.mocked(fetchWakeState).mockRejectedValue(new Error('boom'));
    renderSection();
    expect((await screen.findByRole('alert')).textContent).toContain('boom');
  });
});
