// @vitest-environment jsdom
/**
 * The debounced, cancelling resolve request behind the "resolves to" line. The
 * fetcher is mocked with promises the test settles by hand, so the ORDER of answers
 * is under test control.
 */
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { resolveTemplateText, type ResolveAnswer } from '../lib/api/automations.around';
import { ApiError } from '../lib/api/base';
import { useResolvePreview } from './useResolvePreview';

vi.mock('../lib/api/automations.around', () => ({ resolveTemplateText: vi.fn() }));
const fetcher = vi.mocked(resolveTemplateText);

const answer = (rendered: string): ResolveAnswer =>
  ({ ok: true, value: rendered, rendered, approximate: false, refs: [], source: 'live', runId: 'r1' });

interface Deferred { resolve: (a: ResolveAnswer) => void; reject: (e: unknown) => void; signal?: AbortSignal }
let pending: Deferred[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  pending = [];
  fetcher.mockReset();
  fetcher.mockImplementation((_n, _r, signal) => new Promise<ResolveAnswer>((resolve, reject) => { pending.push({ resolve, reject, signal }); }));
});
afterEach(() => { vi.useRealTimers(); });

const GRAPH = { nodes: [{ id: 'n', kind: 'step', label: 'n' }], edges: [] } as never;
type Props = { text: string; runId: string | null; graph: typeof GRAPH | null; enabled: boolean };
const base: Props = { text: '{{ a }}', runId: 'r1', graph: null, enabled: true };
const setup = (init: Partial<Props> = {}) =>
  renderHook(
    (p: Props) => useResolvePreview('auto', { runId: p.runId, nodeId: 'n', text: p.text, graph: p.graph }, p.enabled),
    { initialProps: { ...base, ...init } },
  );
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('useResolvePreview', () => {
  it('waits 400 ms after the last keystroke, then asks once', async () => {
    const h = setup({ text: '{{ a' });
    await tick(300);
    h.rerender({ ...base, text: '{{ ab' });
    await tick(300);
    expect(fetcher).not.toHaveBeenCalled();
    await tick(100);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1]).toMatchObject({ runId: 'r1', nodeId: 'n', text: '{{ ab' });
    expect(h.result.current.phase).toBe('loading');
  });

  it('makes no request when there is no run, or when disabled', async () => {
    const h = setup({ runId: null });
    await tick(1000);
    expect(h.result.current).toEqual({ phase: 'idle' });
    h.rerender({ ...base, enabled: false });
    await tick(1000);
    expect(fetcher).not.toHaveBeenCalled();
    expect(h.result.current).toEqual({ phase: 'idle' });
  });

  it('sends the draft graph when there is one, and omits it when there is not', async () => {
    const dirty = setup({ graph: GRAPH });
    await tick(400);
    expect(fetcher.mock.calls[0][1].graph).toBe(GRAPH);
    dirty.unmount();
    const clean = setup({ graph: null });
    await tick(400);
    expect('graph' in fetcher.mock.calls[1][1]).toBe(false);
    clean.unmount();
  });

  it('re-asks when only the draft graph changed', async () => {
    const h = setup({ graph: GRAPH });
    await tick(400);
    pending[0].resolve(answer('one'));
    await tick(0);
    h.rerender({ ...base, graph: { nodes: [], edges: [] } as never });
    await tick(400);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('aborts the request a newer keystroke supersedes, and ignores its late answer', async () => {
    const h = setup({ text: 'old {{ a }}' });
    await tick(400);
    const first = pending[0];
    h.rerender({ ...base, text: 'new {{ a }}' });
    expect(first.signal?.aborted).toBe(true);
    await tick(400);
    pending[1].resolve(answer('NEW'));
    await tick(0);
    expect(h.result.current).toMatchObject({ phase: 'done', answer: { rendered: 'NEW' } });
    // The old request answers last, as if the transport ignored the abort.
    first.resolve(answer('OLD'));
    await tick(0);
    expect(h.result.current).toMatchObject({ phase: 'done', answer: { rendered: 'NEW' } });
  });

  it('keeps the previous answer visible while the next one loads', async () => {
    const h = setup({ text: 'one {{ a }}' });
    await tick(400);
    pending[0].resolve(answer('ONE'));
    await tick(0);
    h.rerender({ ...base, text: 'two {{ a }}' });
    expect(h.result.current).toMatchObject({ phase: 'loading', previous: { rendered: 'ONE' } });
  });

  it('reports a failed request with its status, and recovers on the next keystroke', async () => {
    const h = setup();
    await tick(400);
    pending[0].reject(new ApiError(422, '{"error":"no node-outputs"}'));
    await tick(0);
    expect(h.result.current).toMatchObject({ phase: 'failed', status: 422 });
    h.rerender({ ...base, text: '{{ b }}' });
    expect(h.result.current.phase).toBe('loading');
  });

  it('cancels a pending request on unmount', async () => {
    const h = setup();
    await tick(400);
    h.unmount();
    expect(pending[0].signal?.aborted).toBe(true);
  });
});
