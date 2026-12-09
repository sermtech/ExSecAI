// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import FlowsPage from './FlowsPage';
import { ApiError } from '../lib/api/base';
import type { IcmInspect, IcmStep } from '../lib/icm-graph';

// The canvas is replaced by one button per step: picking a step is all the page needs from it.
vi.mock('../components/flow/FlowCanvas', () => ({
  default: (p: { onSelect?: (n: { id: string } | null) => void }) => (
    <div data-testid="canvas">
      <button type="button" onClick={() => p.onSelect?.({ id: 'protestant' })}>pick protestant</button>
      <button type="button" onClick={() => p.onSelect?.({ id: 'plain' })}>pick plain</button>
    </div>
  ),
}));

const api = vi.hoisted(() => ({
  fetchIcmFlows: vi.fn(),
  fetchIcmInspect: vi.fn(),
  fetchIcmLibrary: vi.fn(),
  postIcmNewFlow: vi.fn(),
  postIcmCopyStep: vi.fn(),
  postIcmEdit: vi.fn(),
  postIcmPromote: vi.fn(),
  postIcmRefresh: vi.fn(),
}));
vi.mock('../lib/api/icm', async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));

const kitPath = 'E:/skill/kits/lecture/FLOW.md';
const runPath = 'E:/data/RALPH/p/runs/r';
const mk = (id: string, extra: Partial<IcmStep> = {}): IcmStep => ({
  id, use: `story/${id}`, gate: null, module: null, piece: null, skipped: false, segment: 1,
  outputs: [], checks: [], flow_section: null, project_section: null, ticks: null, check_log: null, ...extra,
});
const kitInspect = (): IcmInspect => ({
  ok: true, errors: [],
  flow: { id: 'flow/lecture', version: 1, path: kitPath, sha256: 'flow-sha', notes: '' },
  steps: [mk('protestant', { flow_section: 'Write it.' }), mk('plain')],
  run: null, project: null, insert_max: 2,
});
const runInspect = (): IcmInspect => ({
  ...kitInspect(), run: { path: runPath, cursor: 0, drift: {} }, project: { path: 'E:/data/RALPH/p/PROJECT.md', sha256: 'p' },
});

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><FlowsPage /></QueryClientProvider>);
}
const openKit = async () => {
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'lecture' }));
  await screen.findByTestId('canvas');
};
afterEach(cleanup);
beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  api.fetchIcmFlows.mockResolvedValue({ flows: [{ name: 'lecture', path: kitPath }], runs: [{ name: 'r', project: 'p', path: runPath }] });
  api.fetchIcmInspect.mockImplementation(async (path: string) => (path === runPath ? runInspect() : kitInspect()));
  api.fetchIcmLibrary.mockResolvedValue([]);
  api.postIcmNewFlow.mockResolvedValue({ ok: true, path: 'E:/skill/kits/talks/FLOW.md', sha256: 's', files: [] });
  api.postIcmCopyStep.mockResolvedValue({ ok: true, sha256: 'n', step: 'protestant-2', warnings: [] });
});

// The name dialog has no accessible name on its input, so tests find it as the only textbox in the dialog.
const dialogInput = () => screen.getByRole('dialog').querySelector('input') as HTMLInputElement;

describe('FlowsPage: new flow and duplicate flow', () => {
  it('New flow posts {slug, shared: true}, reloads the list and selects the new FLOW.md', async () => {
    api.fetchIcmFlows
      .mockResolvedValueOnce({ flows: [{ name: 'lecture', path: kitPath }], runs: [] })
      .mockResolvedValue({ flows: [{ name: 'lecture', path: kitPath }, { name: 'talks', path: 'E:/skill/kits/talks/FLOW.md' }], runs: [] });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'New flow' }));
    expect(screen.getByRole('dialog').textContent).toMatch(/lowercase letters, digits and dashes/);
    fireEvent.change(dialogInput(), { target: { value: 'talks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.postIcmNewFlow).toHaveBeenCalledWith({ slug: 'talks', shared: true }));
    await waitFor(() => expect(api.fetchIcmFlows).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.fetchIcmInspect).toHaveBeenCalledWith('E:/skill/kits/talks/FLOW.md'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a new flow is selected by its LIST entry: icm.py answers the real path, the list may use the junction path', async () => {
    api.postIcmNewFlow.mockResolvedValue({ ok: true, path: 'E:/real/skill/kits/talks/FLOW.md', sha256: 's', files: [] });
    api.fetchIcmFlows
      .mockResolvedValueOnce({ flows: [{ name: 'lecture', path: kitPath }], runs: [] })
      .mockResolvedValue({ flows: [{ name: 'lecture', path: kitPath }, { name: 'talks', path: 'E:/skill/kits/talks/FLOW.md' }], runs: [] });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'New flow' }));
    fireEvent.change(dialogInput(), { target: { value: 'talks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.fetchIcmInspect).toHaveBeenCalledWith('E:/skill/kits/talks/FLOW.md'));
    expect((await screen.findByRole('button', { name: 'talks' })).getAttribute('aria-current')).toBe('true');
  });

  it('a kit that exists is refused with a message and the dialog stays open', async () => {
    api.postIcmNewFlow.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'exists', current: { sha256: 's', exists: true } })));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'New flow' }));
    fireEvent.change(dialogInput(), { target: { value: 'lecture' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('A flow named lecture already exists.');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(dialogInput().value).toBe('lecture');
    expect(api.fetchIcmInspect).not.toHaveBeenCalled();
  });

  it('a bad slug (422) shows the skill errors, a 400 its message', async () => {
    api.postIcmNewFlow.mockRejectedValueOnce(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['slug must be lowercase'] } })));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'New flow' }));
    fireEvent.change(dialogInput(), { target: { value: 'Bad Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('slug must be lowercase');
    api.postIcmNewFlow.mockRejectedValueOnce(new ApiError(400, JSON.stringify({ error: 'bad slug' })));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/bad slug/));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('Duplicate flow on a kit opens the dialog prefilled <kit>-copy and posts from', async () => {
    await openKit();
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate flow' }));
    expect(dialogInput().value).toBe('lecture-copy');
    fireEvent.change(dialogInput(), { target: { value: 'lecture-short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.postIcmNewFlow).toHaveBeenCalledWith({ slug: 'lecture-short', from: 'lecture', shared: true }));
  });

  it('a run shows none of the flow-editing controls', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /r\s*p/ }));
    await screen.findByTestId('canvas');
    for (const name of ['Duplicate flow', 'Duplicate', 'Make a shared piece...', 'Add step']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});

describe('FlowsPage: duplicate a step, share a section, reuse warnings', () => {
  it('Duplicate copies the selected step with its section right after it under `as: auto` (the skill picks the id), then re-inspects', async () => {
    await openKit();
    fireEvent.click(screen.getByRole('button', { name: 'pick protestant' }));
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    await waitFor(() => expect(api.postIcmCopyStep).toHaveBeenCalledWith({
      path: kitPath, expectSha: 'flow-sha', shared: true, from: 'lecture/protestant', as: 'auto', to: 1, section: true,
    }));
    await waitFor(() => expect(api.fetchIcmInspect).toHaveBeenCalledTimes(2));
  });

  it('a refused Duplicate shows the skill errors under the edit bar', async () => {
    api.postIcmCopyStep.mockRejectedValue(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['cannot copy'] } })));
    await openKit();
    fireEvent.click(screen.getByRole('button', { name: 'pick protestant' }));
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    expect((await screen.findByRole('alert')).textContent).toBe('cannot copy');
  });

  it('warnings of the skill show in a dismissible note', async () => {
    api.postIcmCopyStep.mockResolvedValue({ ok: true, sha256: 'n', step: 'protestant-2', warnings: ['piece is still a draft'] });
    await openKit();
    fireEvent.click(screen.getByRole('button', { name: 'pick protestant' }));
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    const note = await screen.findByRole('status');
    expect(note.textContent).toContain('piece is still a draft');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss warnings' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('Make a shared piece is off for a step without a section and opens the promote dialog for one with', async () => {
    await openKit();
    fireEvent.click(screen.getByRole('button', { name: 'pick plain' }));
    expect((screen.getByRole('button', { name: 'Make a shared piece...' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'pick protestant' }));
    fireEvent.click(screen.getByRole('button', { name: 'Make a shared piece...' }));
    expect(screen.getByRole('dialog', { name: /shared piece/i })).toBeTruthy();
    expect((screen.getByLabelText('Piece name') as HTMLInputElement).value).toBe('lecture-protestant');
  });

  it('Add step opens the node creator after the selected step', async () => {
    await openKit();
    fireEvent.click(screen.getByRole('button', { name: 'pick plain' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
    expect(await screen.findByRole('dialog', { name: 'add a node' })).toBeTruthy();
    expect(screen.getByText('After plain')).toBeTruthy();
  });
});
