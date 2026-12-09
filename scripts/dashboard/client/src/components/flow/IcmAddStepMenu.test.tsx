// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import IcmAddStepMenu from './IcmAddStepMenu';
import { ApiError } from '../../lib/api/base';
import type { IcmLoaded, IcmStep } from '../../lib/icm-graph';

const api = vi.hoisted(() => ({
  postIcmEdit: vi.fn(), fetchIcmLibrary: vi.fn(), postIcmCopyStep: vi.fn(), fetchIcmFlows: vi.fn(), fetchIcmInspect: vi.fn(),
}));
vi.mock('../../lib/api/icm', async (orig) => ({ ...(await orig<typeof import('../../lib/api/icm')>()), ...api }));

const mk = (id: string): IcmStep => ({
  id, use: `story/${id}`, gate: null, module: null, piece: null, skipped: false, segment: 1,
  outputs: [], checks: [], flow_section: null, project_section: null, ticks: null, check_log: null,
});
const kit: IcmLoaded = {
  ok: true, errors: [], flow: { id: 'flow/s', version: 1, path: 'E:/skill/kits/s/FLOW.md', sha256: 'flow-sha', notes: '' },
  steps: [mk('US-1'), mk('US-2')], run: null, project: null, insert_max: 2,
};

function open(after: string | null) {
  const onChanged = vi.fn(async () => {});
  const onClose = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onWarnings = vi.fn();
  render(<QueryClientProvider client={qc}><IcmAddStepMenu inspect={kit} after={after} onChanged={onChanged} onClose={onClose} onWarnings={onWarnings} /></QueryClientProvider>);
  return { onChanged, onClose, onWarnings };
}

const lecture: IcmLoaded = {
  ok: true, errors: [], flow: { id: 'flow/lecture', version: 1, path: 'E:/skill/kits/lecture/FLOW.md', sha256: 'sx', notes: '' },
  steps: [
    { ...mk('protestant'), use: 'story/protestant', piece: { path: 'p', version: 2, status: 'approved' }, flow_section: 'Write it.' },
    { ...mk('plain'), use: 'story/plain', piece: { path: 'p', version: 1, status: 'draft' } },
  ],
  run: null, project: null, insert_max: 2,
};
const missing = (defaults: Record<string, unknown>) => new ApiError(422, JSON.stringify({
  error: 'x', current: { errors: ['the section needs congregation'], missing_params: Object.keys(defaults), source_defaults: defaults },
}));

afterEach(cleanup);
beforeEach(() => {
  api.postIcmEdit.mockReset().mockResolvedValue({ ok: true });
  api.postIcmCopyStep.mockReset().mockResolvedValue({ ok: true, sha256: 'n', step: 'x', warnings: [] });
  api.fetchIcmFlows.mockReset().mockResolvedValue({
    flows: [{ name: 's', path: kit.flow.path }, { name: 'lecture', path: lecture.flow.path }], runs: [],
  });
  api.fetchIcmInspect.mockReset().mockResolvedValue(lecture);
  api.fetchIcmLibrary.mockReset().mockResolvedValue([
    { id: 'story/new', kind: 'story', version: 3, status: 'draft', path: 'p', sha256: 'h', used_by: [] },
    { id: 'rule/x', kind: 'rule', version: 1, status: 'approved', path: 'p2', sha256: 'h2', used_by: [] },
  ]);
});

describe('IcmAddStepMenu', () => {
  it('is the canvas node creator listing library STORY pieces with version and trust status, and nothing else', async () => {
    open('US-1');
    expect(screen.getByRole('dialog', { name: 'add a node' })).toBeTruthy();
    const item = await screen.findByRole('menuitem', { name: 'story/new' });
    expect(item.textContent).toContain('v3 - draft');
    expect(screen.queryByRole('menuitem', { name: 'rule/x' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Merge' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Note' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Agent step' })).toBeNull();
  });

  it('adds the picked piece after the selected step, re-inspects and closes', async () => {
    const { onChanged, onClose } = open('US-1');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'story/new' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'US-9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.postIcmEdit.mock.calls.map((c) => c[0])).toEqual([
      { path: kit.flow.path, expectSha: 'flow-sha', op: 'add', step: 'US-9', use: 'story/new', to: 1 },
    ]);
    expect(onChanged).toHaveBeenCalled();
  });

  it('with nothing selected appends (no `to`), and refuses an id already in the flow', async () => {
    open(null);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'story/new' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'US-2' } });
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'US-3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.postIcmEdit).toHaveBeenCalledWith(
      { path: kit.flow.path, expectSha: 'flow-sha', op: 'add', step: 'US-3', use: 'story/new' },
    ));
  });

  it('a refused add stays open and shows the validation errors', async () => {
    api.postIcmEdit.mockRejectedValue(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['bad id'] } })));
    const { onClose } = open('US-1');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'story/new' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'US-9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect((await screen.findByRole('alert')).textContent).toBe('bad id');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('groups library pieces under "Library pieces" and other kits steps under "From other flows", never this kit own', async () => {
    open('US-1');
    await screen.findByRole('menuitem', { name: 'lecture / protestant' });
    expect(screen.getByText('Library pieces')).toBeTruthy();
    expect(screen.getByText('From other flows')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'lecture / protestant' }).textContent).toContain('story/protestant v2 approved');
    expect(screen.getByRole('menuitem', { name: 'lecture / plain' }).textContent).toContain('story/plain v1 draft');
    expect(api.fetchIcmInspect).toHaveBeenCalledTimes(1);
    expect(api.fetchIcmInspect).toHaveBeenCalledWith(lecture.flow.path);
  });

  it('offers "+ section (copy)" only for a step that has a flow section, and says it will not follow the source', async () => {
    open('US-1');
    const copy = await screen.findByRole('menuitem', { name: 'lecture / protestant + section (copy)' });
    expect(copy.textContent).toContain('copies its section; later edits of lecture do not reach it');
    expect(screen.queryByRole('menuitem', { name: 'lecture / plain + section (copy)' })).toBeNull();
  });

  it('inserting another flow step is one copy-step: the same piece, no section, after the selected step', async () => {
    const { onClose, onChanged } = open('US-1');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'lecture / protestant' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'prot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.postIcmCopyStep.mock.calls.map((c) => c[0])).toEqual([
      { path: kit.flow.path, expectSha: 'flow-sha', shared: true, from: 'lecture/protestant', as: 'prot', to: 1, section: false },
    ]);
    expect(api.postIcmEdit).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
  });

  it('the section entry sends section: true, and with nothing selected omits `to`', async () => {
    open(null);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'lecture / protestant + section (copy)' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'prot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.postIcmCopyStep).toHaveBeenCalledWith(
      { path: kit.flow.path, expectSha: 'flow-sha', shared: true, from: 'lecture/protestant', as: 'prot', section: true },
    ));
  });

  it('picking another flow step seeds the id with its own id, or leaves it empty when taken here (the skill picks)', async () => {
    open(null);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'lecture / protestant' }));
    expect((screen.getByLabelText('new node id') as HTMLInputElement).value).toBe('protestant');
    cleanup();
    render(<QueryClientProvider client={new QueryClient()}><IcmAddStepMenu
      inspect={{ ...kit, steps: [...kit.steps, mk('plain')] }} after={null} onChanged={vi.fn(async () => {})} onClose={vi.fn()} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'lecture / plain' }));
    expect((screen.getByLabelText('new node id') as HTMLInputElement).value).toBe('');
    expect(screen.getByText(/empty id: the skill picks the next free one/i)).toBeTruthy();
  });

  it('an empty id for another flow step is allowed and sends as: auto; a library piece still needs an id', async () => {
    const { onClose } = open('US-1');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'lecture / plain' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: '' } });
    const add = screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement;
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.postIcmCopyStep).toHaveBeenCalledWith(expect.objectContaining({ from: 'lecture/plain', as: 'auto', to: 1 }));
    cleanup();
    open('US-1');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'story/new' }));
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('omits `to` when the selected step is the last place a step may take (insert_max), and keeps it before', async () => {
    const lessons = { ...kit, insert_max: 1, steps: [...kit.steps, mk('lift-lessons')] };
    const onClose = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><IcmAddStepMenu inspect={lessons} after="US-2" onChanged={vi.fn(async () => {})} onClose={onClose} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'story/new' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'US-9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.postIcmEdit).toHaveBeenCalledWith(
      { path: kit.flow.path, expectSha: 'flow-sha', op: 'add', step: 'US-9', use: 'story/new' },
    ));
    cleanup();
    api.postIcmEdit.mockClear();
    render(<QueryClientProvider client={new QueryClient()}><IcmAddStepMenu inspect={lessons} after="US-1" onChanged={vi.fn(async () => {})} onClose={vi.fn()} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'story/new' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'US-9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.postIcmEdit).toHaveBeenCalledWith(expect.objectContaining({ to: 1 })));
  });

  it('`only` narrows the creator to the library or to other flows (the two context-menu items)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><IcmAddStepMenu inspect={kit} after={null} only="flows" onChanged={vi.fn(async () => {})} onClose={vi.fn()} /></QueryClientProvider>);
    await screen.findByRole('menuitem', { name: 'lecture / protestant' });
    expect(screen.queryByRole('menuitem', { name: 'story/new' })).toBeNull();
    cleanup();
    render(<QueryClientProvider client={new QueryClient()}><IcmAddStepMenu inspect={kit} after={null} only="library" onChanged={vi.fn(async () => {})} onClose={vi.fn()} /></QueryClientProvider>);
    await screen.findByRole('menuitem', { name: 'story/new' });
    expect(screen.queryByRole('menuitem', { name: 'lecture / protestant' })).toBeNull();
  });

  it('a taken id is refused and simply says it exists (no client-made suggestion)', async () => {
    open(null);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'lecture / plain' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'US-1' } });
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText('A step "US-1" already exists.').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Try/)).toBeNull();
  });

  it('missing params keep the menu open: one labelled input each, ask and null empty and required, then retry with `params`', async () => {
    api.postIcmCopyStep.mockRejectedValueOnce(missing({ congregation: 'ask', size: 'small', tone: null }));
    const { onClose } = open('US-1');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'lecture / protestant + section (copy)' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'prot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const congregation = (await screen.findByLabelText('congregation')) as HTMLInputElement;
    const size = screen.getByLabelText('size') as HTMLInputElement;
    const tone = screen.getByLabelText('tone') as HTMLInputElement;
    expect([congregation.value, size.value, tone.value]).toEqual(['', 'small', '']);
    expect(screen.getByText('A new value needs a default; `ask` would break existing projects of this flow.')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    const go = screen.getByRole('button', { name: 'Add with these defaults' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.click(go);
    expect(api.postIcmCopyStep).toHaveBeenCalledTimes(1);
    fireEvent.change(congregation, { target: { value: 'none' } });
    expect(go.disabled).toBe(true);
    fireEvent.change(tone, { target: { value: 'warm' } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.postIcmCopyStep).toHaveBeenLastCalledWith({
      path: kit.flow.path, expectSha: 'flow-sha', shared: true, from: 'lecture/protestant', as: 'prot', to: 1, section: true,
      params: { congregation: 'none', size: 'small', tone: 'warm' },
    });
  });

  it('a refusal with a suggested id offers it as the id and retries with it', async () => {
    api.postIcmCopyStep.mockRejectedValueOnce(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['step id taken'], suggest: 'prot-2' } })));
    const { onClose } = open(null);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'lecture / plain' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'prot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const id = (await screen.findByLabelText('step id')) as HTMLInputElement;
    expect(id.value).toBe('prot-2');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.postIcmCopyStep).toHaveBeenLastCalledWith(expect.objectContaining({ as: 'prot-2', section: false }));
  });

  it('hands the warnings of the skill to the page', async () => {
    api.postIcmCopyStep.mockResolvedValue({ ok: true, sha256: 'n', step: 'prot', warnings: ['piece is a draft'] });
    const { onWarnings, onClose } = open(null);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'lecture / plain' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'prot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onWarnings).toHaveBeenCalledWith(['piece is a draft']);
  });
});
