// @vitest-environment jsdom
/**
 * The reference lines follow the DRAFT, debounced. A clean page asks about the
 * saved graph (no body); a dirty one sends its graph, but only after typing
 * pauses, so one keystroke is not one server call.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import { REFERENCES_DEBOUNCE_MS, useReferences } from './useReferences';
import { fetchReferences } from '../lib/api/automations.references';
import type { FlowGraph } from '../lib/types';

vi.mock('../lib/api/automations.references', () => ({ fetchReferences: vi.fn() }));

const RESULT = { references: [], problems: [], partial: false };
const graph = (ids: string[]): FlowGraph => ({
  id: 'demo', label: 'Demo',
  nodes: ids.map((id) => ({ id, kind: 'step' as const, label: id })),
  edges: [],
});

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { wrapper };
}

beforeEach(() => vi.mocked(fetchReferences).mockReset().mockResolvedValue(RESULT));
afterEach(() => vi.useRealTimers());

describe('useReferences', () => {
  it('a clean page asks about the saved graph: no draft body', async () => {
    const { wrapper } = setup();
    renderHook(() => useReferences('demo', graph(['a']), false, 1), { wrapper });
    await waitFor(() => expect(fetchReferences).toHaveBeenCalledTimes(1));
    expect(vi.mocked(fetchReferences).mock.calls[0]).toEqual(['demo', undefined]);
  });

  it('a dirty page sends its graph, and only after the edits pause', async () => {
    const { wrapper } = setup();
    const { rerender } = renderHook(
      ({ g }) => useReferences('demo', g, true, 1),
      { wrapper, initialProps: { g: graph(['a']) } },
    );
    await waitFor(() => expect(fetchReferences).toHaveBeenCalledTimes(1));

    // Three quick edits inside the debounce window produce ONE more call, with the last graph.
    vi.mocked(fetchReferences).mockClear();
    rerender({ g: graph(['a', 'b']) });
    rerender({ g: graph(['a', 'b', 'c']) });
    rerender({ g: graph(['a', 'b', 'c', 'd']) });
    expect(fetchReferences).not.toHaveBeenCalled();
    await waitFor(() => expect(fetchReferences).toHaveBeenCalledTimes(1), { timeout: REFERENCES_DEBOUNCE_MS * 4 });
    const sent = vi.mocked(fetchReferences).mock.calls[0][1];
    expect(sent?.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('asks nothing without an automation or a graph', () => {
    const { wrapper } = setup();
    renderHook(() => useReferences(null, null, false, null), { wrapper });
    expect(fetchReferences).not.toHaveBeenCalled();
  });
});
