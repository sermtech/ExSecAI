// @vitest-environment jsdom
/**
 * `useComposerScreenShare` -- a LIVE screen share feeding a chat composer.
 *
 * Phase A attaches ONE screenshot per click. This is the other shape: the share
 * stays open, frames are captured and HELD on the machine, and the most recent
 * ones ride the next message. Nothing leaves until the person actually asks
 * something, which is what makes an idle share cost nothing.
 *
 * The assertion that matters most is the NEGATIVE one: with no share running, a
 * send must be byte-identical to today. This sits in the send path of every
 * composer in the app, so "it changes nothing when off" is the property that
 * keeps it from being a liability.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const showToast = vi.fn();
vi.mock('./useToast', () => ({ useToast: () => ({ showToast, toasts: [], hideToast: vi.fn() }) }));

const canCaptureScreen = vi.fn(() => true);
vi.mock('../lib/captureOneFrame', () => ({
  captureOneFrame: vi.fn(),
  canCaptureScreen: () => canCaptureScreen(),
}));

/**
 * A controllable stand-in for useScreenShare. The real hook is exhaustively
 * tested on its own (start/stop, track release, mode gating, the tiled hash);
 * what is under test HERE is the composer's contract with it.
 */
const shareState = {
  active: false,
  error: null as string | null,
  displaySurface: null as string | null,
  held: [] as { data: string; mimeType: string }[],
  started: [] as string[],
  stopped: 0,
};
let onFrameCb: ((f: unknown) => void) | null = null;
let passedOpts: {
  mode?: string;
  onProactive?: () => void;
  onFrame?: (f: unknown) => void;
} | null = null;
vi.mock('./useScreenShare', () => ({
  useScreenShare: (opts: {
    onFrame: (f: unknown) => void; mode?: string; onProactive?: () => void;
  }) => {
    onFrameCb = opts.onFrame;
    passedOpts = opts;
    return {
      active: shareState.active,
      source: null,
      displaySurface: shareState.displaySurface,
      error: shareState.error,
      sentCount: 0,
      start: async (s: string) => { shareState.started.push(s); shareState.active = true; },
      stop: () => { shareState.stopped++; shareState.active = false; },
      flushBuffered: () => {
        for (const f of shareState.held) onFrameCb?.(f);
        shareState.held = [];
      },
    };
  },
}));

import { useComposerScreenShare } from './useComposerScreenShare';

beforeEach(() => {
  showToast.mockReset();
  canCaptureScreen.mockReturnValue(true);
  shareState.active = false;
  shareState.error = null;
  shareState.displaySurface = null;
  shareState.held = [];
  shareState.started = [];
  shareState.stopped = 0;
});
afterEach(() => { vi.restoreAllMocks(); });

describe('useComposerScreenShare', () => {
  it('WITH NO SHARE RUNNING, takeFrames is empty -- a send is unchanged', () => {
    const { result } = renderHook(() => useComposerScreenShare());
    expect(result.current.active).toBe(false);
    expect(result.current.takeFrames()).toEqual([]);
  });

  it('hands the held frames over as image attachments, newest included', () => {
    // `active` is React state inside the real hook, so the stand-in needs an
    // explicit rerender to publish it -- otherwise this test would read a stale
    // `false` and pass for the wrong reason.
    const { result, rerender } = renderHook(() => useComposerScreenShare());
    act(() => { void result.current.start(); });
    rerender();
    shareState.held = [
      { data: 'AAA', mimeType: 'image/jpeg' },
      { data: 'BBB', mimeType: 'image/jpeg' },
    ];

    let frames: unknown[] = [];
    act(() => { frames = result.current.takeFrames(); });

    expect(frames).toEqual([
      { type: 'image', data: 'AAA', mimeType: 'image/jpeg' },
      { type: 'image', data: 'BBB', mimeType: 'image/jpeg' },
    ]);
  });

  it('EMPTIES the hold, so the same screen is not re-sent on the next message', () => {
    // Re-sending a stale frame would have the model answer about a screen the
    // person has already moved on from, which reads as the model being confused
    // rather than as a bug.
    const { result, rerender } = renderHook(() => useComposerScreenShare());
    act(() => { void result.current.start(); });
    rerender();
    shareState.held = [{ data: 'AAA', mimeType: 'image/jpeg' }];

    act(() => { result.current.takeFrames(); });
    let second: unknown[] = [];
    act(() => { second = result.current.takeFrames(); });
    expect(second).toEqual([]);
  });

  it('takeFrames is empty once the share is stopped', () => {
    const { result } = renderHook(() => useComposerScreenShare());
    act(() => { void result.current.start(); });
    shareState.held = [{ data: 'AAA', mimeType: 'image/jpeg' }];
    act(() => { result.current.stop(); });
    expect(result.current.takeFrames()).toEqual([]);
  });

  it('is UNSUPPORTED where the platform has no screen capture', () => {
    canCaptureScreen.mockReturnValue(false);
    const { result } = renderHook(() => useComposerScreenShare());
    expect(result.current.supported).toBe(false);
  });

  it('asks for the screen, not the camera', () => {
    const { result } = renderHook(() => useComposerScreenShare());
    act(() => { void result.current.start(); });
    expect(shareState.started).toEqual(['screen']);
  });

  it('toggle stops a running share instead of opening a second picker', () => {
    const { result, rerender } = renderHook(() => useComposerScreenShare());
    act(() => { void result.current.toggle(); });
    expect(shareState.started).toHaveLength(1);
    rerender();
    act(() => { void result.current.toggle(); });
    expect(shareState.stopped).toBe(1);
    expect(shareState.started).toHaveLength(1);
  });

  // `takeFrames` is deliberately NOT memoized to a stable identity: it is a
  // fresh function each render, and every composer lists it in its own dep
  // array. That is what guarantees no send handler holds a copy reading
  // `active: false`. Asserting identity here would pin the opposite property.

  it('defaults to on-ask -- nothing is ever sent unprompted by default', () => {
    // `proactive` fires turns with NO question in them. It has to be chosen,
    // every time, and never be where a share lands by accident.
    const { result } = renderHook(() => useComposerScreenShare({ onProactive: vi.fn() }));
    expect(passedOpts?.mode).toBe('on-ask');
    expect(result.current.proactive).toBe(false);
  });

  it('becomes proactive only when the switch is ON', () => {
    const { result, rerender } = renderHook(() => useComposerScreenShare({ onProactive: vi.fn() }));
    act(() => { result.current.setProactive(true); });
    rerender();
    expect(passedOpts?.mode).toBe('proactive');
    expect(result.current.proactive).toBe(true);
  });

  it('CANNOT be proactive when no consumer is wired', () => {
    // A share whose proactive turns would go nowhere must not offer the switch:
    // it would look like the agent was watching and had nothing to say.
    const { result, rerender } = renderHook(() => useComposerScreenShare());
    expect(result.current.canBeProactive).toBe(false);
    act(() => { result.current.setProactive(true); });
    rerender();
    expect(result.current.proactive).toBe(false);
    expect(passedOpts?.mode).toBe('on-ask');
  });

  it('hands the frames it captured to the proactive consumer', () => {
    const onProactive = vi.fn();
    const { result, rerender } = renderHook(() => useComposerScreenShare({ onProactive }));
    act(() => { result.current.setProactive(true); });
    rerender();
    // useScreenShare delivers each changed frame, then decides to fire.
    act(() => { passedOpts?.onFrame?.({ data: 'AAA', mimeType: 'image/jpeg' }); });
    act(() => { passedOpts?.onProactive?.(); });
    expect(onProactive).toHaveBeenCalledWith([{ type: 'image', data: 'AAA', mimeType: 'image/jpeg' }]);
  });

  it('fires nothing when there is no frame to show', () => {
    const onProactive = vi.fn();
    const { result, rerender } = renderHook(() => useComposerScreenShare({ onProactive }));
    act(() => { result.current.setProactive(true); });
    rerender();
    act(() => { passedOpts?.onProactive?.(); });
    expect(onProactive).not.toHaveBeenCalled();
  });

  it('switches proactive OFF when the share stops, so the next one starts quiet', () => {
    const { result, rerender } = renderHook(() => useComposerScreenShare({ onProactive: vi.fn() }));
    act(() => { void result.current.start(); result.current.setProactive(true); });
    rerender();
    act(() => { result.current.stop(); });
    rerender();
    expect(result.current.proactive).toBe(false);
  });

  // Teardown on unmount is `useScreenShare`'s own job and is covered by its
  // tests (it stops every track in a cleanup effect). Asserting it against the
  // stand-in here would only be testing the stand-in.
});
