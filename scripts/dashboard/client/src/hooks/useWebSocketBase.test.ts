// @vitest-environment jsdom
/**
 * Tests for F10(b) -- useWebSocketBase.ts (feat/voice-reliability-phase0).
 *
 * F10 (client half, this file): mic audio was silently dropped whenever
 * `sendBinary` was called while the socket wasn't OPEN (e.g. mid-reconnect
 * after a server restart), with no signal that anything was lost. This adds
 * a `droppedBinaryFrames` counter (surfaced, not swallowed) and proves the
 * `onOpen` callback -- the seam a consumer (useChatSocket/useLiveAssistSocket)
 * uses to re-arm `stt_start` -- really does fire again after a reconnect.
 *
 * A minimal controllable FakeWebSocket stands in for the browser WebSocket
 * (jsdom has no real one); only open/close are driven manually by the test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useWebSocketBase } from './useWebSocketBase';

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  /** See close(). Off by default so the older tests are untouched. */
  static asyncClose = false;

  url: string;
  readyState = FakeWebSocket.CONNECTING;
  binaryType = 'blob';
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  sent: unknown[] = [];

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: unknown) {
    this.sent.push(data);
  }

  close() {
    if (FakeWebSocket.asyncClose) {
      // A REAL close is asynchronous, and that asynchrony is the whole of the
      // duplicate-socket bug below: the handler runs after the effect has
      // re-run. Opt-in, so the existing tests keep their synchronous timing.
      this.readyState = FakeWebSocket.CLOSING;
      setTimeout(() => {
        this.readyState = FakeWebSocket.CLOSED;
        this.onclose?.();
      }, 0);
      return;
    }
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }

  // --- test helpers ---
  triggerOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  FakeWebSocket.asyncClose = false;
  vi.stubGlobal('WebSocket', FakeWebSocket);
});

afterEach(() => {
  // Unmount every hook so its window/document listeners cannot leak across tests.
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('F10(a) seam -- onOpen fires again after a reconnect', () => {
  it('calls onOpen once per (re)connect, not just the first time', async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const { result, unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/test', onMessage: vi.fn(), onOpen, label: 'Test' }),
    );

    expect(FakeWebSocket.instances.length).toBe(1);
    act(() => {
      FakeWebSocket.instances[0].triggerOpen();
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(result.current.isConnected).toBe(true);

    // Simulate a server-restart disconnect.
    act(() => {
      FakeWebSocket.instances[0].onclose?.();
    });
    expect(result.current.isConnected).toBe(false);

    // Backoff timer (starts at 1000ms) fires -> connect() runs again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(FakeWebSocket.instances.length).toBe(2);

    act(() => {
      FakeWebSocket.instances[1].triggerOpen();
    });
    // This is the exact seam a consumer (e.g. useChatSocket's onOpen handler)
    // uses to re-send stt_start on reconnect -- proven here to fire again.
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(result.current.isConnected).toBe(true);

    unmount();
  });
});

describe('send reports whether the frame was written', () => {
  it('returns false while CONNECTING and true once OPEN', () => {
    const { result } = renderHook(() =>
      useWebSocketBase({ path: '/ws/test', onMessage: vi.fn(), label: 'Test' }),
    );
    expect(result.current.send({ type: 'x' })).toBe(false);
    expect(FakeWebSocket.instances[0].sent).toEqual([]);
    act(() => { FakeWebSocket.instances[0].triggerOpen(); });
    expect(result.current.send({ type: 'x' })).toBe(true);
    expect(FakeWebSocket.instances[0].sent).toEqual([JSON.stringify({ type: 'x' })]);
  });
});

describe('F10(b) -- sendBinary drop counter', () => {
  it('does not throw and increments droppedBinaryFrames when the socket is not OPEN', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() =>
      useWebSocketBase({ path: '/ws/test', onMessage: vi.fn(), label: 'Test' }),
    );

    // Freshly constructed FakeWebSocket starts at CONNECTING, not OPEN.
    expect(result.current.droppedBinaryFrames).toBe(0);

    act(() => {
      expect(() => result.current.sendBinary(new ArrayBuffer(4))).not.toThrow();
    });
    expect(result.current.droppedBinaryFrames).toBe(1);
    expect(warnSpy).toHaveBeenCalled();

    act(() => {
      result.current.sendBinary(new ArrayBuffer(4));
      result.current.sendBinary(new ArrayBuffer(4));
    });
    expect(result.current.droppedBinaryFrames).toBe(3);

    // Nothing was actually sent on the wire.
    expect(FakeWebSocket.instances[0].sent.length).toBe(0);

    warnSpy.mockRestore();
  });

  it('sends normally (no drop) once the socket is OPEN', () => {
    const { result } = renderHook(() =>
      useWebSocketBase({ path: '/ws/test', onMessage: vi.fn(), label: 'Test' }),
    );

    act(() => {
      FakeWebSocket.instances[0].triggerOpen();
    });

    const buf = new ArrayBuffer(4);
    act(() => {
      result.current.sendBinary(buf);
    });

    expect(result.current.droppedBinaryFrames).toBe(0);
    expect(FakeWebSocket.instances[0].sent).toEqual([buf]);
  });
});

/**
 * A superseded socket must not touch the live socket's slot.
 *
 * This reached the owner as garbled speech: every token of a Phoenix reply
 * arrived twice, interleaved -- "YesYes,, I I received received it it.." --
 * because the page held TWO open `/ws/chat` sockets and the one shared handler
 * concatenated both streams. Measured in real Chrome on 2026-07-30: one open
 * socket before the path changed, two open and stable fourteen seconds after,
 * each receiving all 23 `text_delta` frames of the same reply.
 *
 * The mechanism is entirely inside this hook. `path` changes, so the lifecycle
 * effect re-runs: cleanup closes socket A and NULLS `wsRef`, the effect body
 * opens socket B (`wsRef = B`), and then A's `onclose` fires asynchronously --
 * by which time `mountedRef` is true again. It takes the reconnect branch, sets
 * `wsRef = null` (clobbering the LIVE socket B), and schedules a reconnect that,
 * finding a null ref, cannot bail at the re-entry guard and opens socket C.
 *
 * NOT specific to the capture device id that exposed it: any `path` change, and
 * `enabled` toggling false-then-true, hits the identical window.
 */
describe('a superseded socket does not clobber the live one', () => {
  const openSockets = () =>
    FakeWebSocket.instances.filter(s => s.readyState === FakeWebSocket.OPEN);
  const acceptAll = () => {
    for (const s of FakeWebSocket.instances) {
      if (s.readyState === FakeWebSocket.CONNECTING) s.triggerOpen();
    }
  };

  it('leaves exactly ONE open socket after the path changes', async () => {
    vi.useFakeTimers();
    FakeWebSocket.asyncClose = true;
    const { rerender, unmount } = renderHook(
      ({ path }) => useWebSocketBase({ path, onMessage: vi.fn(), label: 'Test' }),
      { initialProps: { path: '/ws/chat' } },
    );
    act(() => { acceptAll(); });
    expect(openSockets().length).toBe(1);

    rerender({ path: '/ws/chat?device=dev-1' });
    // Long enough for the close callback AND the 1000ms reconnect backoff the
    // broken version schedules.
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    act(() => { acceptAll(); });

    expect(openSockets().length).toBe(1);
    expect(openSockets()[0].url).toContain('device=dev-1');
    unmount();
  });

  it('delivers each broadcast message exactly once afterwards', async () => {
    vi.useFakeTimers();
    FakeWebSocket.asyncClose = true;
    const onMessage = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ path }) => useWebSocketBase({ path, onMessage, label: 'Test' }),
      { initialProps: { path: '/ws/chat' } },
    );
    act(() => { acceptAll(); });
    rerender({ path: '/ws/chat?device=dev-1' });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    act(() => { acceptAll(); });

    // What the server does: one frame, to every socket it has.
    act(() => {
      for (const s of openSockets()) {
        s.onmessage?.({ data: '{"type":"text_delta","delta":"Yes"}' });
      }
    });

    expect(onMessage).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('still reconnects when the LIVE socket drops on its own', async () => {
    // The guard must not cost the reconnect it sits beside.
    vi.useFakeTimers();
    FakeWebSocket.asyncClose = true;
    const { unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/chat', onMessage: vi.fn(), label: 'Test' }));
    act(() => { acceptAll(); });
    const first = openSockets()[0];

    act(() => { first.close(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    act(() => { acceptAll(); });

    expect(openSockets().length).toBe(1);
    expect(openSockets()[0]).not.toBe(first);
    unmount();
  });
});

describe('opt-in heartbeat', () => {
  const HB = { intervalMs: 15000, timeoutMs: 20000 };
  const pingsOf = (s: FakeWebSocket) =>
    s.sent.filter(d => typeof d === 'string' && JSON.parse(d as string).type === 'ping');

  it('sends a ping every intervalMs while open', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/chat', onMessage: vi.fn(), heartbeat: HB }));
    act(() => { FakeWebSocket.instances[0].triggerOpen(); });
    expect(pingsOf(FakeWebSocket.instances[0]).length).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(pingsOf(FakeWebSocket.instances[0]).length).toBe(1);
    unmount();
  });

  it('sends no ping when heartbeat is not configured', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/chat', onMessage: vi.fn() }));
    act(() => { FakeWebSocket.instances[0].triggerOpen(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(FakeWebSocket.instances[0].sent.length).toBe(0);
    unmount();
  });

  it('swallows pong so the consumer never sees it', () => {
    const onMessage = vi.fn();
    renderHook(() => useWebSocketBase({ path: '/ws/chat', onMessage, heartbeat: HB }));
    act(() => { FakeWebSocket.instances[0].triggerOpen(); });
    act(() => { FakeWebSocket.instances[0].onmessage?.({ data: '{"type":"pong","t":1}' }); });
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('declares the link dead after interval+timeout of silence and reconnects once', async () => {
    vi.useFakeTimers();
    FakeWebSocket.asyncClose = true; // late onclose must not double-reconnect
    const { result, unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/chat', onMessage: vi.fn(), heartbeat: HB }));
    act(() => { FakeWebSocket.instances[0].triggerOpen(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(36000); });
    expect(result.current.isConnected).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(FakeWebSocket.instances.length).toBe(2);
    act(() => { FakeWebSocket.instances[1].triggerOpen(); });
    expect(result.current.isConnected).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(FakeWebSocket.instances.length).toBe(2);
    unmount();
  });

  it('any inbound frame (even binary) keeps the link alive', async () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/chat', onMessage: vi.fn(), onBinary: vi.fn(), heartbeat: HB }));
    act(() => { FakeWebSocket.instances[0].triggerOpen(); });
    for (let i = 0; i < 6; i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
      act(() => { FakeWebSocket.instances[0].onmessage?.({ data: new ArrayBuffer(2) }); });
    }
    expect(result.current.isConnected).toBe(true);
    expect(FakeWebSocket.instances.length).toBe(1);
    unmount();
  });

  it('stops pinging after unmount', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/chat', onMessage: vi.fn(), heartbeat: HB }));
    act(() => { FakeWebSocket.instances[0].triggerOpen(); });
    unmount();
    const before = pingsOf(FakeWebSocket.instances[0]).length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(pingsOf(FakeWebSocket.instances[0]).length).toBe(before);
  });
});

describe('immediate reconnect on network and visibility events', () => {
  const dropAndWait = async () => {
    act(() => { FakeWebSocket.instances[0].onclose?.(); });
  };

  it('reconnects at once on window online, before the backoff elapses', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/test', onMessage: vi.fn() }));
    act(() => { FakeWebSocket.instances[0].triggerOpen(); });
    await dropAndWait();
    expect(FakeWebSocket.instances.length).toBe(1);
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(FakeWebSocket.instances.length).toBe(2);
    // the cancelled backoff timer must not open a third socket
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(FakeWebSocket.instances.length).toBe(2);
    unmount();
  });

  it('reconnects on pageshow only when persisted', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/test', onMessage: vi.fn() }));
    act(() => { FakeWebSocket.instances[0].triggerOpen(); });
    await dropAndWait();
    act(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })); });
    expect(FakeWebSocket.instances.length).toBe(1);
    act(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
    expect(FakeWebSocket.instances.length).toBe(2);
    unmount();
  });

  it('reconnects when the document becomes visible and the socket is not OPEN', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/test', onMessage: vi.fn() }));
    act(() => { FakeWebSocket.instances[0].triggerOpen(); });
    await dropAndWait();
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(FakeWebSocket.instances.length).toBe(2);
    unmount();
  });

  it('does nothing on online when the socket is already OPEN', () => {
    const { unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/test', onMessage: vi.fn() }));
    act(() => { FakeWebSocket.instances[0].triggerOpen(); });
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(FakeWebSocket.instances.length).toBe(1);
    unmount();
  });

  it('removes listeners on unmount and does not reconnect when disabled', () => {
    const { unmount } = renderHook(() =>
      useWebSocketBase({ path: '/ws/test', onMessage: vi.fn() }));
    unmount();
    const n = FakeWebSocket.instances.length;
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(FakeWebSocket.instances.length).toBe(n);
    renderHook(() => useWebSocketBase({ path: '/ws/test', onMessage: vi.fn(), enabled: false }));
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(FakeWebSocket.instances.length).toBe(n);
  });
});
