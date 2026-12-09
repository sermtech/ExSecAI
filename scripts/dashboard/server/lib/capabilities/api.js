/**
 * api.js -- the ONE way a capability action reaches the app's existing REST routes.
 *
 * REST stays the source of truth: an action is a thin call to the route that already
 * exists (its validation, its side effects, its error text), never a second copy of
 * it. Going over loopback HTTP rather than calling a service directly is what keeps it
 * that way -- a module cannot reach past the route because it holds no service.
 *
 * With DASHBOARD_PASS set the dashboard has no loopback bypass: every call carries the
 * boot's local token (core/local-token.js), and every action inherits it from here.
 */
import { withLocalAuth } from '../../../../core/local-token.js';

export class LoopbackApiError extends Error {
  /**
   * @param {string} message
   * @param {number} status - the route's HTTP status
   */
  constructor(message, status) {
    super(message);
    this.name = 'LoopbackApiError';
    this.status = status;
  }
}

/**
 * @param {{ baseUrl: string, fetchImpl?: typeof fetch, dataRoot?: string }} opts
 * @returns {(method: string, path: string, body?: unknown) => Promise<any>}
 */
export function createLoopbackApi({ baseUrl, fetchImpl = globalThis.fetch, dataRoot } = {}) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl)) {
    throw new Error(`createLoopbackApi requires an http(s) baseUrl, got ${JSON.stringify(baseUrl)}`);
  }
  if (typeof fetchImpl !== 'function') throw new Error('createLoopbackApi requires a fetch implementation');
  const root = baseUrl.replace(/\/+$/, '');
  const authedFetch = withLocalAuth(fetchImpl, { dataRoot });

  return async function api(method, path, body) {
    if (typeof path !== 'string' || !path.startsWith('/')) {
      throw new Error(`api path must start with '/', got ${JSON.stringify(path)}`);
    }
    const init = { method: String(method).toUpperCase(), headers: {} };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await authedFetch(root + path, init);
    const raw = await res.text();

    let parsed;
    let parseError = null;
    if (raw.length > 0) {
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        parseError = err;
      }
    }

    if (!res.ok) {
      const routeText = parsed && typeof parsed.error === 'string'
        ? parsed.error
        : (raw.trim().slice(0, 500) || res.statusText || 'no response body');
      throw new LoopbackApiError(`${init.method} ${path} failed (${res.status}): ${routeText}`, res.status);
    }
    if (raw.length === 0) return null;
    if (parseError) {
      throw new LoopbackApiError(`${init.method} ${path} answered ${res.status} with a non-JSON body`, res.status);
    }
    return parsed;
  };
}
