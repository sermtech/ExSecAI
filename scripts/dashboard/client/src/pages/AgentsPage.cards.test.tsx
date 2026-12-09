// @vitest-environment jsdom
/**
 * /agents as cards (phase 3 of the left-panel plan): kind and state chips, a search box, a Needs me
 * badge read from the same chat view-model as the navigator, Pause / Play only for an agent with
 * wake tasks, last run and next wake from the scheduler, and the navigator's agent "..." menu with
 * its Edit persona drawer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import { ConfirmContext } from '../contexts/confirm-context-value';
import { StreamHubContext } from '../contexts/stream-hub-context-value';
import type { StreamHubClient } from '../lib/stream-hub-client';
import { OPEN_CHAT_PANEL_EVENT } from '../lib/chat-open';
import type { Agent, AgentSummary, SchedulerStatus, WakeAgentState } from '../lib/types';

const h = vi.hoisted(() => ({
  agents: [] as AgentSummary[],
  wake: [] as WakeAgentState[],
  scheduler: { enabled: true, jobs: [] } as SchedulerStatus,
  kinds: {} as Record<string, string>,
  chats: [] as { id: string; backend: string }[],
  persona: vi.fn(),
  editor: vi.fn(),
  download: vi.fn(),
}));
const row = (name: string, role: string): AgentSummary =>
  ({ id: name, name, role, fileName: name, source: 'app', editable: true, external: false, findings: [] });
const profile = (name: string): Agent => ({
  name, content: '', source: 'app', editable: true, external: false, findings: [], profileError: null,
  profile: { name, body: '', skills: [], frontmatter: { kind: h.kinds[name], color: '#336699' } },
});
vi.mock('../lib/api', async (orig) => ({
  ...(await orig<typeof import('../lib/api')>()),
  fetchAgents: vi.fn(async () => [...h.agents]),
  fetchAgent: vi.fn(async (name: string) => profile(name)),
  fetchAgentTrash: vi.fn(async () => []),
  fetchWakeState: vi.fn(async () => h.wake),
  fetchSchedulerStatus: vi.fn(async () => h.scheduler),
  downloadAgent: (...a: unknown[]) => h.download(...a),
}));
vi.mock('../lib/api/chat-projects', async (orig) => ({
  ...(await orig<typeof import('../lib/api/chat-projects')>()),
  fetchChatProjects: vi.fn(async () => ({
    projects: [{
      id: 'ministry', name: 'ministry', directory: '', kind: 'agent', color: null, terminals: [],
      chats: h.chats.map((c) => ({ ...c, title: 't', updatedAt: '2026-11-18T10:00:00Z', pinned: false, archived: false, preview: null, parentChatId: null, model: null, agent: null, messageCount: 1, costUsd: null })),
    }],
  })),
}));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../components/AgentPersonaDrawer', () => ({ default: (p: unknown) => { h.persona(p); return <div data-testid="persona-drawer" />; } }));
vi.mock('../components/AgentEditorModal', () => ({ default: (p: unknown) => { h.editor(p); return null; } }));

import AgentsPage from './AgentsPage';

let pushActivity: (snapshot: unknown) => void;
function renderPage() {
  const handlers = new Map<string, (s: unknown) => void>();
  pushActivity = (snapshot) => act(() => handlers.get('chat-activity')?.(snapshot));
  const client = {
    subscribe: (topic: string, fn: (s: unknown) => void) => { handlers.set(topic, fn); return () => handlers.delete(topic); },
    isConnected: () => true,
    onStatusChange: () => () => {},
  } as unknown as StreamHubClient;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <StreamHubContext.Provider value={client}>
      <QueryClientProvider client={qc}>
        <ConfirmContext.Provider value={vi.fn(async () => true)}>
          <MemoryRouter><AgentsPage /></MemoryRouter>
        </ConfirmContext.Provider>
      </QueryClientProvider>
    </StreamHubContext.Provider>,
  );
}

const cardNames = () => within(screen.getByRole('list', { name: 'Agents' })).getAllByRole('listitem').map((li) => li.querySelector('a')?.getAttribute('aria-label'));
const chip = (name: RegExp) => screen.getByRole('button', { name, pressed: false });

beforeEach(() => {
  installMatchMedia(false);
  h.persona.mockReset();
  h.editor.mockReset();
  h.download.mockReset();
  h.agents = [row('ministry', 'Church work'), row('builder', 'Shared builder'), row('chief', 'General manager')];
  h.kinds = { ministry: 'owner', builder: 'specialist', chief: 'system' };
  h.wake = [{ slug: 'ministry', state: 'paused', tasks: [{ name: 'AGENTS/ministry-1.md', status: 'Paused' }] }];
  h.scheduler = { enabled: true, jobs: [] };
  h.chats = [{ id: 'c1', backend: 'pi' }];
});
afterEach(cleanup);

describe('AgentsPage cards', () => {
  it('draws one card per agent with its kind from the pack frontmatter', async () => {
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId('kind-badge').map((e) => e.textContent)).toEqual(['owner', 'specialist', 'system']));
    expect(cardNames()).toEqual(['ministry', 'builder', 'chief']);
  });

  it('Kind chips narrow the grid and show a count', async () => {
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId('kind-badge')).toHaveLength(3));
    expect(chip(/^Specialist\b.*1$/)).toBeTruthy();
    fireEvent.click(chip(/^Specialist/));
    expect(cardNames()).toEqual(['builder']);
    fireEvent.click(screen.getByRole('button', { name: /^Specialist/ }));
    expect(cardNames()).toEqual(['ministry', 'builder', 'chief']);
  });

  it('the Paused chip keeps an agent whose wake-ups are paused', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Play wake-ups for ministry' });
    fireEvent.click(chip(/^Paused/));
    expect(cardNames()).toEqual(['ministry']);
  });

  it('search narrows by name or description', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Play wake-ups for ministry' });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search agents' }), { target: { value: 'shared' } });
    expect(cardNames()).toEqual(['builder']);
  });

  it('says so when no agent matches', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Play wake-ups for ministry' });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search agents' }), { target: { value: 'zzz' } });
    expect(screen.getByText(/No agent matches/)).toBeTruthy();
  });
});

describe('AgentsPage Needs me and Running', () => {
  const activity = (state: string) => ({ chats: { 'general/c1': { workspaceId: 'general', chatId: 'c1', state, startedAt: null, lastAction: null, harness: 'pi', title: null, errorText: null } } });

  it('badges an agent whose chat is unread, and the Needs me chip keeps only it', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Play wake-ups for ministry' });
    expect(screen.queryByText('Needs me', { selector: 'span' })).toBeNull();
    pushActivity(activity('unread'));
    await waitFor(() => expect(screen.getByText('Needs me', { selector: 'span.rounded-full' })).toBeTruthy());
    fireEvent.click(chip(/^Needs me/));
    expect(cardNames()).toEqual(['ministry']);
  });

  it('the Running chip keeps an agent with a running chat', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Play wake-ups for ministry' });
    pushActivity(activity('running'));
    await waitFor(() => fireEvent.click(chip(/^Running/)));
    await waitFor(() => expect(cardNames()).toEqual(['ministry']));
  });
});

describe('AgentsPage wake times', () => {
  it('shows the last run from the agent\'s run record and the next wake from the scheduler, and Paused as the next wake of a paused agent', async () => {
    h.wake = [
      { slug: 'ministry', state: 'paused', tasks: [{ name: 'AGENTS/ministry-1.md', status: 'Paused' }], lastRun: null },
      { slug: 'builder', state: 'running', tasks: [{ name: 'AGENTS/builder-1.md', status: 'Completed' }], lastRun: { at: new Date(Date.now() - 3 * 3600_000 - 30_000).toISOString(), kind: 'schedule', status: 'Completed' } },
    ];
    h.scheduler = {
      enabled: true,
      jobs: [
        // lastFired is the task's Last Run field: here the time the wake-ups were played, 5 minutes ago. It is not a run.
        { taskName: 'AGENTS/builder-1.md', schedule: '', cronExpr: null, isRunning: false, state: 'active', nextRun: new Date(Date.now() + 2 * 3600_000 + 30_000).toISOString(), lastFired: new Date(Date.now() - 5 * 60_000).toISOString() },
        { taskName: 'AGENTS/ministry-1.md', schedule: '', cronExpr: null, isRunning: false, state: 'paused', lastFired: new Date(Date.now() - 5 * 60_000).toISOString() },
      ],
    };
    renderPage();
    const builder = (await screen.findByRole('button', { name: 'Pause wake-ups for builder' })).closest('li')!;
    await waitFor(() => expect(within(builder).getByText('3h ago')).toBeTruthy());
    expect(within(builder).getByText('In 2h 0m')).toBeTruthy();
    const ministry = screen.getByRole('button', { name: 'Play wake-ups for ministry' }).closest('li')!;
    expect(within(ministry).getByText('paused')).toBeTruthy();
    expect(within(ministry).getByText('never ran on its own')).toBeTruthy(); // its tasks carry a Last Run, its record has no run
    const chief = screen.getByRole('link', { name: 'chief' }).closest('li')!;
    expect(within(chief).getByText('none: runs only when you chat')).toBeTruthy();
    expect(within(chief).queryByRole('button', { name: /wake-ups for/ })).toBeNull();
  });
});

describe('AgentsPage "..." menu and Edit persona', () => {
  it('opens the navigator\'s agent menu and Edit persona opens the drawer', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for builder' }));
    const menu = await screen.findByRole('menu', { name: 'Actions for builder' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent?.trim())).toEqual(
      ['New chat', 'Set up wake-ups', 'Edit persona', 'Open memory', 'Skills', 'Mark all read', 'Download .md', 'Delete permanently...', 'Move to trash'],
    );
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Edit persona/ }));
    expect(await screen.findByTestId('persona-drawer')).toBeTruthy();
    expect(h.persona).toHaveBeenCalledWith(expect.objectContaining({ agentName: 'builder' }));
  });

  it('the drawer\'s View raw opens the .md editor on the same agent', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for builder' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Edit persona/ }));
    await screen.findByTestId('persona-drawer');
    act(() => h.persona.mock.calls.at(-1)![0].onViewRaw());
    expect(h.editor).toHaveBeenCalledWith(expect.objectContaining({ agentName: 'builder', isOpen: true }));
    expect(screen.queryByTestId('persona-drawer')).toBeNull();
  });

  it('Download .md from the menu downloads by catalog id', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for builder' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Download/ }));
    expect(h.download).toHaveBeenCalledWith('builder');
  });

  it('Delete permanently... opens the existing delete dialog', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for builder' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Delete permanently/ }));
    expect(await screen.findByRole('button', { name: /Move to Trash/ })).toBeTruthy();
  });

  it('New chat offers Pi and Claude Code and asks the chat panel for a new chat of the agent', async () => {
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(OPEN_CHAT_PANEL_EVENT, on);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for builder' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /New chat/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Claude Code/ }));
    window.removeEventListener(OPEN_CHAT_PANEL_EVENT, on);
    expect(seen).toEqual([{ intent: 'new', project: 'builder', harness: 'claude-code' }]);
  });
});
