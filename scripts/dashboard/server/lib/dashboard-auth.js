/**
 * Dashboard Basic auth: ONE definition site for HTTP requests (including the
 * /api/stream SSE route) and WebSocket upgrades.
 *
 * When a password is set, every request and every upgrade must carry matching
 * Basic credentials (scheme case-insensitive, RFC 7617) OR the boot's local token in
 * `x-exsecai-local-token` (core/local-token.js; for the app's own same-box callers). There is no loopback exemption: "tailscale serve" and any
 * reverse proxy reach this server from 127.0.0.1, so exempting loopback would
 * let remote callers through. When no password is set, nothing is checked --
 * that is only reachable on a loopback bind or with EXSECAI_ALLOW_OPEN_NETWORK=1
 * (lib/bind-hosts.js#assertNetworkExposureAllowed).
 */
import crypto from 'node:crypto';
import { LOCAL_TOKEN_HEADER } from '../../../core/local-token.js';

const REALM = 'ExSecAI Dashboard';

function digest(value) {
  return crypto.createHash('sha256').update(value).digest();
}

/**
 * @param {{ user?: string, pass?: string }} args
 */
export function createDashboardAuth({ user = 'admin', pass = '', localToken = '' } = {}) {
  const enabled = Boolean(pass);
  const expected = enabled ? digest(Buffer.from(`${user}:${pass}`).toString('base64')) : null;
  const expectedToken = enabled && localToken ? digest(localToken) : null;

  function check(req) {
    if (!enabled) return true;
    const token = req.headers[LOCAL_TOKEN_HEADER];
    if (expectedToken && typeof token === 'string' && crypto.timingSafeEqual(digest(token), expectedToken)) return true;
    const m = /^basic +(\S+) *$/i.exec(req.headers.authorization ?? '');
    return Boolean(m) && crypto.timingSafeEqual(digest(m[1]), expected);
  }

  /** Express middleware. */
  function middleware(req, res, next) {
    if (check(req)) return next();
    res.setHeader('WWW-Authenticate', `Basic realm="${REALM}"`);
    return res.status(401).send('Authentication required');
  }

  /** Refuse a WebSocket upgrade: writes a 401 and closes the socket. */
  function rejectUpgrade(socket) {
    socket.write(`HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm="${REALM}"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  }

  return { enabled, check, middleware, rejectUpgrade };
}
