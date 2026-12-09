/**
 * The local token: how the app's own same-box callers pass the dashboard's Basic auth.
 *
 * At every boot, once every listener is up (a second start that dies on EADDRINUSE must not
 * replace the running instance's token), the dashboard writes a random 32-byte token to
 * `<dataRoot>/CONFIG/.local-token` (path: `ensure-workspace.js#localTokenPath`).
 * dashboard-auth accepts it as the `x-exsecai-local-token` header instead of Basic
 * credentials. Every internal caller (supervisor, tools, CLI) gets its headers here, by
 * reading that file; the token goes only to loopback URLs, never to a remote host.
 * With no DASHBOARD_PASS the header is simply ignored by the server.
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localTokenPath } from './ensure-workspace.js';
import { resolveDataRoot } from './data-root.js';
import { isLoopbackHost } from './loopback.js';

export const LOCAL_TOKEN_HEADER = 'x-exsecai-local-token';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A fresh random token, in memory only. */
export function generateLocalToken() {
  return crypto.randomBytes(32).toString('hex');
}

/** Publish a token at the data-root path (replacing the last boot's). */
export async function writeLocalToken(dataRoot, token) {
  await fsp.writeFile(localTokenPath(dataRoot), token + '\n', { mode: 0o600 });
}

/** Write a fresh token (replacing the last boot's) and return it. */
export async function createLocalToken(dataRoot) {
  const token = generateLocalToken();
  await writeLocalToken(dataRoot, token);
  return token;
}

/**
 * Headers for a call to the local dashboard: the token header, or {} when this data
 * root has no token file (a dashboard that has not booted with one). Any other read
 * failure throws.
 * @param {{ dataRoot?: string, env?: NodeJS.ProcessEnv }} [opts] dataRoot defaults to the
 *   data root the process resolves (--data-root / EXSECAI_DATA_DIR)
 * @returns {Promise<Record<string,string>>}
 */
export async function localAuthHeaders({ dataRoot, env = process.env } = {}) {
  const root = dataRoot || resolveDataRoot({ env, codeRoot: CODE_ROOT });
  let raw;
  try {
    raw = await fsp.readFile(localTokenPath(root), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
  const token = raw.trim();
  return token ? { [LOCAL_TOKEN_HEADER]: token } : {};
}

function isLoopbackUrl(url) {
  return isLoopbackHost(new URL(String(url)).hostname);
}

/** The caller's headers as a plain object. Plain object or Headers; anything else throws. */
function plainHeaders(headers) {
  if (headers === undefined || headers === null) return {};
  if (typeof Headers !== 'undefined' && headers instanceof Headers) return Object.fromEntries(headers.entries());
  if (typeof headers === 'object' && !Array.isArray(headers)) return headers;
  throw new TypeError('withLocalAuth: init.headers must be a plain object or a Headers instance');
}

/**
 * Wrap a fetch so each call to a loopback URL carries the local token. Headers may be a
 * plain object or a Headers instance (anything else throws); the caller's own headers win.
 * @param {typeof fetch} fetchImpl
 * @param {{ dataRoot?: string, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {typeof fetch}
 */
export function withLocalAuth(fetchImpl, opts = {}) {
  return async (url, init = {}) => {
    if (!isLoopbackUrl(url)) return fetchImpl(url, init);
    const own = plainHeaders(init.headers);
    const headers = await localAuthHeaders(opts);
    return fetchImpl(url, { ...init, headers: { ...headers, ...own } });
  };
}
