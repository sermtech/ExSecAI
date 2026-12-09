// @vitest-environment jsdom
/**
 * The editor edits the raw agent.md in one monospace textarea. LIBA-18: "saved"
 * is a status beside Save in the header, not a banner that pushes the document
 * down. The server's findings are shown: errors block (a 400, nothing written),
 * warnings ride beside a save that worked. An external agent is read-only.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmContext } from '../contexts/confirm-context-value';
import { newAgentTemplate } from '../lib/agent-template';

const api = vi.hoisted(() => ({ fetchAgent: vi.fn(), updateAgent: vi.fn(), createAgent: vi.fn() }));
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), ...api }));
vi.mock('./RemoteChangedNotice', () => ({ default: () => null }));

import AgentEditorModal from './AgentEditorModal';
import { ApiError } from '../lib/api/base';

const finding = (level: 'error' | 'warning', where: string, message: string) => ({ level, file: 'agent.md', where, message });

function renderModal(props: Partial<React.ComponentProps<typeof AgentEditorModal>> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ConfirmContext.Provider value={vi.fn(async () => true)}>
        <AgentEditorModal isOpen agentName="liba-agent" onClose={vi.fn()} {...props} />
      </ConfirmContext.Provider>
    </QueryClientProvider>,
  );
}

const editor = () => screen.getByRole('textbox', { name: 'Agent file' }) as HTMLTextAreaElement;

beforeEach(() => {
  api.fetchAgent.mockReset();
  api.updateAgent.mockReset();
  api.createAgent.mockReset();
});
afterEach(cleanup);

describe('AgentEditorModal edit', () => {
  it('a successful save is announced beside Save in the header, not as a row above the editor', async () => {
    api.fetchAgent.mockResolvedValue({ name: 'liba-agent', content: '# A', editable: true, external: false, findings: [] });
    api.updateAgent.mockResolvedValue({ name: 'liba-agent', findings: [] });
    renderModal();
    await screen.findByRole('textbox', { name: 'Agent file' });
    fireEvent.change(editor(), { target: { value: '# B' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    const status = await screen.findByRole('status');
    expect(status.textContent).toMatch(/saved/i);
    // Same row as Save and Close: the header, which does not grow.
    const dialog = screen.getByRole('dialog');
    const close = screen.getByRole('button', { name: 'Close' });
    const header = Array.from(dialog.children).find((c) => c.contains(close));
    expect(header?.contains(status)).toBe(true);
    expect(status.compareDocumentPosition(editor()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(api.updateAgent).toHaveBeenCalledWith('liba-agent', { content: '# B' }));
  });

  it('an external agent is read-only: no Save and no save hint', async () => {
    api.fetchAgent.mockResolvedValue({ name: 'gm', content: '# A', editable: false, external: true, source: 'claude', findings: [] });
    renderModal();
    await screen.findByRole('textbox', { name: 'Agent file' });
    expect(editor().readOnly).toBe(true);
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(screen.queryByText(/Ctrl\+S/)).toBeNull();
    expect(screen.getByText(/external/)).toBeTruthy();
  });

  it('a refused save (400) lists the findings with where and message, and does not say Saved', async () => {
    api.fetchAgent.mockResolvedValue({ name: 'liba-agent', content: '# A', editable: true, external: false, findings: [] });
    api.updateAgent.mockRejectedValue(new ApiError(400, JSON.stringify({
      error: 'invalid agent',
      findings: [finding('error', 'color', 'color must be #rrggbb, not "red"'), finding('warning', 'skills', 'not installed: x')],
    })));
    renderModal();
    await screen.findByRole('textbox', { name: 'Agent file' });
    fireEvent.change(editor(), { target: { value: '# B' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    const list = await screen.findByRole('list', { name: 'Findings' });
    expect(list.textContent).toContain('error: color');
    expect(list.textContent).toContain('color must be #rrggbb');
    expect(list.textContent).toContain('warning: skills');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a save that worked still shows its warnings', async () => {
    api.fetchAgent.mockResolvedValue({ name: 'liba-agent', content: '# A', editable: true, external: false, findings: [] });
    api.updateAgent.mockResolvedValue({ name: 'liba-agent', findings: [finding('warning', 'skills', 'not installed: x')] });
    renderModal();
    await screen.findByRole('textbox', { name: 'Agent file' });
    fireEvent.change(editor(), { target: { value: '# B' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    expect((await screen.findByRole('status')).textContent).toMatch(/saved/i);
    expect(screen.getByRole('list', { name: 'Findings' }).textContent).toContain('not installed: x');
  });
});

describe('AgentEditorModal create', () => {
  it('is prefilled from the template and needs a valid name before Create', async () => {
    renderModal({ create: true, agentName: undefined });
    expect(editor().value).toBe(newAgentTemplate('New Agent'));
    const create = screen.getByRole('button', { name: /Create/ }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: /Agent name/ }), { target: { value: 'bad name!' } });
    expect(screen.getByText(/Use only letters, digits/)).toBeTruthy();
    expect(create.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: /Agent name/ }), { target: { value: 'Liba_Agent-1.x' } });
    expect(create.disabled).toBe(false);
  });

  it('posts the typed name and the edited file, then reports the created name', async () => {
    api.createAgent.mockResolvedValue({ name: 'liba-agent', findings: [] });
    const onCreated = vi.fn();
    renderModal({ create: true, agentName: undefined, onCreated });
    fireEvent.change(screen.getByRole('textbox', { name: /Agent name/ }), { target: { value: 'liba-agent' } });
    fireEvent.change(editor(), { target: { value: 'edited' } });
    fireEvent.click(screen.getByRole('button', { name: /Create/ }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('liba-agent'));
    expect(api.createAgent).toHaveBeenCalledWith({ name: 'liba-agent', content: 'edited' });
  });

  it('a refused create shows the findings and keeps the dialog', async () => {
    api.createAgent.mockRejectedValue(new ApiError(400, JSON.stringify({
      error: 'invalid agent',
      findings: [finding('error', 'kind', 'kind "x" is not one of owner, specialist, system')],
    })));
    const onCreated = vi.fn();
    renderModal({ create: true, agentName: undefined, onCreated });
    fireEvent.change(screen.getByRole('textbox', { name: /Agent name/ }), { target: { value: 'liba-agent' } });
    fireEvent.click(screen.getByRole('button', { name: /Create/ }));
    expect((await screen.findByRole('list', { name: 'Findings' })).textContent).toContain('kind "x"');
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('a name clash (409) shows the server reason', async () => {
    api.createAgent.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'Agent "liba-agent" already exists' })));
    renderModal({ create: true, agentName: undefined });
    fireEvent.change(screen.getByRole('textbox', { name: /Agent name/ }), { target: { value: 'liba-agent' } });
    fireEvent.click(screen.getByRole('button', { name: /Create/ }));
    expect((await screen.findByRole('alert')).textContent).toBe('Agent "liba-agent" already exists');
  });
});

describe('AgentEditorModal Settings view', () => {
  const FILE = newAgentTemplate('Helper');
  const openSettings = async (content = FILE, extra: Record<string, unknown> = {}) => {
    api.fetchAgent.mockResolvedValue({ name: 'liba-agent', content, editable: true, external: false, findings: [], ...extra });
    renderModal();
    await screen.findByRole('textbox', { name: 'Agent file' });
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
  };
  const showText = () => {
    fireEvent.click(screen.getByRole('tab', { name: 'Text' }));
    return editor().value;
  };

  it('opens on the raw text; the Settings tab shows one control per key with the file\'s value', async () => {
    await openSettings();
    expect(screen.queryByRole('textbox', { name: 'Agent file' })).toBeNull();
    expect((screen.getByRole('combobox', { name: /Kind/ }) as HTMLSelectElement).value).toBe('specialist');
    expect(Array.from((screen.getByRole('combobox', { name: /Kind/ }) as HTMLSelectElement).options).map((o) => o.value)).toEqual(['owner', 'specialist', 'system']);
    expect(screen.getByRole('checkbox', { name: /Private/ }).getAttribute('aria-checked')).toBe('false');
    expect((screen.getByLabelText(/Budget/) as HTMLInputElement).type).toBe('number');
    expect((screen.getByLabelText(/Color/) as HTMLInputElement).type).toBe('color');
    expect((screen.getByLabelText(/Wake schedule/) as HTMLInputElement).type).toBe('text');
    expect(screen.getByText('separate with ;')).toBeTruthy();
    expect((screen.getByLabelText(/Description/) as HTMLInputElement).value).toMatch(/^Helps with one kind of work/);
  });

  it('editing a field changes only its line in the raw text, and the body is untouched', async () => {
    await openSettings();
    fireEvent.change(screen.getByRole('combobox', { name: /Kind/ }), { target: { value: 'owner' } });
    fireEvent.change(screen.getByLabelText(/Wake schedule/), { target: { value: 'daily 07:00; weekly sunday 18:00' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Private/ }));
    const text = showText();
    expect(text).toBe(FILE
      .replace('kind: specialist', 'kind: owner')
      .replace('wake_schedule:\n', 'wake_schedule: daily 07:00; weekly sunday 18:00\n')
      .replace('private: false', 'private: true'));
  });

  it('Save sends the same text through the same PUT; a refusal shows the findings the same way', async () => {
    await openSettings();
    api.updateAgent.mockRejectedValue(new ApiError(400, JSON.stringify({
      error: 'invalid agent',
      findings: [finding('error', 'budget_runs_per_week', 'budget_runs_per_week must be above 0 while a wake_ key is set')],
    })));
    fireEvent.change(screen.getByLabelText(/Wake schedule/), { target: { value: 'daily 07:00' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    expect((await screen.findByRole('list', { name: 'Findings' })).textContent).toContain('budget_runs_per_week must be above 0');
    expect(api.updateAgent).toHaveBeenCalledWith('liba-agent', { content: FILE.replace('wake_schedule:\n', 'wake_schedule: daily 07:00\n') });
  });

  it('keeps CRLF in a CRLF file', async () => {
    await openSettings(FILE.replace(/\n/g, '\r\n'));
    fireEvent.change(screen.getByLabelText(/Budget/), { target: { value: '4' } });
    // A textarea's value is always LF, so the CRLF is read off what Save sends.
    api.updateAgent.mockResolvedValue({ name: 'liba-agent', findings: [] });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(api.updateAgent).toHaveBeenCalled());
    const sent = (api.updateAgent.mock.calls[0][1] as { content: string }).content;
    expect(sent).toBe(FILE.replace(/\n/g, '\r\n').replace('budget_runs_per_week: 0', 'budget_runs_per_week: 4'));
  });

  it('a required field left blank says so; an optional blank one does not', async () => {
    await openSettings();
    fireEvent.change(screen.getByLabelText(/Description/), { target: { value: '' } });
    expect(screen.getByText(/needs a value/)).toBeTruthy();
    expect(screen.getAllByText(/needs a value/)).toHaveLength(1);
  });

  it('a file the form cannot read says why, and the raw text still works', async () => {
    await openSettings('# A');
    expect(screen.getByText(/no frontmatter block/)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: /Kind/ })).toBeNull();
    expect(showText()).toBe('# A');
  });

  it('an external agent\'s fields are disabled', async () => {
    await openSettings(FILE, { editable: false, external: true, source: 'claude' });
    expect((screen.getByRole('combobox', { name: /Kind/ }) as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText(/Description/) as HTMLInputElement).readOnly).toBe(true);
    expect((screen.getByRole('checkbox', { name: /Private/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a new agent can be set up in the form: the template is the text', async () => {
    renderModal({ create: true, agentName: undefined });
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    fireEvent.change(screen.getByLabelText(/Color/), { target: { value: '#0ea5e9' } });
    expect(showText()).toBe(newAgentTemplate('New Agent').replace('color: #64748b', 'color: #0ea5e9'));
  });
});
