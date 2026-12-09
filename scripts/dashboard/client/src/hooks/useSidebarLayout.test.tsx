// @vitest-environment jsdom
/**
 * useSidebarLayout: one optimistic PUT carrying only the keys a change touched,
 * Undo writes the previous state back, and nothing is written before the
 * settings load (a click in the loading window must not save the default over
 * the owner's layout).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useSidebarLayout, SIDEBAR_UNDO_MS } from './useSidebarLayout';
import { fetchSettings, updateSettings } from '../lib/api';
import { hidePage, moveToGrid, DEFAULT_SIDEBAR_LAYOUT } from '../lib/sidebar-layout';

vi.mock('../lib/api', () => ({ fetchSettings: vi.fn(), updateSettings: vi.fn() }));
const toast = vi.hoisted(() => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('./useToast', () => ({ useToast: () => toast }));

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

/** A stand-in server: GET returns what PUT stored, so the refetch after a write sees it. */
let db: Record<string, unknown> = {};
function serve(initial: Record<string, unknown>) {
  db = { ...initial };
  vi.mocked(fetchSettings).mockImplementation(async () => ({ ...db }) as never);
}

beforeEach(() => {
  vi.mocked(fetchSettings).mockReset();
  vi.mocked(updateSettings).mockReset().mockImplementation(async (patch) => { Object.assign(db, patch); return { ok: true } as never; });
  toast.showToast.mockReset();
  let n = 0;
  toast.showToast.mockImplementation(() => `t${++n}`);
  toast.hideToast.mockReset();
});

describe('useSidebarLayout', () => {
  it('reads an absent layout as the default and the server hidden list as is', async () => {
    serve({ hidden_pages: ['/memory'] });
    const { result } = renderHook(() => useSidebarLayout(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.state.layout).toEqual(DEFAULT_SIDEBAR_LAYOUT);
    expect(result.current.grid.map((p) => p.to)).not.toContain('/memory');
    expect(result.current.workspacesShown).toBe(true);
  });

  it('a move writes only sidebar_layout, applies at once, and Undo writes the previous layout back', async () => {
    serve({ hidden_pages: [] });
    const { result } = renderHook(() => useSidebarLayout(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));

    act(() => { result.current.apply(moveToGrid(result.current.state, '/tasks'), { message: 'Tasks moved to the grid.', flash: '/tasks' }); });
    await waitFor(() => expect(result.current.menu.map((p) => p.to)).not.toContain('/tasks'));
    await waitFor(() => expect(vi.mocked(updateSettings)).toHaveBeenCalledTimes(1));
    const first = vi.mocked(updateSettings).mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(first)).toEqual(['sidebar_layout']);

    const [type, message, duration, action] = toast.showToast.mock.calls[0];
    expect([type, message]).toEqual(['info', 'Tasks moved to the grid.']);
    expect(duration).toBeGreaterThanOrEqual(6000);
    expect(duration).toBe(SIDEBAR_UNDO_MS);
    act(() => { action.onClick(); });
    await waitFor(() => expect(vi.mocked(updateSettings)).toHaveBeenCalledTimes(2));
    expect((vi.mocked(updateSettings).mock.calls[1][0] as { sidebar_layout: { menu: string[] } }).sidebar_layout.menu).toContain('/tasks');
    await waitFor(() => expect(result.current.menu.map((p) => p.to)).toContain('/tasks'));
  });

  it('hiding a menu page writes BOTH keys in one request', async () => {
    serve({ hidden_pages: [] });
    const { result } = renderHook(() => useSidebarLayout(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => { result.current.apply(hidePage(result.current.state, '/tasks')); });
    await waitFor(() => expect(vi.mocked(updateSettings)).toHaveBeenCalledTimes(1));
    expect(Object.keys(vi.mocked(updateSettings).mock.calls[0][0]).sort()).toEqual(['hidden_pages', 'sidebar_layout']);
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it('a newer change closes the older Undo toast, so a stale Undo cannot revert later changes', async () => {
    serve({ hidden_pages: [] });
    const { result } = renderHook(() => useSidebarLayout(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => { result.current.apply(moveToGrid(result.current.state, '/tasks'), { message: 'Tasks moved to the grid.' }); });
    await waitFor(() => expect(result.current.menu.map((p) => p.to)).not.toContain('/tasks'));
    const firstId = toast.showToast.mock.results[0].value;
    // A silent change (the divider) still retires the Undo on screen.
    act(() => { result.current.apply(moveToGrid(result.current.state, '/projects')); });
    expect(toast.hideToast).toHaveBeenCalledWith(firstId);
    expect(toast.showToast).toHaveBeenCalledTimes(1);
  });

  it('writes nothing before the settings have loaded', async () => {
    vi.mocked(fetchSettings).mockReturnValue(new Promise(() => {}) as never);
    const { result } = renderHook(() => useSidebarLayout(), { wrapper });
    expect(result.current.ready).toBe(false);
    act(() => { result.current.apply(moveToGrid(result.current.state, '/tasks'), { message: 'x' }); });
    expect(vi.mocked(updateSettings)).not.toHaveBeenCalled();
    expect(toast.showToast).not.toHaveBeenCalled();
  });
});
