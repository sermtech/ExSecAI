// @vitest-environment jsdom
/**
 * The save half of the automations domain hook.
 *
 * Two things are asserted and both are contract, not plumbing: the WHOLE
 * document goes on the wire (a pick-list is how a field gets silently dropped),
 * and a refusal reads as the SERVER'S sentence rather than as `409: {"error":
 * "..."}` -- the toast is built from `error.message`, so the unwrap has to
 * happen before the mutation ever rejects.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import { useSaveAutomationGraph, usePreviewJob, useSaveLayout, useStartPreview } from './useAutomations';
import { fetchPreviewJob, putAutomationGraph, putAutomationLayout, startAutomationPreview } from '../lib/api/automations';
import { ApiError } from '../lib/api/base';

vi.mock('../lib/api/automations', () => ({
  fetchAutomations: vi.fn(),
  fetchAutomationGraph: vi.fn(),
  fetchAutomationBodies: vi.fn(),
  fetchWorkflowGraph: vi.fn(),
  fetchAgentHarnesses: vi.fn(),
  putAutomationGraph: vi.fn(),
  startAutomationPreview: vi.fn(),
  fetchPreviewJob: vi.fn(),
  putAutomationLayout: vi.fn(),
}));

const showToast = vi.fn();
vi.mock('./useToast', () => ({ useToast: () => ({ showToast }) }));

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

const WRITE = {
  name: 'canary',
  label: 'Credential canary',
  uses: ['notify'],
  nodes: [{ id: 'wake', kind: 'trigger' as const, label: 'wake' }],
  edges: [],
  expectedMtimeMs: 42,
};

beforeEach(() => {
  vi.mocked(putAutomationGraph).mockReset();
  vi.mocked(startAutomationPreview).mockReset();
  vi.mocked(fetchPreviewJob).mockReset();
  vi.mocked(putAutomationLayout).mockReset();
  showToast.mockReset();
});

describe('useSaveAutomationGraph', () => {
  it('PUTs the whole document under the name, with the mtime it read', async () => {
    vi.mocked(putAutomationGraph).mockResolvedValue({ name: 'canary', mtimeMs: 43 } as never);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useSaveAutomationGraph(), { wrapper });

    act(() => { result.current.mutate(WRITE); });

    await waitFor(() => expect(putAutomationGraph).toHaveBeenCalled());
    const [name, body] = vi.mocked(putAutomationGraph).mock.calls[0];
    expect(name).toBe('canary');
    expect(body).toEqual({
      label: 'Credential canary',
      uses: ['notify'],
      nodes: WRITE.nodes,
      edges: [],
      expectedMtimeMs: 42,
    });
  });

  it('invalidates the graph AND the list, because a save can change the label', async () => {
    vi.mocked(putAutomationGraph).mockResolvedValue({ name: 'canary', mtimeMs: 43 } as never);
    const { qc, wrapper } = makeWrapper();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { result } = renderHook(() => useSaveAutomationGraph(), { wrapper });

    act(() => { result.current.mutate(WRITE); });

    await waitFor(() => expect(spy).toHaveBeenCalled());
    const keys = spy.mock.calls.map(c => JSON.stringify(c[0]?.queryKey));
    expect(keys).toContain(JSON.stringify(['automation-graph']));
    expect(keys).toContain(JSON.stringify(['automations']));
  });

  it('surfaces the server\'s own message on a 409, not the wire envelope', async () => {
    vi.mocked(putAutomationGraph).mockRejectedValue(new ApiError(409, JSON.stringify({
      error: 'graph.json changed on disk since it was loaded',
      current: { mtimeMs: 99 },
    })));
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useSaveAutomationGraph(), { wrapper });

    act(() => { result.current.mutate(WRITE); });

    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.error!.message).toBe('graph.json changed on disk since it was loaded');
    // NO error toast: the page shows this failure in its banner, and both would say it twice.
    expect(showToast).not.toHaveBeenCalled();
    // The status and body survive, so the caller can still branch on 409.
    expect((result.current.error as ApiError).status).toBe(409);
  });

  it('leaves a non-JSON failure exactly as it arrived', async () => {
    vi.mocked(putAutomationGraph).mockRejectedValue(new ApiError(503, 'the automation engine is not loaded'));
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useSaveAutomationGraph(), { wrapper });

    act(() => { result.current.mutate(WRITE); });

    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.error!.message).toBe('503: the automation engine is not loaded');
  });
});

describe('useStartPreview', () => {
  it('posts the request under the name and reports the accepted runId', async () => {
    vi.mocked(startAutomationPreview).mockResolvedValue({ runId: 'preview-1' });
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useStartPreview(), { wrapper });

    act(() => { result.current.mutate({ name: 'inbox', until: 'compose', llm: false }); });

    await waitFor(() => expect(result.current.data).toEqual({ runId: 'preview-1' }));
    expect(startAutomationPreview).toHaveBeenCalledWith('inbox', { until: 'compose', llm: false });
  });

  it('surfaces the server\'s own message on a 409 (already running), not the wire envelope', async () => {
    vi.mocked(startAutomationPreview).mockRejectedValue(new ApiError(409, JSON.stringify({
      error: 'a preview of "inbox" is already running; wait for it to finish',
    })));
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useStartPreview(), { wrapper });

    act(() => { result.current.mutate({ name: 'inbox', llm: false }); });

    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.error!.message).toBe('a preview of "inbox" is already running; wait for it to finish');
  });
});

describe('usePreviewJob', () => {
  it('does not fetch while disabled', () => {
    const { wrapper } = makeWrapper();
    renderHook(() => usePreviewJob('inbox', false), { wrapper });
    expect(fetchPreviewJob).not.toHaveBeenCalled();
  });

  it('reports the job once enabled, including a null (no preview yet)', async () => {
    vi.mocked(fetchPreviewJob).mockResolvedValue(null);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => usePreviewJob('inbox', true), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
    expect(fetchPreviewJob).toHaveBeenCalledWith('inbox');
  });
});

describe('useSaveLayout', () => {
  it('PUTs the positions under the name and invalidates the graph, SILENTLY', async () => {
    vi.mocked(putAutomationLayout).mockResolvedValue({ name: 'inbox', mtimeMs: 7 } as never);
    const { qc, wrapper } = makeWrapper();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { result } = renderHook(() => useSaveLayout(), { wrapper });

    act(() => { result.current.mutate({ name: 'inbox', positions: { wake: { x: 1, y: 2 } } }); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    // A drag sends NO direction, so the server keeps the one the last Tidy saved.
    expect(putAutomationLayout).toHaveBeenCalledWith('inbox', { wake: { x: 1, y: 2 } }, undefined);
    const keys = spy.mock.calls.map(c => JSON.stringify(c[0]?.queryKey));
    expect(keys).toContain(JSON.stringify(['automation-graph']));
    // NO TOAST -- a drag happens constantly, and a toast per drop would be spam.
    expect(showToast).not.toHaveBeenCalled();
  });

  it('a Tidy sends its direction with the positions', async () => {
    vi.mocked(putAutomationLayout).mockResolvedValue({ name: 'inbox', mtimeMs: 7 } as never);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useSaveLayout(), { wrapper });

    act(() => { result.current.mutate({ name: 'inbox', positions: { wake: { x: 1, y: 2 } }, direction: 'RIGHT' }); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(putAutomationLayout).toHaveBeenCalledWith('inbox', { wake: { x: 1, y: 2 } }, 'RIGHT');
  });
});

describe('useSaveAutomationGraph -- no gap between Save and the new graph', () => {
  it('puts the saved document in the graph cache BEFORE the caller clears its draft', async () => {
    const { qc, wrapper } = makeWrapper();
    const OLD = { name: 'canary', graph: { nodes: [{ id: 'wake' }], edges: [] } };
    const SAVED = { name: 'canary', graph: { nodes: [{ id: 'wake' }, { id: 'set1' }], edges: [] } };
    qc.setQueryData(['automation-graph', 'canary'], OLD);
    vi.mocked(putAutomationGraph).mockResolvedValue(SAVED as never);

    const { result } = renderHook(() => useSaveAutomationGraph(), { wrapper });
    let seenByCaller: unknown = null;
    act(() => {
      result.current.mutate(WRITE, { onSuccess: () => { seenByCaller = qc.getQueryData(['automation-graph', 'canary']); } });
    });
    await waitFor(() => expect(seenByCaller).not.toBeNull());
    // The canvas renders `doc.graph` the instant the draft is cleared; if that
    // is still the OLD graph the new nodes vanish and are re-placed from scratch.
    expect(seenByCaller).toEqual(SAVED);
  });
});
