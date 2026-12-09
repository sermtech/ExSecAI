/**
 * Protocol-level WebSocket keepalive.
 *
 * Every `intervalMs` the server sends a protocol ping. A socket that has not
 * answered (no 'pong') since the previous ping is terminated, which frees a
 * half-open link (phone changed network) that readyState alone would call OPEN
 * for minutes. Browsers answer protocol pings automatically.
 */
export const WS_KEEPALIVE_INTERVAL_MS = 30000;

export function attachWsKeepalive(ws, intervalMs = WS_KEEPALIVE_INTERVAL_MS) {
  let alive = true;
  ws.on('pong', () => { alive = true; });
  const timer = setInterval(() => {
    // ws.ping() throws on a socket that is CLOSING; its 'close' clears us.
    if (ws.readyState !== ws.OPEN) return;
    if (!alive) {
      ws.terminate();
      return;
    }
    alive = false;
    ws.ping();
  }, intervalMs);
  timer.unref();
  ws.on('close', () => clearInterval(timer));
}
