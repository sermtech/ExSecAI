// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import FlowsPage from './FlowsPage';
import type { IcmInspect, IcmStep } from '../lib/icm-graph';

// The canvas is replaced by buttons that ask for a context menu the way FlowCanvas does (US-11).
vi.mock('../components/flow/FlowCanvas', () => ({
  default: (p: { onContextMenu?: (t: { nodeId: string | null; point: { x: number; y: number }; opener: HTMLElement }) => void }) => (
    <div data-testid="canvas">
      {p.onContextMenu && (['protestant', 'plain', 'gate:protestant', null] as const).map((id) => (
        <button key={String(id)} type="button" onClick={(e) => p.onContextMenu?.({ nodeId: id, point: { x: 10, y: 10 }, opener: e.currentTarget })}>
          menu {String(id)}
        </button>
      ))}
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
  steps: [mk('protestant', { flow_section: 'Write it.', gate: 'approve' }), mk('plain')],
  run: null, project: null, insert_max: 2,
});
const runInspect = (): IcmInspect => ({
  ...kitInspect(), run: { path: runPath, cursor: 0, drift: {} }, project: { path: 'E:/data/RALPH/p/PROJECT.md', sha256: 'p' },
});

const open = async (name: string | RegExp) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><FlowsPage /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole('button', { name }));
  await screen.findByTestId('canvas');
};
const menuFor = (id: string) => {
  fireEvent.click(screen.getByRole('button', { name: `menu ${id}` }));
  return screen.getByRole('menu', { name: 'Step actions' });
};
const labels = (menu: HTMLElement) => within(menu).getAllByRole('menuitem').map((b) => b.textContent ?? '');

afterEach(cleanup);
beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  api.fetchIcmFlows.mockResolvedValue({ flows: [{ name: 'lecture', path: kitPath }], runs: [{ name: 'r', project: 'p', path: runPath }] });
  api.fetchIcmInspect.mockImplementation(async (path: string) => (path === runPath ? runInspect() : kitInspect()));
  api.fetchIcmLibrary.mockResolvedValue([]);
  api.postIcmEdit.mockResolvedValue({ ok: true, sha256: 'n' });
  api.postIcmCopyStep.mockResolvedValue({ ok: true, sha256: 'n', step: 'protestant-2', warnings: [] });
});

describe('FlowsPage: the canvas context menu (US-11)', () => {
  it('a kit step offers open, add, duplicate, gate, module, share and delete', async () => {
    await open('lecture');
    const items = labels(menuFor('protestant'));
    for (const want of ['Open', 'Add step after...', 'Add step from another flow...', 'Duplicate', 'Remove gate',
      'Gate: edit', 'Make optional...', 'Make a shared piece...', 'Delete step']) {
      expect(items.some((l) => l.startsWith(want)), want).toBe(true);
    }
    expect(items.some((l) => l.startsWith('Gate: approve')), 'the current gate is not offered again').toBe(false);
  });

  it('Duplicate from the menu is the same copy-step the edit bar sends', async () => {
    await open('lecture');
    fireEvent.click(within(menuFor('protestant')).getByRole('menuitem', { name: /^Duplicate/ }));
    await waitFor(() => expect(api.postIcmCopyStep).toHaveBeenCalledWith({
      path: kitPath, expectSha: 'flow-sha', shared: true, from: 'lecture/protestant', as: 'auto', to: 1, section: true,
    }));
    expect(screen.queryByRole('menu', { name: 'Step actions' })).toBeNull();
  });

  it('the closing lessons step cannot take a step after it: Add step after and Duplicate are disabled with the reason', async () => {
    api.fetchIcmInspect.mockImplementation(async () => ({ ...kitInspect(), insert_max: 1 }));
    await open('lecture');
    const menu = menuFor('plain');
    for (const name of [/^Add step after/, /^Duplicate/]) {
      const item = within(menu).getByRole('menuitem', { name });
      expect(item.getAttribute('aria-disabled'), String(name)).toBe('true');
      expect(item.textContent).toMatch(/the lessons step stays last/);
      fireEvent.click(item);
    }
    expect(api.postIcmCopyStep).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'add a node' })).toBeNull();
    // The step before it still takes both.
    fireEvent.click(screen.getByRole('button', { name: 'menu protestant' }));
    for (const name of [/^Add step after/, /^Duplicate/]) {
      expect(within(screen.getByRole('menu', { name: 'Step actions' })).getByRole('menuitem', { name }).getAttribute('aria-disabled')).toBeNull();
    }
  });

  it('Duplicate copies the section only when the step has one', async () => {
    await open('lecture');
    fireEvent.click(within(menuFor('plain')).getByRole('menuitem', { name: /^Duplicate/ }));
    await waitFor(() => expect(api.postIcmCopyStep).toHaveBeenCalledWith(expect.objectContaining({ from: 'lecture/plain', section: false })));
  });

  it('a gate node acts on its step: Remove gate clears it', async () => {
    await open('lecture');
    fireEvent.click(within(menuFor('gate:protestant')).getByRole('menuitem', { name: /^Remove gate/ }));
    await waitFor(() => expect(api.postIcmEdit).toHaveBeenCalledWith({ path: kitPath, expectSha: 'flow-sha', op: 'gate', step: 'protestant', value: 'none' }));
  });

  it('Make a shared piece is disabled on a step without a flow section', async () => {
    await open('lecture');
    const item = within(menuFor('plain')).getByRole('menuitem', { name: /^Make a shared piece/ });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(item);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the background offers adding a step at the end, and Add step opens the node creator', async () => {
    await open('lecture');
    const menu = menuFor('null');
    expect(labels(menu)).toEqual(['Add step from library...', 'Add step from another flow...']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Add step from another flow...' }));
    expect(screen.queryByRole('menu', { name: 'Step actions' })).toBeNull();
    await waitFor(() => expect(api.fetchIcmLibrary).toHaveBeenCalled());
  });

  it('nothing may be added after or duplicated from a step past insert_max (the closing lessons step)', async () => {
    api.fetchIcmInspect.mockImplementation(async (path: string) => (path === runPath ? runInspect() : { ...kitInspect(), insert_max: 1 }));
    await open('lecture');
    const menu = menuFor('plain');
    for (const name of [/^Add step after/, /^Add step from another flow/, /^Duplicate/]) {
      expect(within(menu).getByRole('menuitem', { name }).getAttribute('aria-disabled'), String(name)).toBe('true');
    }
    expect(within(menuFor('protestant')).getByRole('menuitem', { name: /^Duplicate/ }).getAttribute('aria-disabled')).toBeNull();
  });

  it('Delete step from the menu removes it', async () => {
    await open('lecture');
    fireEvent.click(within(menuFor('plain')).getByRole('menuitem', { name: /^Delete step/ }));
    await waitFor(() => expect(api.postIcmEdit).toHaveBeenCalledWith({ path: kitPath, expectSha: 'flow-sha', op: 'remove', step: 'plain' }));
  });

  it('on a run a step offers only Open, and the background opens no menu', async () => {
    await open(/^r/);
    expect(labels(menuFor('protestant'))).toEqual(['Open']);
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Step actions' }), { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Step actions' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'menu null' }));
    expect(screen.queryByRole('menu', { name: 'Step actions' })).toBeNull();
  });
});
