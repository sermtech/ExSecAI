// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  useFavorites,
  useFavoriteCommands,
  useIsFavorited,
  useToggleFavorite,
} from './useFavorites';
import { listFavorites, createFavorite, deleteFavorite, updateFavorite, reorderFavorites } from '../lib/api/favorites';
import type { Favorite } from '../lib/types/favorite';

vi.mock('../lib/api/favorites', () => ({
  listFavorites: vi.fn(),
  createFavorite: vi.fn(),
  deleteFavorite: vi.fn(),
  reorderFavorites: vi.fn(),
  updateFavorite: vi.fn(),
}));

const showToast = vi.fn();
vi.mock('./useToast', () => ({ useToast: () => ({ showToast }) }));

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

const fav = (over: Partial<Favorite> = {}): Favorite => ({
  id: 'fav-1', type: 'prompt', ref: 'p-1', label: 'Daily standup', order: 0, addedAt: 1, ...over,
});

beforeEach(() => {
  vi.mocked(listFavorites).mockReset();
  vi.mocked(createFavorite).mockReset();
  vi.mocked(deleteFavorite).mockReset();
  showToast.mockReset();
});

describe('useFavorites', () => {
  it('loads the favorites list', async () => {
    vi.mocked(listFavorites).mockResolvedValue([fav()]);
    const { result } = renderHook(() => useFavorites(), { wrapper });
    await waitFor(() => expect(result.current.data?.length).toBe(1));
    expect(result.current.data?.[0].label).toBe('Daily standup');
  });
});

describe('useIsFavorited', () => {
  it('returns the matching favorite when present, undefined otherwise', async () => {
    vi.mocked(listFavorites).mockResolvedValue([fav({ type: 'task', ref: 't-1' })]);
    const { result } = renderHook(
      () => ({
        hit: useIsFavorited('task', 't-1'),
        miss: useIsFavorited('task', 'other'),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.hit).toBeTruthy());
    expect(result.current.hit?.ref).toBe('t-1');
    expect(result.current.miss).toBeUndefined();
  });
});

describe('useFavoriteCommands', () => {
  it('add calls createFavorite', async () => {
    vi.mocked(listFavorites).mockResolvedValue([]);
    vi.mocked(createFavorite).mockResolvedValue(fav());
    const { result } = renderHook(() => useFavoriteCommands(), { wrapper });
    act(() => { result.current.add.mutate({ type: 'prompt', ref: 'p-1', label: 'Daily standup' }); });
    await waitFor(() => expect(vi.mocked(createFavorite)).toHaveBeenCalledWith({ type: 'prompt', ref: 'p-1', label: 'Daily standup' }));
  });

  it('update sends the patch for one favorite', async () => {
    vi.mocked(listFavorites).mockResolvedValue([]);
    vi.mocked(updateFavorite).mockResolvedValue(fav({ group: 'Church' }));
    const { result } = renderHook(() => useFavoriteCommands(), { wrapper });
    act(() => { result.current.update.mutate({ id: 'fav-1', patch: { group: 'Church' } }); });
    await waitFor(() => expect(vi.mocked(updateFavorite)).toHaveBeenCalledWith('fav-1', { group: 'Church' }));
  });

  it('surfaces a toast on error', async () => {
    vi.mocked(listFavorites).mockResolvedValue([]);
    vi.mocked(createFavorite).mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useFavoriteCommands(), { wrapper });
    act(() => { result.current.add.mutate({ type: 'prompt', ref: 'p-1', label: 'x' }); });
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('boom')));
  });
});

describe('useToggleFavorite', () => {
  it('adds when absent and removes when present', async () => {
    vi.mocked(listFavorites).mockResolvedValue([]);
    vi.mocked(createFavorite).mockResolvedValue(fav());
    vi.mocked(deleteFavorite).mockResolvedValue({ removed: true });
    const { result } = renderHook(() => useToggleFavorite(), { wrapper });

    act(() => { result.current({ type: 'prompt', ref: 'p-1', label: 'x' }, undefined); });
    await waitFor(() => expect(vi.mocked(createFavorite)).toHaveBeenCalled());

    act(() => { result.current({ type: 'prompt', ref: 'p-1', label: 'x' }, fav()); });
    await waitFor(() => expect(vi.mocked(deleteFavorite)).toHaveBeenCalledWith('fav-1'));
  });
});

describe('reorder optimistic update', () => {
  it('a refetch still in flight cannot overwrite the optimistic order while the save is pending', async () => {
    const a = fav({ id: 'a', order: 0 });
    const b = fav({ id: 'b', order: 1 });
    vi.mocked(listFavorites).mockResolvedValueOnce([a, b]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const w = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => ({ list: useFavorites(), cmd: useFavoriteCommands() }), { wrapper: w });
    await waitFor(() => expect(result.current.list.data?.length).toBe(2));

    // A refetch (e.g. from the previous click's invalidate) is in flight with the OLD order.
    let resolveRefetch!: (v: Favorite[]) => void;
    vi.mocked(listFavorites).mockReturnValueOnce(new Promise<Favorite[]>((r) => { resolveRefetch = r; }));
    act(() => { void qc.invalidateQueries({ queryKey: ['favorites'] }); });
    await waitFor(() => expect(vi.mocked(listFavorites)).toHaveBeenCalledTimes(2));

    vi.mocked(reorderFavorites).mockReturnValue(new Promise(() => {}));
    act(() => { result.current.cmd.reorder.mutate(['b', 'a']); });
    await waitFor(() => expect(vi.mocked(reorderFavorites)).toHaveBeenCalled());

    await act(async () => { resolveRefetch([a, b]); await Promise.resolve(); });
    expect(qc.getQueryData<Favorite[]>(['favorites'])?.map((f) => f.id)).toEqual(['b', 'a']);
  });
});
