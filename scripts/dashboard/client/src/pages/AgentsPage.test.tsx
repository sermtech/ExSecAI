// @vitest-environment jsdom
/**
 * /agents roster and Create (calm fixes, 2026-10-27):
 * - LIBA-24: the roster is a list, so a screen reader can move agent by agent
 *   (the old cards had a heading each; the calm rows had nothing).
 * - LIBA-17: creating says so (a toast naming the agent) and brings the new row
 *   into view. The create form itself is AgentEditorModal (tested there).
 * - Each row marks its pack findings: red + first error, amber for warnings only.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import { ConfirmContext } from '../contexts/confirm-context-value';
import { NullStreamHub } from '../test-utils/null-stream-hub';
import type { AgentFinding, AgentSummary } from '../lib/types';

const h = vi.hoisted(() => ({
  agents: [] as AgentSummary[],
  editor: vi.fn(),
  toast: vi.fn(),
}));
const row = (name: string, role: string, findings: AgentFinding[] = []): AgentSummary =>
  ({ id: name, name, role, fileName: name, source: 'app', editable: true, external: false, findings });
h.agents.push(row('admin-assistant', 'Runs the office'), row('legal-reviewer', 'Reviews contracts'));
vi.mock('../lib/api', async (orig) => ({
  ...(await orig<typeof import('../lib/api')>()),
  fetchAgents: vi.fn(async () => [...h.agents]),
  fetchAgentTrash: vi.fn(async () => []),
  fetchWakeState: vi.fn(async () => []),
}));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: h.toast }) }));
vi.mock('../components/AgentEditorModal', () => ({ default: (p: unknown) => { h.editor(p); return null; } }));

import AgentsPage from './AgentsPage';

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

const scrolled: Element[] = [];
beforeEach(() => {
  installMatchMedia(false);
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  h.editor.mockReset();
  h.toast.mockReset();
  h.agents.splice(2);
});
afterEach(cleanup);

describe('AgentsPage roster', () => {
  it('is a list with one item per agent', async () => {
    renderPage();
    const list = await screen.findByRole('list', { name: 'Agents' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  });
});

describe('AgentsPage create', () => {
  it('New agent opens the editor in create mode', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'New agent' }));
    expect(h.editor).toHaveBeenCalledWith(expect.objectContaining({ create: true, isOpen: true }));
  });

  it('says it was created, closes the editor, and brings the new row into view', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'New agent' }));
    h.agents.push({ ...row('liba-agent', 'Tests things') });
    h.editor.mock.calls.at(-1)![0].onCreated('liba-agent');
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith('success', 'Created agent liba-agent'));
    await waitFor(() => expect(scrolled.some((el) => el.textContent?.includes('liba-agent'))).toBe(true));
  });
});

describe('AgentsPage findings', () => {
  it('marks an agent with an error in red with the first message, a warning-only agent in amber, a clean one not at all', async () => {
    h.agents.push(
      row('broken', 'x', [{ level: 'error', file: 'agent.md', where: 'color', message: 'color needs a value' }]),
      row('warned', 'x', [{ level: 'warning', file: 'agent.md', where: 'skills', message: 'not installed: x' }]),
    );
    renderPage();
    await screen.findByRole('list', { name: 'Agents' });
    expect(screen.getAllByTestId('finding-error').map((e) => e.textContent)).toEqual(['color needs a value']);
    expect(screen.getAllByTestId('finding-warning')).toHaveLength(1);
  });

  it('labels an external agent', async () => {
    h.agents.push({ ...row('ext', 'x'), editable: false, external: true, source: 'claude' });
    renderPage();
    expect((await screen.findAllByText(/external, read-only/)).length).toBe(1);
  });
});
