// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import IcmNodeView from './IcmNodeView';
import { pieceBody } from '../../lib/icm-text';
import { ApiError } from '../../lib/api/base';
import type { IcmLoaded, IcmStep } from '../../lib/icm-graph';

vi.mock('../markdown/MarkdownEditor', () => ({
  default: (p: { content: string; onChange: (v: string) => void }) => (
    <textarea aria-label="Markdown" value={p.content} onChange={(e) => p.onChange(e.target.value)} />
  ),
}));

const api = vi.hoisted(() => ({
  postIcmSection: vi.fn(),
  fetchIcmFile: vi.fn(),
}));
vi.mock('../../lib/api/icm', async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));

const step: IcmStep = {
  id: 'US-1', use: 'story/outline', gate: null, module: null,
  piece: { path: 'E:/skill/library/stories/outline.md', version: 2, status: 'approved', sha256: 'piece-sha', used_by: ['lecture', 'study'] },
  skipped: false, segment: 1, outputs: [], checks: [],
  flow_section: 'flow text', project_section: null, ticks: null, check_log: null,
};
const kit: IcmLoaded = {
  ok: true, errors: [], flow: { id: 'flow/lecture', version: 1, path: 'E:/skill/kits/lecture/FLOW.md', sha256: 'flow-sha', notes: '' },
  steps: [step], run: null, project: null, insert_max: 1,
};
const run: IcmLoaded = {
  ...kit,
  steps: [{ ...step, project_section: 'project text' }],
  run: { path: 'E:/data/RALPH/p/runs/r', cursor: 0, drift: {} },
  project: { path: 'E:/data/RALPH/p/PROJECT.md', sha256: 'project-sha' },
};

function open(inspect: IcmLoaded, reinspect = vi.fn(async () => inspect)) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (i: IcmLoaded) => (
    <QueryClientProvider client={qc}>
      <IcmNodeView step={i.steps[0]} inspect={i} reinspect={reinspect} onClose={() => {}} />
    </QueryClientProvider>
  );
  const { rerender } = render(view(inspect));
  /** A refetch (window focus, staleTime) hands the open view a newer inspect. */
  const refetched = (i: IcmLoaded) => rerender(view(i));
  return { reinspect, refetched };
}
const pane = (name: string) => within(screen.getByRole('region', { name }));

afterEach(cleanup);
beforeEach(() => {
  api.postIcmSection.mockReset();
  api.fetchIcmFile.mockReset().mockResolvedValue({ text: '---\nid: story/outline\n---\n\nPiece body\n' });
});

describe('IcmNodeView editing', () => {
  it('on a kit saves the flow section as a shared write (shared: true) with the sha it opened with, then re-inspects', async () => {
    api.postIcmSection.mockResolvedValue({ ok: true });
    const { reinspect } = open(kit);
    fireEvent.click(pane('Flow section').getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'new flow text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(reinspect).toHaveBeenCalled());
    expect(api.postIcmSection).toHaveBeenCalledWith({ path: kit.flow.path, target: 'US-1', text: 'new flow text', expectSha: 'flow-sha', shared: true });
    expect(screen.queryByLabelText('Markdown')).toBeNull();
  });

  it('on 409 says changed on disk, keeps the text, and Reload theirs replaces it', async () => {
    api.postIcmSection.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'x', current: { sha256: 'theirs' } })));
    const fresh = { ...kit, steps: [{ ...step, flow_section: 'their text' }] };
    open(kit, vi.fn(async () => fresh));
    fireEvent.click(pane('Flow section').getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Changed on disk/)).toBeTruthy();
    expect((screen.getByLabelText('Markdown') as HTMLTextAreaElement).value).toBe('mine');
    fireEvent.click(screen.getByRole('button', { name: 'Reload theirs' }));
    await waitFor(() => expect((screen.getByLabelText('Markdown') as HTMLTextAreaElement).value).toBe('their text'));
  });

  it('a refetch with a new sha does not change the sha Save sends: the editor keeps the one it opened with', async () => {
    api.postIcmSection.mockResolvedValue({ ok: true });
    const { refetched } = open(kit);
    fireEvent.click(pane('Flow section').getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'mine' } });
    refetched({ ...kit, flow: { ...kit.flow, sha256: 'agent-sha' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.postIcmSection).toHaveBeenCalled());
    expect(api.postIcmSection.mock.calls[0][0].expectSha).toBe('flow-sha');
  });

  it('Reload theirs takes the sha of the text it loaded, so the next Save is against theirs', async () => {
    api.postIcmSection.mockRejectedValueOnce(new ApiError(409, JSON.stringify({ error: 'x', current: { sha256: 'theirs' } })))
      .mockResolvedValueOnce({ ok: true });
    const fresh = { ...kit, flow: { ...kit.flow, sha256: 'theirs' }, steps: [{ ...step, flow_section: 'their text' }] };
    open(kit, vi.fn(async () => fresh));
    fireEvent.click(pane('Flow section').getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reload theirs' }));
    await waitFor(() => expect((screen.getByLabelText('Markdown') as HTMLTextAreaElement).value).toBe('their text'));
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'merged' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.postIcmSection).toHaveBeenCalledTimes(2));
    expect(api.postIcmSection.mock.calls[1][0].expectSha).toBe('theirs');
  });

  it('on 422 lists the validation errors and keeps the text', async () => {
    api.postIcmSection.mockRejectedValue(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['US-1: bad check'] } })));
    open(kit);
    fireEvent.click(pane('Flow section').getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('US-1: bad check')).toBeTruthy();
    expect((screen.getByLabelText('Markdown') as HTMLTextAreaElement).value).toBe('mine');
  });

  it('on a kit, Customize for this flow writes the FLOW.md section with shared: true, seeded with that section', async () => {
    api.postIcmSection.mockResolvedValue({ ok: true });
    open(kit);
    fireEvent.click(await pane('Piece').findByRole('button', { name: 'Customize for this flow' }));
    expect((screen.getByLabelText('Markdown') as HTMLTextAreaElement).value).toBe('flow text');
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'forked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.postIcmSection).toHaveBeenCalledWith({ path: kit.flow.path, target: 'US-1', text: 'forked', expectSha: 'flow-sha', shared: true }));
  });

  it('Customize on a step with no section opens EMPTY, never a copy of the piece, and the piece stays shown read-only', async () => {
    open({ ...kit, steps: [{ ...step, flow_section: '' }] });
    fireEvent.click(await pane('Piece').findByRole('button', { name: 'Customize for this flow' }));
    expect((screen.getByLabelText('Markdown') as HTMLTextAreaElement).value).toBe('');
    expect(pane('Piece').getByText('Piece body')).toBeTruthy();
    expect(pane('Piece').queryByLabelText('Markdown')).toBeNull();
  });

  it('editing the shared piece needs an unlock that names every flow using it', async () => {
    api.postIcmSection.mockResolvedValue({ ok: true });
    open(kit);
    fireEvent.click(await pane('Piece').findByRole('button', { name: 'Edit shared piece' }));
    expect(screen.queryByLabelText('Markdown')).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(/lecture, study/);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock and edit the shared piece' }));
    expect((screen.getByLabelText('Markdown') as HTMLTextAreaElement).value).toBe('Piece body\n');
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'new body' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.postIcmSection).toHaveBeenCalledWith({ path: step.piece!.path, target: 'body', text: 'new body', expectSha: 'piece-sha', shared: true }));
  });

  it('the project section is editable on a run only', async () => {
    open(kit);
    expect(pane('Project section').queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('a run saves the project section against PROJECT.md and its sha', async () => {
    api.postIcmSection.mockResolvedValue({ ok: true });
    open(run);
    fireEvent.click(pane('Project section').getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Markdown') as HTMLTextAreaElement).value).toBe('project text');
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'p2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.postIcmSection).toHaveBeenCalledWith({ path: run.project!.path, target: 'US-1', text: 'p2', expectSha: 'project-sha' }));
  });
});

describe('IcmNodeView on a run: customizing writes PROJECT.md, the templates are read-only', () => {
  it('hides flow-section Edit, Customize for this flow and Edit shared piece, and says where the template is edited', async () => {
    // inspect reports Windows paths with backslashes.
    open({ ...run, flow: { ...run.flow, path: 'E:\\skill\\kits\\lecture\\FLOW.md' } });
    expect(await pane('Piece').findByRole('button', { name: 'Customize for this project' })).toBeTruthy();
    expect(pane('Piece').queryByRole('button', { name: 'Customize for this flow' })).toBeNull();
    expect(pane('Piece').queryByRole('button', { name: 'Edit shared piece' })).toBeNull();
    expect(pane('Flow section').queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(pane('Piece').getByText(/Open the lecture kit to change the template/)).toBeTruthy();
  });

  it('Customize for this project edits the PROJECT.md section of the step, never sending shared', async () => {
    api.postIcmSection.mockResolvedValue({ ok: true });
    open(run);
    fireEvent.click(await pane('Piece').findByRole('button', { name: 'Customize for this project' }));
    expect(pane('Project section').getByLabelText('Markdown')).toBeTruthy();
    expect((screen.getByLabelText('Markdown') as HTMLTextAreaElement).value).toBe('project text');
    expect(pane('Piece').getByText('Piece body')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.postIcmSection).toHaveBeenCalledWith({ path: run.project!.path, target: 'US-1', text: 'mine', expectSha: 'project-sha' }));
  });

  it('Customize for this project on a step with no project section opens EMPTY, not the piece body', async () => {
    open({ ...run, steps: [{ ...run.steps[0], project_section: '' }] });
    fireEvent.click(await pane('Piece').findByRole('button', { name: 'Customize for this project' }));
    expect((screen.getByLabelText('Markdown') as HTMLTextAreaElement).value).toBe('');
  });
});

describe('pieceBody', () => {
  it('drops the frontmatter and leading blank lines', () => {
    expect(pieceBody('---\na: 1\n---\n\n# T\n')).toBe('# T\n');
    expect(pieceBody('# T\n')).toBe('# T\n');
  });
});
