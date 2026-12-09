// @vitest-environment jsdom
/**
 * Edit persona drawer: the agent.md sections as short fields, saved through the one PUT with the
 * file rebuilt by lib/agent-persona. A refused save (400) shows the findings and writes nothing;
 * Escape closes; the phone gets the same drawer full screen.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmContext } from '../contexts/confirm-context-value';

const api = vi.hoisted(() => ({ fetchAgent: vi.fn(), updateAgent: vi.fn(), fetchAgentSkills: vi.fn() }));
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), ...api }));

import AgentPersonaDrawer from './AgentPersonaDrawer';
import { ApiError } from '../lib/api/base';

const FILE = [
  '---', 'description: Owns my studies.', 'kind: owner', 'private: true', 'budget_runs_per_week: 10',
  'wake_schedule: daily 07:00', 'wake_email:', 'wake_email_account:', 'wake_deadline_within: 3d',
  'skills: google-all', 'color: #22c55e', '---',
  '# Agent: Studies', '', '## Persona', 'Calm coach.', '', '## Rules', '- Never on Weekend.', '', '## Goals',
  '- Finish CRS201 by 2026-12-15.', '', '## Do without asking', 'Read and draft.', '', '## Ask me first', '- Pay.', '',
].join('\r\n');

const agentReply = (over: object = {}) => ({
  name: 'studies', content: FILE, source: 'app', editable: true, external: false, findings: [], profile: null, profileError: null, ...over,
});

function renderDrawer(props: Partial<React.ComponentProps<typeof AgentPersonaDrawer>> = {}, confirm = vi.fn(async () => true)) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const onViewRaw = vi.fn();
  const view = render(
    <QueryClientProvider client={qc}>
      <ConfirmContext.Provider value={confirm}>
        <MemoryRouter>
          <AgentPersonaDrawer agentName="studies" onClose={onClose} onViewRaw={onViewRaw} {...props} />
        </MemoryRouter>
      </ConfirmContext.Provider>
    </QueryClientProvider>,
  );
  return { ...view, onClose, onViewRaw, qc, confirm };
}

beforeEach(() => {
  api.fetchAgent.mockReset().mockResolvedValue(agentReply());
  api.updateAgent.mockReset();
  api.fetchAgentSkills.mockReset().mockResolvedValue({ agent: 'studies', skills: [
    { name: 'weekly-plan', description: 'Plan the week', status: 'approved', proposed: '', approved: '', problems: [] },
    { name: 'half-baked', description: '', status: 'proposed', proposed: '', approved: '', problems: [] },
  ] });
});
// jsdom has no layout, so every offsetParent is null and the focus trap would see nothing focusable.
const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');
beforeEach(() => { Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentNode; } }); });
afterEach(() => {
  cleanup();
  if (offsetParent) Object.defineProperty(HTMLElement.prototype, 'offsetParent', offsetParent);
});

const ready = () => screen.findByRole('textbox', { name: 'Persona' });

describe('AgentPersonaDrawer: what it shows', () => {
  it('opened at Wake-ups (focusWake), it scrolls to that section and puts the cursor in Wake schedule', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    renderDrawer({ focusWake: true });
    const field = (await screen.findByLabelText(/Wake schedule/)) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(scrolled.mock.contexts[0]).toBe(screen.getByRole('region', { name: 'Wake-ups' }));
  });

  it('opened plainly, neither scrolls nor moves the cursor to Wake-ups', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    renderDrawer();
    const field = (await screen.findByLabelText(/Wake schedule/)) as HTMLInputElement;
    expect(document.activeElement).not.toBe(field);
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('shows every section from the file: persona text, one row per bullet, wake-ups and skills', async () => {
    renderDrawer();
    expect(((await ready()) as HTMLTextAreaElement).value).toBe('Calm coach.');
    expect((screen.getByRole('textbox', { name: 'Rules 1' }) as HTMLInputElement).value).toBe('Never on Weekend.');
    expect((screen.getByRole('textbox', { name: 'Goals 1' }) as HTMLInputElement).value).toBe('Finish CRS201 by 2026-12-15.');
    expect((screen.getByRole('textbox', { name: 'Ask me first 1' }) as HTMLInputElement).value).toBe('Pay.');
    // A section the owner wrote as prose is one textarea, not a broken list.
    expect((screen.getByRole('textbox', { name: 'Do without asking' }) as HTMLTextAreaElement).value).toBe('Read and draft.');
    expect((screen.getByLabelText(/Wake schedule/) as HTMLInputElement).value).toBe('daily 07:00');
    expect((screen.getByLabelText(/Budget/) as HTMLInputElement).value).toBe('10');
    expect((screen.getByRole('textbox', { name: 'Skills' }) as HTMLInputElement).value).toBe('google-all');
  });

  it('lists only the approved own skills, with a link to the agent page', async () => {
    renderDrawer();
    await ready();
    const list = await screen.findByTestId('own-skills');
    expect(within(list).getByText('weekly-plan')).toBeTruthy();
    expect(within(list).queryByText('half-baked')).toBeNull();
    expect(screen.getByRole('link', { name: /Manage skills/ }).getAttribute('href')).toBe('/agents/studies');
  });

  it('a private agent still opens and edits (the owner\'s own data)', async () => {
    renderDrawer();
    await ready();
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  });

  it('an external agent is read-only: no Save, no Add or Remove, fields not editable', async () => {
    api.fetchAgent.mockResolvedValue(agentReply({ external: true, editable: false, source: 'plugin' }));
    renderDrawer();
    await ready();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to Rules' })).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Persona' }) as HTMLTextAreaElement).readOnly).toBe(true);
  });
});

describe('AgentPersonaDrawer: save', () => {
  it('sends the whole file rebuilt from the edits (CRLF kept, untouched bytes kept) and says Saved', async () => {
    api.updateAgent.mockResolvedValue({ name: 'studies', findings: [] });
    const { qc } = renderDrawer();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await ready();
    fireEvent.change(screen.getByRole('textbox', { name: 'Rules 1' }), { target: { value: 'Never on Weekend or Friday night.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Goals' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Goals 2' }), { target: { value: 'Second goal 2027-01-01' } });
    fireEvent.change(screen.getByLabelText(/Wake schedule/), { target: { value: 'daily 08:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const status = await screen.findByRole('status');
    expect(status.textContent).toMatch(/Saved/);
    const expected = FILE
      .replace('- Never on Weekend.', '- Never on Weekend or Friday night.')
      .replace('- Finish CRS201 by 2026-12-15.', '- Finish CRS201 by 2026-12-15.\r\n- Second goal 2027-01-01')
      .replace('wake_schedule: daily 07:00', 'wake_schedule: daily 08:00');
    expect(api.updateAgent).toHaveBeenCalledWith('studies', { content: expected });
    // The agents data is refreshed.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['agents'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['agent', 'studies'] });
  });

  it('Save stays off until something changed, and removing a row removes only that bullet', async () => {
    api.updateAgent.mockResolvedValue({ name: 'studies', findings: [] });
    renderDrawer();
    await ready();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ask me first 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateAgent).toHaveBeenCalledWith('studies', { content: FILE.replace('- Pay.\r\n', '') }));
  });

  it('a refused save (400) shows the findings in the drawer, keeps the edits and never says Saved', async () => {
    api.updateAgent.mockRejectedValue(new ApiError(400, JSON.stringify({
      error: 'refused', findings: [{ level: 'error', file: 'agent.md', where: 'Goals', message: 'An owner needs a goal with a date' }],
    })));
    renderDrawer();
    await ready();
    fireEvent.change(screen.getByRole('textbox', { name: 'Goals 1' }), { target: { value: 'No date here' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const list = await screen.findByRole('list', { name: 'Findings' });
    expect(list.textContent).toContain('An owner needs a goal with a date');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText(/Not saved: 1 error/).textContent).toContain('The file on disk is unchanged');
    expect((screen.getByRole('textbox', { name: 'Goals 1' }) as HTMLInputElement).value).toBe('No date here');
  });

  it('another failure shows the server reason', async () => {
    api.updateAgent.mockRejectedValue(new ApiError(403, JSON.stringify({ error: 'Global agents are read-only' })));
    renderDrawer();
    await ready();
    fireEvent.change(screen.getByRole('textbox', { name: 'Persona' }), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Global agents are read-only');
  });
});

describe('AgentPersonaDrawer: rows', () => {
  it('a line break typed into a row becomes a space, so a bullet never splits in two', async () => {
    renderDrawer();
    await ready();
    const row = screen.getByRole('textbox', { name: 'Rules 1' });
    fireEvent.change(row, { target: { value: 'one\ntwo' } });
    expect((row as HTMLTextAreaElement).value).toBe('one two');
  });

  it('every icon button has a name', async () => {
    renderDrawer();
    await ready();
    const dialog = screen.getByRole('dialog');
    for (const b of dialog.querySelectorAll('button')) expect((b.getAttribute('aria-label') ?? b.textContent ?? '').trim()).not.toBe('');
  });
});

describe('AgentPersonaDrawer: closing and raw', () => {
  it('Escape closes a clean drawer', async () => {
    const { onClose } = renderDrawer();
    await ready();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('Escape with unsaved edits asks first, and stays open when declined', async () => {
    const confirm = vi.fn(async () => false);
    const { onClose } = renderDrawer({}, confirm);
    await ready();
    fireEvent.change(screen.getByRole('textbox', { name: 'Persona' }), { target: { value: 'Changed' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('an Escape a menu already consumed does not close the drawer', async () => {
    const { onClose } = renderDrawer();
    await ready();
    const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    e.preventDefault();
    document.dispatchEvent(e);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('the close button has a name and closes', async () => {
    const { onClose } = renderDrawer();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Close persona editor' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('View raw hands over to the raw editor', async () => {
    const { onViewRaw } = renderDrawer();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: /View raw/ }));
    await waitFor(() => expect(onViewRaw).toHaveBeenCalled());
  });

  it('is a labelled dialog with focus inside, full screen below lg and a 28rem side drawer from lg', async () => {
    renderDrawer();
    await ready();
    const dialog = screen.getByRole('dialog', { name: /Edit persona: studies/ });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(dialog.className).toContain('inset-0');
    expect(dialog.className).toContain('lg:w-[28rem]');
  });

  it('Tab from the last control wraps to the first (focus trap)', async () => {
    renderDrawer();
    await ready();
    const dialog = screen.getByRole('dialog');
    const focusable = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input, textarea, a[href]')];
    const last = focusable[focusable.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(focusable[0]);
  });
});
