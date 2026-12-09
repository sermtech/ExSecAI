/**
 * Request guard: ONE definition site for the cross-site and DNS-rebinding defence, used
 * by the HTTP middleware and the WebSocket upgrade path alike (before dashboard-auth).
 *
 * 1. Origin: a WebSocket upgrade or a non-GET/HEAD/OPTIONS request that carries an Origin
 *    header whose host:port differs from its Host header is cross-site: 403. No Origin
 *    (curl, the CLI, the supervisor) passes. Exempt: /hooks and /api/triggers/hook, the
 *    external webhooks, which carry their own tokens.
 * 2. Host allowlist (DNS rebinding), only when DASHBOARD_PASS is unset and
 *    EXSECAI_ALLOW_OPEN_NETWORK is not 1: Host must be a literal 127.d.d.d, localhost, [::1] or a
 *    name in EXSECAI_ALLOWED_HOSTS (comma list). With a password, Basic auth guards instead.
 * No CORS is served: the client is same-origin and nothing else is proven to need it.
 */

import { isLoopbackHost } from '../../../core/loopback.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const WEBHOOK_PREFIXES = ['/hooks', '/api/triggers/hook'];

function hostnameOf(hostHeader) {
  const h = String(hostHeader || '').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

function isWebhook(url) {
  const pathname = String(url || '').split('?')[0];
  return WEBHOOK_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'));
}

/**
 * @param {{ env?: Record<string, string|undefined> }} args
 */
export function createRequestGuard({ env = process.env } = {}) {
  const hostCheck = !env.DASHBOARD_PASS && env.EXSECAI_ALLOW_OPEN_NETWORK !== '1';
  const allowedNames = new Set(String(env.EXSECAI_ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));

  function hostAllowed(req) {
    const name = hostnameOf(req.headers.host);
    return isLoopbackHost(name) || allowedNames.has(name);
  }

  function originAllowed(req) {
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    let url;
    try { url = new URL(origin); } catch { return false; }
    // URL#host drops the scheme's default port, so drop it from Host too (x:443 vs https://x).
    const defaultPort = url.protocol === 'https:' ? ':443' : url.protocol === 'http:' ? ':80' : null;
    let host = String(req.headers.host || '').toLowerCase();
    if (defaultPort && host.endsWith(defaultPort)) host = host.slice(0, -defaultPort.length);
    return url.host.toLowerCase() === host;
  }

  /** @returns {boolean} true when the request may go on (it is not checked for auth here) */
  function check(req, { upgrade }) {
    if (hostCheck && !hostAllowed(req)) return false;
    const url = req.originalUrl || req.url;
    const needsOrigin = upgrade || !SAFE_METHODS.has(req.method);
    if (needsOrigin && !(!upgrade && isWebhook(url)) && !originAllowed(req)) return false;
    return true;
  }

  function middleware(req, res, next) {
    if (check(req, { upgrade: false })) return next();
    return res.status(403).send('Forbidden: cross-site request or unrecognised Host');
  }

  function checkUpgrade(req) {
    return check(req, { upgrade: true });
  }

  function rejectUpgrade(socket) {
    socket.write('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    socket.destroy();
  }

  return { middleware, checkUpgrade, rejectUpgrade };
}
