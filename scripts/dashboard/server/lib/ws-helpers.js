import { WebSocket } from 'ws';

/** Broadcast a message object to all connected clients. */
export function broadcast(clients, data) {
  const payload = JSON.stringify(data);
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  }
}

/** Send a message to a single client (with readyState guard). */
export function safeSend(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

/** Default ceiling for un-drained outbound socket bytes before we pause producing. */
export const WS_BUFFER_LIMIT_BYTES = 4 * 1024 * 1024; // 4 MB

/**
 * True when the socket's outbound buffer exceeds `threshold` bytes -- the client
 * is not draining and we should stop producing.
 * @param {{ bufferedAmount?: number }} ws
 * @param {number} threshold
 */
export function isWsBackpressured(ws, threshold) {
  return typeof ws.bufferedAmount === 'number' && ws.bufferedAmount > threshold;
}

/**
 * Resolve once the socket has drained below `threshold` (or it closes, or the
 * signal aborts). Polls every `intervalMs`. Bounds in-Node send-buffer growth
 * when a client stalls but never sends a tts_buffer_status:'high' signal.
 * @param {{ bufferedAmount?: number, readyState?: number }} ws
 * @param {{ threshold?: number, intervalMs?: number, signal?: AbortSignal }} [opts]
 */
export async function awaitWsDrain(ws, { threshold = WS_BUFFER_LIMIT_BYTES, intervalMs = 50, signal } = {}) {
  while (isWsBackpressured(ws, threshold)) {
    if (signal && signal.aborted) return;
    if (ws.readyState !== WebSocket.OPEN) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
