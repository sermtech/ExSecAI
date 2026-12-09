/**
 * The `http` capability: call a web address on behalf of an automation.
 *
 * TWO PERMISSIONS, ONE OBJECT. `http:<host>` covers GET and HEAD to that host and
 * `http-write:<host>` covers POST, PUT, PATCH and DELETE. `httpAction` turns a call into
 * the entry it needs, and `automation-capabilities.js` wraps `request` in the same
 * declared-action enforcer every other capability uses, so the refusal words are the
 * same and a call outside `uses` never reaches the network.
 *
 * THE HOST IS THE BOUND. A redirect to another host THROWS, naming both, because
 * following it would reach a host `uses` never granted (and would carry the
 * credential there). Redirects within the same host are followed, at most 5, and never
 * from https down to http.
 *
 * THE SECRET NEVER LEAVES THIS FILE. The node names a credential; the value is read
 * from `EXSECAI_CRED_<NAME>` here, put in a header here, and scrubbed from everything
 * that comes back: the response body and every error message. So it cannot reach a node
 * body, a node output, `run-record.json`, `node-outputs.json` or a preview journal --
 * even from a server that echoes its request headers. A missing variable throws naming
 * the VARIABLE, never a value. The supervisor loads the data root `.env` at boot
 * (`core/env-loader.js`), which is where these variables live.
 *
 * A response is capped at 5 MB (checked from content-length AND while streaming), the
 * whole call, redirects included, runs under one timeout, and a non-2xx status is a
 * RESPONSE, not an error: the node's `failOnStatus` decides.
 *
 * Contract: docs/plans/2026-09-29-n8n-parity-nodes.md section 2.
 */

import {
  CREDENTIAL_ENV_PREFIX, CREDENTIAL_NAME_RE, HTTP_READ_METHODS, HTTP_WRITE_METHODS,
} from '../automation/src/graph/define.ts';

export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
export const MAX_REDIRECTS = 5;
export const DEFAULT_TIMEOUT_MS = 30000;
export const MAX_TIMEOUT_MS = 120000;
export const REDACTED = '[redacted]';

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

/** An error this module wrote itself, so its message is already scrubbed and safe to pass on. */
class HttpHostError extends Error {}

const upper = (method) => (typeof method === 'string' ? method.toUpperCase() : method);

/** True for POST, PUT, PATCH and DELETE: the methods `http-write:` covers. */
export const isWriteMethod = (method) => HTTP_WRITE_METHODS.includes(upper(method));

/** The host of `url` as it is declared: lower case, default port dropped (`URL#host`). */
export function hostOf(url) {
  return new URL(url).host;
}

/**
 * The declared name of a call: `http:<host>` for GET and HEAD, `http-write:<host>` for
 * the rest. Refuses an unknown method or a non-http address by name, BEFORE the
 * declaration check, because neither has a declared name to look up.
 */
export function httpAction(request) {
  const method = upper(request?.method);
  if (!HTTP_READ_METHODS.includes(method) && !HTTP_WRITE_METHODS.includes(method)) {
    throw new Error(`http.request needs a method of ${[...HTTP_READ_METHODS, ...HTTP_WRITE_METHODS].join(', ')}, got ${JSON.stringify(request?.method)}`);
  }
  let url;
  try {
    url = new URL(request.url);
  } catch {
    throw new Error(`http.request needs an absolute http:// or https:// address, got ${JSON.stringify(request?.url)}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`http.request needs an http:// or https:// address, got ${JSON.stringify(request.url)}`);
  }
  return `${HTTP_READ_METHODS.includes(method) ? 'http' : 'http-write'}:${url.host}`;
}

/** The secret for `auth`, from the environment. Throws naming the VARIABLE, never a value. */
function secretFor(auth) {
  if (auth.kind !== 'bearer' && auth.kind !== 'header') {
    throw new HttpHostError(`http auth kind ${JSON.stringify(auth.kind)} is not bearer or header`);
  }
  if (typeof auth.credential !== 'string' || !CREDENTIAL_NAME_RE.test(auth.credential)) {
    throw new HttpHostError(`http credential name ${JSON.stringify(auth.credential)} must be UPPER CASE letters, digits and "_"`);
  }
  const variable = `${CREDENTIAL_ENV_PREFIX}${auth.credential}`;
  const value = process.env[variable];
  if (value === undefined || value === '') {
    throw new HttpHostError(`credential "${auth.credential}" is not set: define ${variable} in the data root .env (or the environment)`);
  }
  if (/[\r\n\0]/.test(value)) {
    throw new HttpHostError(`${variable} holds a line break or a NUL character, which cannot be sent in a header`);
  }
  if (auth.kind === 'header' && (typeof auth.header !== 'string' || !HEADER_NAME.test(auth.header))) {
    throw new HttpHostError(`http auth header ${JSON.stringify(auth.header)} is not a header name`);
  }
  return value;
}

/** Replace every form of `secret` (raw, and as it looks inside JSON text) in `text`. */
function scrub(text, secret) {
  if (secret === null || typeof text !== 'string') return text;
  const jsonForm = JSON.stringify(secret).slice(1, -1);
  let out = text.split(secret).join(REDACTED);
  if (jsonForm !== secret) out = out.split(jsonForm).join(REDACTED);
  return out;
}

async function readCapped(res, host) {
  const tooBig = () => new HttpHostError(`the response from ${host} is larger than 5 MB, which an automation may not read`);
  const announced = Number(res.headers.get('content-length'));
  if (Number.isFinite(announced) && announced > MAX_RESPONSE_BYTES) {
    await res.body?.cancel();
    throw tooBig();
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw tooBig();
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

function parseBody(text, mode, contentType, host) {
  if (mode === 'text') return text;
  const wantJson = mode === 'json' || /json/i.test(contentType ?? '');
  if (!wantJson) return text;
  if (text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpHostError(`the response from ${host} is not valid JSON${mode === 'json' ? '' : ' although its content-type says it is'}`);
  }
}

/**
 * @param {object} [args]
 * @param {typeof fetch} [args.fetchImpl] - test seam; the default is the global fetch
 */
export function createHttp({ fetchImpl = globalThis.fetch } = {}) {
  async function request(req) {
    const method = upper(req.method);
    const startUrl = new URL(req.url);
    const startHost = startUrl.host;
    const label = `http ${method} ${startHost}`;

    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers ?? {})) {
      if (name.toLowerCase() === 'authorization') {
        throw new Error(`${label}: an authorization header may not be passed by hand; use auth with a credential name`);
      }
      headers.set(name, String(value));
    }
    if (req.body !== undefined && (method === 'GET' || method === 'HEAD')) {
      throw new Error(`${label}: a ${method} request carries no body`);
    }
    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new Error(`${label}: timeoutMs must be between 1 and ${MAX_TIMEOUT_MS}, got ${timeoutMs}`);
    }

    let secret = null;
    try {
      if (req.auth) {
        secret = secretFor(req.auth);
        if (req.auth.kind === 'bearer') headers.set('authorization', `Bearer ${secret}`);
        else headers.set(req.auth.header, secret);
      }
    } catch (err) {
      throw new Error(scrub(err.message, secret));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let current = startUrl;
      let currentMethod = method;
      let body = req.body;
      for (let hop = 0; ; hop += 1) {
        const res = await fetchImpl(current, {
          method: currentMethod, headers, body, redirect: 'manual', signal: controller.signal,
        });

        const location = res.headers.get('location');
        if ([301, 302, 303, 307, 308].includes(res.status) && location !== null) {
          await res.body?.cancel();
          if (hop >= MAX_REDIRECTS) throw new HttpHostError(`${label} followed more than ${MAX_REDIRECTS} redirects`);
          const next = new URL(location, current);
          if (next.host !== startHost) {
            throw new HttpHostError(`${label} was redirected to ${next.host}, another host. Following it would reach a host this automation was not granted; declare it in uses and call it directly`);
          }
          if (current.protocol === 'https:' && next.protocol === 'http:') {
            throw new HttpHostError(`${label} was redirected from https to http, which would send the request unencrypted`);
          }
          if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST')) {
            currentMethod = 'GET';
            body = undefined;
            headers.delete('content-type');
            headers.delete('content-length');
          }
          current = next;
          continue;
        }

        const contentType = res.headers.get('content-type');
        const text = currentMethod === 'HEAD' ? null : await readCapped(res, startHost);
        return {
          status: res.status,
          ok: res.ok,
          url: scrub(current.href, secret),
          contentType,
          body: text === null ? null : parseBody(scrub(text, secret), req.response ?? 'auto', contentType, startHost),
        };
      }
    } catch (err) {
      if (controller.signal.aborted) throw new Error(`${label} timed out after ${timeoutMs}ms`);
      if (err instanceof HttpHostError) throw new Error(scrub(err.message, secret));
      const code = err?.cause?.code ?? err?.cause?.message ?? '';
      throw new Error(scrub(`${label} failed: ${err?.message ?? String(err)}${code === '' ? '' : ` (${code})`}`, secret));
    } finally {
      clearTimeout(timer);
    }
  }

  return { request };
}
