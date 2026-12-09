// @vitest-environment jsdom
/**
 * The location heartbeat: while sharing is on and the tab is visible, post the
 * position at once and every 5 minutes; stop when hidden, off, or unmounted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useLocationHeartbeat, LOCATION_HEARTBEAT_MS } from './useLocationHeartbeat';
import { postLocation } from '../lib/api';

vi.mock('../lib/api', () => ({ postLocation: vi.fn() }));

let visibility: 'visible' | 'hidden' = 'visible';
function setVisibility(v: 'visible' | 'hidden') {
  visibility = v;
  document.dispatchEvent(new Event('visibilitychange'));
}
const reading = { latitude: 1, longitude: 2, accuracy: 3, at: 0 };
const getFix = vi.fn();
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  vi.mocked(postLocation).mockReset().mockResolvedValue({ ok: true });
  getFix.mockReset().mockResolvedValue(reading);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('useLocationHeartbeat', () => {
  it('posts immediately, then every 5 minutes', async () => {
    renderHook(() => useLocationHeartbeat(true, getFix));
    await flush();
    expect(postLocation).toHaveBeenCalledTimes(1);
    expect(postLocation).toHaveBeenCalledWith(reading);
    await tick(LOCATION_HEARTBEAT_MS);
    expect(postLocation).toHaveBeenCalledTimes(2);
    await tick(LOCATION_HEARTBEAT_MS);
    expect(postLocation).toHaveBeenCalledTimes(3);
  });

  it('stops while hidden and posts immediately when visible again', async () => {
    renderHook(() => useLocationHeartbeat(true, getFix));
    await flush();
    setVisibility('hidden');
    await tick(LOCATION_HEARTBEAT_MS * 3);
    expect(postLocation).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    await flush();
    expect(postLocation).toHaveBeenCalledTimes(2);
  });

  it('does not start when hidden, or when sharing is off', async () => {
    visibility = 'hidden';
    renderHook(() => useLocationHeartbeat(true, getFix));
    renderHook(() => useLocationHeartbeat(false, getFix));
    await tick(LOCATION_HEARTBEAT_MS * 2);
    expect(postLocation).not.toHaveBeenCalled();
  });

  it('stops when sharing turns off and on unmount', async () => {
    const { rerender, unmount } = renderHook(({ on }) => useLocationHeartbeat(on, getFix), { initialProps: { on: true } });
    await flush();
    rerender({ on: false });
    await tick(LOCATION_HEARTBEAT_MS * 2);
    expect(postLocation).toHaveBeenCalledTimes(1);
    rerender({ on: true });
    await flush();
    expect(postLocation).toHaveBeenCalledTimes(2);
    unmount();
    await tick(LOCATION_HEARTBEAT_MS * 2);
    expect(postLocation).toHaveBeenCalledTimes(2);
  });

  it('posts nothing for a beat with no fix, then recovers', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getFix.mockResolvedValueOnce(null);
    renderHook(() => useLocationHeartbeat(true, getFix));
    await flush();
    expect(postLocation).not.toHaveBeenCalled();
    await tick(LOCATION_HEARTBEAT_MS);
    expect(postLocation).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('logs a failed post and keeps beating', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(postLocation).mockRejectedValueOnce(new Error('403'));
    renderHook(() => useLocationHeartbeat(true, getFix));
    await flush();
    expect(warn).toHaveBeenCalled();
    await tick(LOCATION_HEARTBEAT_MS);
    expect(postLocation).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('warns about a missing fix once per run of failures, not on every beat or remount (CROSS-18)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getFix.mockResolvedValue(null);
    const first = renderHook(() => useLocationHeartbeat(true, getFix));
    await flush();
    await tick(LOCATION_HEARTBEAT_MS);
    first.unmount();
    // A route change remounts the owner of the heartbeat; that is not news either.
    renderHook(() => useLocationHeartbeat(true, getFix));
    await flush();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('no fix'))).toHaveLength(1);

    // A fix arrives, then is lost again: that IS a change, so it is said once more.
    getFix.mockResolvedValueOnce(reading);
    await tick(LOCATION_HEARTBEAT_MS);
    getFix.mockResolvedValue(null);
    await tick(LOCATION_HEARTBEAT_MS);
    await tick(LOCATION_HEARTBEAT_MS);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('no fix'))).toHaveLength(2);
    warn.mockRestore();
  });
});
