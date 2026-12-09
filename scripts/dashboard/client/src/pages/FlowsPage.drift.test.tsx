// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import FlowsPage from './FlowsPage';
import { ApiError } from '../lib/api/base';
import type { IcmInspect } from '../lib/icm-graph';

vi.mock('../components/flow/FlowCanvas', () => ({ default: () => <div data-testid="canvas" /> }));

const api = vi.hoisted(() => ({
  fetchIcmFlows: vi.fn(),
  fetchIcmInspect: vi.fn(),
  postIcmRefresh: vi.fn(),
}));
vi.mock('../lib/api/icm', async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));

const runPath = 'E:/data/RALPH/p/runs/r';
const inspectWith = (drift: Record<string, { run: string; now: string }>): IcmInspect => ({
  ok: true, errors: [],
  flow: { id: 'flow/lecture', version: 1, path: 'E:/skill/kits/lecture/FLOW.md', sha256: 'f', notes: '' },
  steps: [],
  insert_max: 0,
  run: { path: runPath, cursor: 0, drift },
  project: { path: 'E:/data/RALPH/p/PROJECT.md', sha256: 'p' },
});

function openRun() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><FlowsPage /></QueryClientProvider>);
  return screen.findByRole('button', { name: /r\s*p/ }).then((b) => fireEvent.click(b));
}

afterEach(cleanup);
beforeEach(() => {
  api.fetchIcmFlows.mockReset().mockResolvedValue({ flows: [], runs: [{ name: 'r', project: 'p', path: runPath }] });
  api.fetchIcmInspect.mockReset();
  api.postIcmRefresh.mockReset();
});

describe('FlowsPage drift banner', () => {
  it('when only PROJECT.md drifted, says the judge checklist lags and Refresh checklist refreshes then re-inspects', async () => {
    api.fetchIcmInspect.mockResolvedValueOnce(inspectWith({ 'PROJECT.md': { run: 'a', now: 'b' } }))
      .mockResolvedValueOnce(inspectWith({}));
    api.postIcmRefresh.mockResolvedValue({ ok: true, changed: true, files: ['PROJECT.md'], stories: ['US-1'] });
    await openRun();
    expect(await screen.findByText(/PROJECT\.md changed after this run's checklist was built\. Instructions already use it; the judge's checklist does not\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh checklist' }));
    await waitFor(() => expect(api.postIcmRefresh).toHaveBeenCalledWith({ path: runPath }));
    await waitFor(() => expect(api.fetchIcmInspect).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Refresh checklist' })).toBeNull());
  });

  it('when another file drifted, offers no refresh and says a new run is needed', async () => {
    api.fetchIcmInspect.mockResolvedValue(inspectWith({ 'PROJECT.md': { run: 'a', now: 'b' }, 'FLOW.md': { run: 'c', now: 'd' } }));
    await openRun();
    expect(await screen.findByText(/FLOW\.md, PROJECT\.md changed since this run started.*new run/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Refresh checklist' })).toBeNull();
  });

  it('a refused refresh (422) shows its errors', async () => {
    api.fetchIcmInspect.mockResolvedValue(inspectWith({ 'PROJECT.md': { run: 'a', now: 'b' } }));
    api.postIcmRefresh.mockRejectedValue(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['refresh refused: ticked boxes of US-1 would move'] } })));
    await openRun();
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh checklist' }));
    expect(await screen.findByText(/ticked boxes of US-1 would move/)).toBeTruthy();
  });
});
