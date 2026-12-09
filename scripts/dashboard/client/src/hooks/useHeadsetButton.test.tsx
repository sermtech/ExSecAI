// @vitest-environment jsdom
/**
 * useHeadsetButton -- the browser half of the headset button
 * (docs/plans/2026-10-21-headset-button.md). jsdom has no Media Session and no
 * real audio, so both are stubbed: what is proved here is the wiring (handlers
 * only when enabled, one press per debounce window, the press reaching the
 * registered target with the configured output), not that iOS routes the button.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import type { DeviceHeadsetSettings } from '../lib/types/capture';
import {
  useHeadsetButton, resetHeadsetButtonForTest, HEADSET_EVENT_LIMIT,
} from './useHeadsetButton';
import { registerHeadsetTarget, resetHeadsetTargetsForTest } from '../lib/headsetTarget';

let headset: DeviceHeadsetSettings = { enabled: true, output: 'composer' };
vi.mock('./useDeviceHeadsetSettings', () => ({ useDeviceHeadset: () => headset }));

type Handler = (() => void) | null;
let handlers: Map<string, Handler>;
let mediaSession: { setActionHandler: ReturnType<typeof vi.fn>; metadata: unknown; playbackState: string };
let now = 1_000_000;
const play = vi.fn(() => Promise.resolve());

beforeEach(() => {
  headset = { enabled: true, output: 'composer' };
  handlers = new Map();
  mediaSession = {
    setActionHandler: vi.fn((action: string, fn: Handler) => { handlers.set(action, fn); }),
    metadata: null,
    playbackState: 'none',
  };
  Object.defineProperty(navigator, 'mediaSession', { value: mediaSession, configurable: true });
  vi.stubGlobal('MediaMetadata', class { title: string; constructor(init: { title: string }) { this.title = init.title; } });
  play.mockReset().mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(() => {
  cleanup();
  resetHeadsetButtonForTest();
  resetHeadsetTargetsForTest();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function armed() {
  const hook = renderHook(() => useHeadsetButton());
  await act(async () => { hook.result.current.arm(); });
  return hook;
}

const kinds = (events: { kind: string }[]) => events.map(e => e.kind);

describe('useHeadsetButton', () => {
  it('arming registers play/pause/stop, the metadata and a playing state', async () => {
    const hook = await armed();
    expect(play).toHaveBeenCalledTimes(1);
    expect([...handlers.keys()].sort()).toEqual(['pause', 'play', 'stop']);
    expect([...handlers.values()].every(h => typeof h === 'function')).toBe(true);
    expect((mediaSession.metadata as { title: string }).title).toMatch(/ExSecAI dictation/);
    expect(mediaSession.playbackState).toBe('playing');
    expect(hook.result.current.armed).toBe(true);
    expect(hook.result.current.enabled).toBe(true);
  });

  it('registers nothing and records arm_failed when the device has it off', async () => {
    headset = { enabled: false, output: 'composer' };
    const hook = await armed();
    expect(mediaSession.setActionHandler).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    expect(hook.result.current.armed).toBe(false);
    expect(kinds(hook.result.current.events)).toEqual(['arm_failed']);
  });

  it('records arm_failed with the reason when play() is refused', async () => {
    play.mockImplementation(() => Promise.reject(new Error('NotAllowedError: no gesture')));
    const hook = await armed();
    expect(hook.result.current.armed).toBe(false);
    const ev = hook.result.current.events.at(-1);
    expect(ev?.kind).toBe('arm_failed');
    expect(ev?.detail).toMatch(/no gesture/);
    expect(mediaSession.setActionHandler).not.toHaveBeenCalled();
  });

  it('records arm_failed when the Media Session API is missing', async () => {
    Object.defineProperty(navigator, 'mediaSession', { value: undefined, configurable: true });
    const hook = await armed();
    expect(hook.result.current.armed).toBe(false);
    expect(hook.result.current.events.at(-1)?.detail).toMatch(/Media Session/);
  });

  it('play then pause within 300 ms is ONE press, with the configured output', async () => {
    headset = { enabled: true, output: 'composer_send' };
    const press = vi.fn();
    registerHeadsetTarget({ press, isListening: () => false });
    const hook = await armed();
    act(() => { handlers.get('play')!(); });
    now += 200;
    act(() => { handlers.get('pause')!(); });
    expect(press).toHaveBeenCalledTimes(1);
    expect(press).toHaveBeenCalledWith('composer_send');
    expect(kinds(hook.result.current.events)).toEqual([
      'mediasession:play', 'press', 'mediasession:pause',
    ]);
    // Past the window the next one is a press again.
    now += 400;
    act(() => { handlers.get('stop')!(); });
    expect(press).toHaveBeenCalledTimes(2);
  });

  it('a press with no composer registered logs no_target', async () => {
    const hook = await armed();
    act(() => { handlers.get('pause')!(); });
    expect(kinds(hook.result.current.events)).toEqual(['mediasession:pause', 'no_target']);
  });

  it('keydown MediaPlayPause presses, with no arming needed', () => {
    const press = vi.fn();
    registerHeadsetTarget({ press, isListening: () => false });
    const hook = renderHook(() => useHeadsetButton());
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'MediaPlayPause' })); });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })); });
    expect(press).toHaveBeenCalledWith('composer');
    expect(kinds(hook.result.current.events)).toEqual(['keydown', 'press']);
  });

  it('ignores the key and installs nothing while the device has it off', () => {
    headset = { enabled: false, output: 'composer' };
    const press = vi.fn();
    registerHeadsetTarget({ press, isListening: () => false });
    const hook = renderHook(() => useHeadsetButton());
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'MediaPlayPause' })); });
    expect(press).not.toHaveBeenCalled();
    expect(hook.result.current.events).toEqual([]);
  });

  it('switching it off clears the handlers and disarms', async () => {
    const hook = await armed();
    headset = { enabled: false, output: 'composer' };
    hook.rerender();
    expect(hook.result.current.armed).toBe(false);
    expect([...handlers.values()].every(h => h === null)).toBe(true);
    expect(mediaSession.playbackState).toBe('none');
  });

  it('unmounting clears the handlers too', async () => {
    const hook = await armed();
    hook.unmount();
    expect([...handlers.values()].every(h => h === null)).toBe(true);
  });

  it(`keeps only the last ${HEADSET_EVENT_LIMIT} events`, async () => {
    const hook = await armed();
    for (let i = 0; i < 40; i++) {
      now += 1000;
      act(() => { handlers.get('play')!(); });
    }
    expect(hook.result.current.events).toHaveLength(HEADSET_EVENT_LIMIT);
    expect(hook.result.current.events.at(-1)?.kind).toBe('no_target');
  });
});
