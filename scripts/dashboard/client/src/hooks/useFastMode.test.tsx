// @vitest-environment jsdom
/**
 * Hydration guard for the top-bar Fast button: on a fresh page load the hook
 * must reflect the server-persisted fast_mode_enabled once the ['settings']
 * query resolves (true -> "Fast ON"), and must persist toggles via PUT.
 * (Investigation 2026-07-18: this path was verified working live; the actual
 * "not persistent" bug was the Settings-page wholesale save clobber, see
 * settings-payload.test.ts. These tests pin the working hydration behavior.)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useFastMode } from './useFastMode';
import { fetchSettings, updateSettings } from '../lib/api';

vi.mock('../lib/api', () => ({
  fetchSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.mocked(fetchSettings).mockReset();
  vi.mocked(updateSettings).mockReset();
});

describe('useFastMode hydration', () => {
  it('reflects a persisted fast_mode_enabled: true after the settings query resolves', async () => {
    vi.mocked(fetchSettings).mockResolvedValue({ fast_mode_enabled: true } as never);
    const { result } = renderHook(() => useFastMode(), { wrapper });
    // Initial render (query in flight) shows the default...
    expect(result.current.enabled).toBe(false);
    // ...then hydrates to the persisted value.
    await waitFor(() => expect(result.current.enabled).toBe(true));
  });

  it('reflects a persisted fast_mode_enabled: false', async () => {
    vi.mocked(fetchSettings).mockResolvedValue({ fast_mode_enabled: false } as never);
    const { result } = renderHook(() => useFastMode(), { wrapper });
    await waitFor(() => expect(vi.mocked(fetchSettings)).toHaveBeenCalled());
    expect(result.current.enabled).toBe(false);
  });

  it('toggle persists the inverse of the current value via updateSettings', async () => {
    vi.mocked(fetchSettings).mockResolvedValue({ fast_mode_enabled: true } as never);
    vi.mocked(updateSettings).mockResolvedValue({ ok: true } as never);
    const { result } = renderHook(() => useFastMode(), { wrapper });
    await waitFor(() => expect(result.current.enabled).toBe(true));
    act(() => { result.current.toggle(); });
    await waitFor(() =>
      expect(vi.mocked(updateSettings)).toHaveBeenCalledWith({ fast_mode_enabled: false }),
    );
  });
});
