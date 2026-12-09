// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import FlowsPage from './FlowsPage';
import { ApiError } from '../lib/api/base';
import type { IcmInspect, IcmStep } from '../lib/icm-graph';

vi.mock('../components/flow/FlowCanvas', () => ({ default: () => <div data-testid="canvas" /> }));

const api = vi.hoisted(() => ({
  fetchIcmFlows: vi.fn(),
  fetchIcmInspect: vi.fn(),
  fetchIcmLibrary: vi.fn(),
  fetchIcmRefs: vi.fn(),
  postIcmDeleteFlow: vi.fn(),
  postIcmRenameFlow: vi.fn(),
}));
vi.mock('../lib/api/icm', async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));

const talksPath = 'E:/skill/kits/talks/FLOW.md';
const runPath = 'E:/data/RALPH/p/runs/r';
const mk = (id: string): IcmStep => ({
  id, use: `story/${id}`, gate: null, module: null, piece: null, skipped: false, segment: 1,
  outputs: [], checks: [], flow_section: null, project_section: null, ticks: null, check_log: null,
});
const kitInspect = (): IcmInspect => ({
  ok: true, errors: [], flow: { id: 'flow/talks', version: 1, path: talksPath, sha256: 'flow-sha', notes: '' },
  steps: [mk('a')], run: null, project: null, insert_max: 1,
});
const runInspect = (): IcmInspect => ({ ...kitInspect(), run: { path: runPath, cursor: 0, drift: {} }, project: { path: 'E:/data/RALPH/p/PROJECT.md', sha256: 'p' } });

const flowsOf = (...names: string[]) => ({ flows: names.map((n) => ({ name: n, path: `E:/skill/kits/${n}/FLOW.md` })), runs: [{ name: 'r', project: 'p', path: runPath }] });
const openTalks = async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><FlowsPage /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'talks' }));
  await screen.findByTestId('canvas');
};

afterEach(cleanup);
beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  api.fetchIcmFlows.mockResolvedValue(flowsOf('lecture', 'talks'));
  api.fetchIcmInspect.mockImplementation(async (path: string) => (path === runPath ? runInspect() : kitInspect()));
  api.fetchIcmLibrary.mockResolvedValue([]);
  api.fetchIcmRefs.mockResolvedValue({ ok: true, projects: [], runs: [] });
});

describe('FlowsPage: delete a flow (US-12)', () => {
  it('the kit header has Rename... and Delete...; a run has neither', async () => {
    await openTalks();
    expect(screen.getByRole('button', { name: 'Rename...' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete...' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /r\s*p/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete...' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Rename...' })).toBeNull();
  });

  it('the dialog names the projects and runs using the flow and asks for the name before it enables Delete', async () => {
    api.fetchIcmRefs.mockResolvedValue({ ok: true, projects: ['E:/data/RALPH/p/PROJECT.md'], runs: [runPath] });
    await openTalks();
    fireEvent.click(screen.getByRole('button', { name: 'Delete...' }));
    const dialog = await screen.findByRole('dialog', { name: /Delete flow talks/ });
    await within(dialog).findByText('E:/data/RALPH/p/PROJECT.md');
    expect(within(dialog).getByText(runPath)).toBeTruthy();
    expect(api.fetchIcmRefs).toHaveBeenCalledWith('talks');
    const go = within(dialog).getByRole('button', { name: 'Delete' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Type the flow name to confirm'), { target: { value: 'talk' } });
    expect(go.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Type the flow name to confirm'), { target: { value: 'talks' } });
    expect(go.disabled).toBe(false);
  });

  it('says plainly when nothing uses the flow', async () => {
    await openTalks();
    fireEvent.click(screen.getByRole('button', { name: 'Delete...' }));
    expect(await screen.findByText(/No project or run in the dashboard's RALPH folder uses this flow/)).toBeTruthy();
  });

  it('Delete posts {slug, expectSha from the last inspect, shared}, refetches the list and clears the selection', async () => {
    api.postIcmDeleteFlow.mockResolvedValue({ ok: true, trashed: '.trash/talks-1' });
    await openTalks();
    api.fetchIcmFlows.mockResolvedValue(flowsOf('lecture'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete...' }));
    fireEvent.change(await screen.findByLabelText('Type the flow name to confirm'), { target: { value: 'talks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.postIcmDeleteFlow).toHaveBeenCalledWith({ slug: 'talks', expectSha: 'flow-sha', shared: true }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'talks' })).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('canvas')).toBeNull();
    expect(screen.getByText('Pick a kit or a run.')).toBeTruthy();
  });

  it('a stale sha (409) says so, keeps the dialog and re-inspects for a fresh sha', async () => {
    api.postIcmDeleteFlow.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'x', current: { sha256: 'theirs' } })));
    await openTalks();
    fireEvent.click(screen.getByRole('button', { name: 'Delete...' }));
    fireEvent.change(await screen.findByLabelText('Type the flow name to confirm'), { target: { value: 'talks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed on disk/);
    expect(screen.getByRole('dialog')).toBeTruthy();
    await waitFor(() => expect(api.fetchIcmInspect).toHaveBeenCalledTimes(2));
  });
});

describe('FlowsPage: rename a flow (US-12)', () => {
  const nameInput = () => screen.getByLabelText('New flow name') as HTMLInputElement;

  it('Rename posts {from, to, expectSha, shared}, refetches and selects the new kit by its LIST entry', async () => {
    api.postIcmRenameFlow.mockResolvedValue({ ok: true, path: 'E:/real/kits/briefs/FLOW.md', sha256: 'n' });
    await openTalks();
    api.fetchIcmFlows.mockResolvedValue(flowsOf('lecture', 'briefs'));
    fireEvent.click(screen.getByRole('button', { name: 'Rename...' }));
    await screen.findByText(/No project or run in the dashboard's RALPH folder uses this flow/);
    fireEvent.change(nameInput(), { target: { value: 'briefs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(api.postIcmRenameFlow).toHaveBeenCalledWith({ from: 'talks', to: 'briefs', expectSha: 'flow-sha', shared: true }));
    await waitFor(() => expect(api.fetchIcmInspect).toHaveBeenCalledWith('E:/skill/kits/briefs/FLOW.md'));
    expect((await screen.findByRole('button', { name: 'briefs' })).getAttribute('aria-current')).toBe('true');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('refused while projects use the flow: names them and offers Rename anyway, which resends with force', async () => {
    api.postIcmRenameFlow
      .mockRejectedValueOnce(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['1 project uses talks'], projects: ['E:/data/RALPH/p/PROJECT.md'], runs: [] } })))
      .mockResolvedValueOnce({ ok: true, path: 'x', sha256: 'n' });
    await openTalks();
    api.fetchIcmFlows.mockResolvedValue(flowsOf('lecture', 'lectures-short'));
    fireEvent.click(screen.getByRole('button', { name: 'Rename...' }));
    fireEvent.change(await screen.findByLabelText('New flow name'), { target: { value: 'lectures-short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('E:/data/RALPH/p/PROJECT.md');
    expect(api.postIcmRenameFlow).toHaveBeenCalledTimes(1);
    expect(api.postIcmRenameFlow.mock.calls[0][0]).not.toHaveProperty('force');
    fireEvent.click(screen.getByRole('button', { name: 'Rename anyway' }));
    await waitFor(() => expect(api.postIcmRenameFlow).toHaveBeenLastCalledWith({ from: 'talks', to: 'lectures-short', expectSha: 'flow-sha', shared: true, force: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a name that exists says so; a bad slug shows the errors; both keep the dialog and offer no force', async () => {
    api.postIcmRenameFlow
      .mockRejectedValueOnce(new ApiError(409, JSON.stringify({ error: 'x', current: { exists: true } })))
      .mockRejectedValueOnce(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['to must be a slug'] } })));
    await openTalks();
    fireEvent.click(screen.getByRole('button', { name: 'Rename...' }));
    fireEvent.change(await screen.findByLabelText('New flow name'), { target: { value: 'lecture' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect((await screen.findByRole('alert')).textContent).toBe('A flow named lecture already exists.');
    fireEvent.change(nameInput(), { target: { value: 'lecture' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('to must be a slug'));
    expect(screen.queryByRole('button', { name: 'Rename anyway' })).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('Rename is off for an empty name or the current one', async () => {
    await openTalks();
    fireEvent.click(screen.getByRole('button', { name: 'Rename...' }));
    await screen.findByLabelText('New flow name');
    const go = screen.getByRole('button', { name: 'Rename' }) as HTMLButtonElement;
    expect(nameInput().value).toBe('talks');
    expect(go.disabled).toBe(true);
    fireEvent.change(nameInput(), { target: { value: '' } });
    expect(go.disabled).toBe(true);
    fireEvent.change(nameInput(), { target: { value: 'briefs' } });
    expect(go.disabled).toBe(false);
  });

  it('Escape closes the dialog', async () => {
    await openTalks();
    fireEvent.click(screen.getByRole('button', { name: 'Rename...' }));
    await screen.findByRole('dialog');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
