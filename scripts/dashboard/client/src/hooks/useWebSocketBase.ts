import { useState, useEffect, useRef, useCallback } from 'react';

export interface UseWebSocketBaseOptions {
  /**
   * WebSocket path, e.g. '/ws/chat'. A FUNCTION is read at every connect and
   * reconnect, for a path that carries state the socket must re-announce (the
   * chat a main-chat tab shows) without reconnecting each time that state
   * changes -- a new string reconnects, a stable function does not.
   */
  path: string | (() => string);
  /** Called for each parsed JSON message */
  onMessage: (msg: Record<string, unknown>) => void;
  /** Tag for console.log, e.g. 'ChatSocket' */
  label?: string;
  /** Whether the connection is enabled (default true). Set false to disconnect. */
  enabled?: boolean;
  /** Called when the WebSocket opens (e.g. to send a subscribe message) */
  onOpen?: (ws: WebSocket) => void;
  /**
   * Called when a raw binary frame is received. When provided, `binaryType`
   * is set to `'arraybuffer'` so this callback receives an `ArrayBuffer`.
   * Used by the TTS binary-frame pairing (tts_audio_header + binary payload).
   */
  onBinary?: (buffer: ArrayBuffer) => void;
  /**
   * Opt-in application heartbeat. While open, sends `{type:'ping', t}` every
   * `intervalMs`; if nothing at all (text or binary) arrives for
   * `intervalMs + timeoutMs` the link is declared dead, closed and reconnected.
   * A half-open socket (phone changed network) keeps `readyState` OPEN for
   * minutes, so only inbound traffic proves the link. `{type:'pong'}` frames
   * are swallowed and never reach `onMessage`. The server must answer pings.
   */
  heartbeat?: { intervalMs: number; timeoutMs: number };
}

export interface UseWebSocketBaseReturn {
  isConnected: boolean;
  /**
   * Send a JSON-serializable object. Returns whether it was WRITTEN: false when
   * the socket is not OPEN (connecting, reconnecting), and the frame is then
   * dropped -- WebSocket has no send queue. A caller that shows the user
   * something as sent must check this.
   */
  send: (data: Record<string, unknown>) => boolean;
  /** Send raw binary data (e.g. audio) */
  sendBinary: (buffer: ArrayBuffer) => void;
  /** Reference to the underlying WebSocket (for direct access if needed) */
  wsRef: React.MutableRefObject<WebSocket | null>;
  /** RAF-based schedule function for batching state updates */
  scheduleUpdate: (fn: () => void) => void;
  /**
   * F10(b): running total of `sendBinary` calls dropped because the socket
   * wasn't OPEN (e.g. mid-reconnect after a server restart). Frames are
   * discarded either way -- WebSocket has no send buffer/queue -- but this
   * makes the loss visible to the caller instead of failing silently.
   */
  droppedBinaryFrames: number;
}

/**
 * Base WebSocket hook that handles:
 * - Connection lifecycle (connect, disconnect, auto-reconnect)
 * - Exponential backoff (1s-10s)
 * - JSON message parsing
 * - Mounted ref tracking
 * - Cleanup on unmount
 * - Conditional connection via `enabled` option
 */
export function useWebSocketBase({ path, onMessage, label = 'WS', enabled = true, onOpen, onBinary, heartbeat }: UseWebSocketBaseOptions): UseWebSocketBaseReturn {
  const [isConnected, setIsConnected] = useState(false);
  const [droppedBinaryFrames, setDroppedBinaryFrames] = useState(0);
  const droppedBinaryFramesRef = useRef(0);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backoffRef = useRef(1000);
  const mountedRef = useRef(true);
  const rafIdRef = useRef<number | null>(null);
  const connectRef = useRef<() => void>(() => {});
  // Store callbacks in refs so connect() doesn't re-create on every render
  const onMessageRef = useRef(onMessage);
  const onOpenRef = useRef(onOpen);
  const onBinaryRef = useRef(onBinary);
  const heartbeatRef = useRef(heartbeat);
  const heartbeatTimersRef = useRef<ReturnType<typeof setInterval>[]>([]);
  const lastInboundAtRef = useRef(0);
  useEffect(() => { onMessageRef.current = onMessage; }, [onMessage]);
  useEffect(() => { onOpenRef.current = onOpen; }, [onOpen]);
  useEffect(() => { onBinaryRef.current = onBinary; }, [onBinary]);
  useEffect(() => { heartbeatRef.current = heartbeat; }, [heartbeat]);

  const stopHeartbeat = useCallback(() => {
    for (const t of heartbeatTimersRef.current) clearInterval(t);
    heartbeatTimersRef.current = [];
  }, []);

  const scheduleReconnect = useCallback(() => {
    const delay = backoffRef.current;
    backoffRef.current = Math.min(backoffRef.current * 2, 10000);
    reconnectTimerRef.current = setTimeout(() => {
      if (mountedRef.current) connectRef.current();
    }, delay);
  }, []);

  const scheduleUpdate = useCallback((fn: () => void) => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      if (mountedRef.current) {
        fn();
      }
    });
  }, []);

  const connect = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState <= WebSocket.OPEN) return;

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}${typeof path === 'function' ? path() : path}`;
    const ws = new WebSocket(url);
    // Only opt in to ArrayBuffer when the consumer wants binary frames. Other
    // sockets (task stream, terminal, council, workspace chat) keep the default
    // Blob binaryType so a future binary-frame addition there cannot silently
    // bypass their handlers.
    if (onBinaryRef.current) {
      ws.binaryType = 'arraybuffer';
    }

    /**
     * Is this socket still the one this hook owns?
     *
     * A socket that has been SUPERSEDED -- by a `path` change, by `enabled`
     * toggling, by anything that re-runs the lifecycle effect -- must not touch
     * shared state, and `onclose` below is where that mattered. Cleanup closes
     * the old socket and nulls the ref; the effect body then opens the new one;
     * only THEN does the old socket's close callback run, by which time
     * `mountedRef` is true again. Without this check it took the reconnect
     * branch, nulled the ref now holding the LIVE socket, and scheduled a
     * reconnect that -- finding a null ref -- could not bail at the re-entry
     * guard and opened a SECOND live socket. Both then fed the same handler, so
     * every streamed token was applied twice ("YesYes,, I I received..."), which
     * is how this was found.
     */
    const isCurrent = () => wsRef.current === ws;

    ws.onopen = () => {
      if (!isCurrent() || !mountedRef.current) return;
      setIsConnected(true);
      backoffRef.current = 1000;
      console.log(`[${label}] Connected`);
      const hb = heartbeatRef.current;
      if (hb) {
        stopHeartbeat();
        lastInboundAtRef.current = Date.now();
        const pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
        }, hb.intervalMs);
        const checkTimer = setInterval(() => {
          if (Date.now() - lastInboundAtRef.current < hb.intervalMs + hb.timeoutMs) return;
          // Dead link. A half-open socket may delay onclose for minutes, so mark
          // it disconnected and reconnect here; detaching the ref makes the late
          // onclose a no-op through isCurrent().
          console.warn(`[${label}] Heartbeat timeout, reconnecting`);
          stopHeartbeat();
          setIsConnected(false);
          wsRef.current = null;
          try { ws.close(); } catch { /* already closing */ }
          scheduleReconnect();
        }, Math.min(1000, hb.intervalMs));
        heartbeatTimersRef.current = [pingTimer, checkTimer];
      }
      if (onOpenRef.current) {
        onOpenRef.current(ws);
      }
    };

    ws.onclose = () => {
      if (!isCurrent() || !mountedRef.current) return;
      stopHeartbeat();
      setIsConnected(false);
      wsRef.current = null;
      console.log(`[${label}] Disconnected, reconnecting...`);
      scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose will fire after this
    };

    ws.onmessage = (event) => {
      if (!isCurrent() || !mountedRef.current) return;
      lastInboundAtRef.current = Date.now();
      // Binary frames (TTS audio payloads) bypass JSON parsing entirely.
      if (event.data instanceof ArrayBuffer) {
        if (onBinaryRef.current) onBinaryRef.current(event.data);
        return;
      }
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg && msg.type === 'pong') return;
      onMessageRef.current(msg);
    };

    wsRef.current = ws;
  }, [path, label, stopHeartbeat, scheduleReconnect]);

  useEffect(() => { connectRef.current = connect; }, [connect]);

  useEffect(() => {
    mountedRef.current = true;

    if (enabled) {
      connect();
    }

    // Reconnect at once when the network or the page comes back, instead of
    // waiting out the backoff (up to 10 s) or a half-open socket's close.
    const reconnectNow = () => {
      if (!enabled || !mountedRef.current) return;
      const cur = wsRef.current;
      if (cur && cur.readyState === WebSocket.OPEN) return;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (cur) {
        wsRef.current = null;
        try { cur.close(); } catch { /* already closing */ }
      }
      backoffRef.current = 1000;
      connectRef.current();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') reconnectNow();
    };
    const onPageShow = (e: PageTransitionEvent) => { if (e.persisted) reconnectNow(); };
    window.addEventListener('online', reconnectNow);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.removeEventListener('online', reconnectNow);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibility);
      stopHeartbeat();
      mountedRef.current = false;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
      }
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [connect, enabled, stopHeartbeat]);

  const send = useCallback((data: Record<string, unknown>): boolean => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(data));
      return true;
    }
    return false;
  }, []);

  const sendBinary = useCallback((buffer: ArrayBuffer) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(buffer);
      return;
    }
    // F10(b): the socket isn't open (e.g. mid-reconnect after a server
    // restart) -- this frame (mic audio) is lost. Surface it via a counter
    // instead of dropping it silently, so a caller (or its tests) can tell
    // audio was lost rather than believing it streamed.
    droppedBinaryFramesRef.current += 1;
    console.warn(`[${label}] sendBinary: dropped a frame, socket not open (total dropped=${droppedBinaryFramesRef.current})`);
    setDroppedBinaryFrames(droppedBinaryFramesRef.current);
  }, [label]);

  return { isConnected, send, sendBinary, wsRef, scheduleUpdate, droppedBinaryFrames };
}
