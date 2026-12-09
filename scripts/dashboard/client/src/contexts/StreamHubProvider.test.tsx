// @vitest-environment jsdom
/**
 * THE PAUSE MUST NOT OUTRANK THE MICROPHONE.
 *
 * The provider closes the app's one SSE connection while the tab is hidden --
 * the right call for an idle background tab, and the WRONG call for the one tab
 * that holds a live microphone: the wake lease's remote disarm travels ONLY on
 * that connection, and hidden is exactly the state a hands-free device sits in.
 * Measured 2026-08-27: a disarm PUT at 15:21:47Z reached the capturing tab at
 * 15:29:22Z, after it had run and DELIVERED a second five-minute turn on a
 * lease it no longer held. This suite pins the exception: hidden pauses, unless
 * a microphone session is live.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { StreamHubProvider } from './StreamHubProvider';
import { acquireMicLiveness } from '../lib/micLiveness';

const setPaused = vi.fn();
const close = vi.fn();
const open = vi.fn();

vi.mock('../lib/stream-hub-client', () => ({
  // A real function, not an arrow: the provider calls `new StreamHubClient()`.
  StreamHubClient: vi.fn(function StreamHubClientMock() {
    return { setPaused, close, open };
  }),
}));

let hidden = false;
const releases: Array<() => void> = [];

beforeEach(() => {
  setPaused.mockClear();
  close.mockClear();
  hidden = false;
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
});

afterEach(() => {
  cleanup();
  while (releases.length) releases.pop()!();
  // Restore jsdom's own `hidden` so other suites see the real property.
  delete (document as unknown as Record<string, unknown>).hidden;
});

const goHidden = () => {
  hidden = true;
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
};

describe('StreamHubProvider pause policy', () => {
  it('pauses a hidden tab with no microphone -- the connection budget rule holds', () => {
    render(<StreamHubProvider>x</StreamHubProvider>);
    goHidden();
    expect(setPaused).toHaveBeenLastCalledWith(true);
  });

  it('does NOT pause a hidden tab holding a live microphone', () => {
    // The wake device's ordinary state: screen off or window covered, mic open.
    // Pausing here severs the only channel a remote disarm can arrive on.
    releases.push(acquireMicLiveness());
    render(<StreamHubProvider>x</StreamHubProvider>);
    goHidden();
    expect(setPaused).toHaveBeenLastCalledWith(false);
  });

  it('pauses the moment the microphone closes while still hidden', () => {
    const release = acquireMicLiveness();
    render(<StreamHubProvider>x</StreamHubProvider>);
    goHidden();
    act(() => { release(); });
    // The exception ends with the mic: a hidden tab with no capture goes back
    // to costing nothing.
    expect(setPaused).toHaveBeenLastCalledWith(true);
  });

  it('resumes when a microphone opens on an already-hidden tab', () => {
    render(<StreamHubProvider>x</StreamHubProvider>);
    goHidden();
    expect(setPaused).toHaveBeenLastCalledWith(true);
    act(() => { releases.push(acquireMicLiveness()); });
    expect(setPaused).toHaveBeenLastCalledWith(false);
  });

  it('a visible tab is never paused, microphone or not', () => {
    render(<StreamHubProvider>x</StreamHubProvider>);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(setPaused).toHaveBeenLastCalledWith(false);
  });
});
