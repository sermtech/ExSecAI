/**
 * `http` -- call a web address (GET a JSON API, POST to a webhook). Action
 * `http:<host>` for GET and HEAD, `http-write:<host>` for POST, PUT, PATCH and DELETE.
 *
 * THE HOST IS LITERAL. `uses` bounds hosts, so the scheme and host of `url` must be
 * written out in the graph: a `{{ }}` reference is allowed only in the path and query,
 * and load refuses anything else. That is also what lets `actions()` name the host
 * without running anything. At run time the resolved address is checked against the
 * literal host once more, and the host capability checks it against `uses` a third time.
 *
 * THE SECRET NEVER ENTERS THIS FILE'S WORLD. `credential` is the NAME of a secret; the
 * host reads `EXSECAI_CRED_<NAME>`, sends it and scrubs it from anything that comes
 * back. The output is `{ status, ok, url, contentType, body }` and never the request
 * headers. An `authorization` header is refused in `headers` for the same reason.
 *
 * A non-2xx status THROWS unless `failOnStatus` is false, so `retry` and `canFail` apply
 * to it. Retry is allowed on GET and HEAD and refused on the writes, by the existing
 * repeat-safety rule (`supervisor/automation-retry.js`), which keys on the action prefix.
 *
 * In a preview a GET runs for real and a write is captured with a marked synthetic result.
 * Contract: docs/plans/2026-09-29-n8n-parity-nodes.md section 2.
 */

import {
  CREDENTIAL_NAME_RE, HTTP_HOST_RE, HTTP_READ_METHODS,
  type HttpAuth, type HttpMethod,
} from '../../graph/define.ts';
import { isRecord, scopeWith, type NodeType } from '../node-type.ts';
import { resolveTemplate, resolveValue } from '../template.ts';

const METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'];
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const DEFAULT_TIMEOUT_MS = 30000;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 120000;
const SNIPPET = 200;

const isRead = (method: unknown): boolean => (HTTP_READ_METHODS as readonly unknown[]).includes(method);

/** What is wrong with the literal part of `url`, or the normalised host when nothing is. */
function literalHost(url: string): { host: string } | { problem: string } {
  const literal = /^(https?):\/\/([^/?#]*)/i.exec(url);
  if (literal === null) {
    return url.includes('{{')
      ? { problem: 'the host must be written out literally (a {{ }} reference is allowed only in the path and query), because the host is what "uses" grants' }
      : { problem: 'must start with http:// or https://' };
  }
  const segment = literal[2] ?? '';
  if (segment.includes('{{')) {
    return { problem: 'the host must be written out literally (a {{ }} reference is allowed only in the path and query), because the host is what "uses" grants' };
  }
  if (segment.includes('@')) {
    return { problem: 'must not carry a user name or password in the address (use auth and credential)' };
  }
  if (segment === '') return { problem: 'names no host' };
  let host: string;
  try {
    host = new URL(`${(literal[1] ?? '').toLowerCase()}://${segment}/`).host;
  } catch {
    return { problem: `names no usable host (${JSON.stringify(segment)})` };
  }
  return HTTP_HOST_RE.test(host) ? { host } : { problem: `names no usable host (${JSON.stringify(segment)}): lower case letters, digits, "." and "-", with an optional :port` };
}

/**
 * The host `url` names, as `uses` declares it (lower case, default port dropped), or
 * `null` when it is templated, absent or unusable. The plan reads this too.
 */
export function literalHostOf(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const found = literalHost(url);
  return 'host' in found ? found.host : null;
}

const clip = (value: unknown): string => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text === undefined || text === '' || text === 'null' ? '' : ` -- ${text.length > SNIPPET ? `${text.slice(0, SNIPPET)}...` : text}`;
};

export const httpNode: NodeType = {
  type: 'http',
  kinds: ['step'],
  group: 'read',
  label: 'HTTP request',
  description: 'Call a web address: GET a JSON API or POST to a webhook. The host must be written out in the address; the plan lists it, and a POST, PUT, PATCH or DELETE counts as a write. Secrets are named, never written here.',
  settings: {
    method: {
      kind: 'choice',
      required: true,
      label: 'Method',
      description: 'GET and HEAD only read; POST, PUT, PATCH and DELETE change something on that host.',
      choices: METHODS,
    },
    url: {
      kind: 'template',
      required: true,
      label: 'Address',
      description: 'Starts with http:// or https:// and a host written out in full. Only the path and query may use {{ references }}, e.g. https://api.example.org/items/{{ trigger.id }}.',
    },
    query: {
      kind: 'fields',
      required: false,
      label: 'Query',
      description: 'Name -> value, appended to the address and URL-encoded. Values may use {{ references }}.',
    },
    headers: {
      kind: 'fields',
      required: false,
      label: 'Headers',
      description: 'Name -> value. Not for Authorization: use Authentication, so the secret is never stored in the graph.',
    },
    body: {
      kind: 'template',
      required: false,
      label: 'Body',
      description: 'Not for GET or HEAD. A reference to an object is sent as JSON; text is sent as written.',
    },
    bodyType: {
      kind: 'choice',
      required: false,
      label: 'Body type',
      description: 'json (the default) sends an object as JSON with content-type application/json; text sends the body as text.',
      choices: ['json', 'text'],
    },
    auth: {
      kind: 'choice',
      required: false,
      label: 'Authentication',
      description: 'none (the default), a bearer token, or a secret in a header you name.',
      choices: ['none', 'bearer', 'header'],
    },
    credential: {
      kind: 'text',
      required: false,
      label: 'Credential name',
      description: 'The NAME of the secret, in UPPER CASE (letters, digits, "_"). The value is read from the environment variable EXSECAI_CRED_<NAME> in the data root .env.',
    },
    authHeader: {
      kind: 'text',
      required: false,
      label: 'Auth header',
      description: 'The header that carries the secret when Authentication is "header", e.g. X-API-Key.',
    },
    response: {
      kind: 'choice',
      required: false,
      label: 'Response',
      description: 'auto (the default) parses JSON when the response says it is JSON; json insists on it; text keeps the raw text.',
      choices: ['auto', 'json', 'text'],
    },
    timeoutMs: {
      kind: 'number',
      required: false,
      label: 'Timeout (ms)',
      description: `How long to wait for the whole call. Default ${DEFAULT_TIMEOUT_MS}; from ${MIN_TIMEOUT_MS} to ${MAX_TIMEOUT_MS}.`,
    },
    failOnStatus: {
      kind: 'boolean',
      required: false,
      label: 'Fail on a non-2xx status',
      description: 'Default true: an error status stops the node (so retry and "if it fails" apply). Untick to read the error response yourself.',
    },
  },
  // The address is empty because the canvas asks for it.
  starter: () => ({ kind: 'step', config: { method: 'GET', url: '' } }),
  summary: (node) => {
    const url = node.config?.['url'];
    return `http ${String(node.config?.['method'])} ${literalHostOf(url) ?? String(url)}`;
  },
  validate(node) {
    const problems: string[] = [];
    const at = `node "${node.id}" (type http)`;
    const config = node.config ?? {};
    const method = config['method'];

    const url = config['url'];
    if (typeof url === 'string' && url.trim() !== '') {
      const found = literalHost(url);
      if ('problem' in found) problems.push(`${at} setting "url" ${JSON.stringify(url)}: ${found.problem}`);
    }

    const headers = config['headers'];
    if (isRecord(headers)) {
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() === 'authorization') {
          problems.push(`${at} setting "headers" names "${name}": authorization goes through the auth and credential settings, so the secret is never stored in the graph`);
        }
      }
    }

    const body = config['body'];
    if (isRead(method) && typeof body === 'string' && body.trim() !== '') {
      problems.push(`${at} setting "body" is refused on ${String(method)}: a GET or HEAD request carries no body`);
    }

    const auth = config['auth'] ?? 'none';
    if (auth === 'bearer' || auth === 'header') {
      const credential = config['credential'];
      if (typeof credential !== 'string' || credential.trim() === '') {
        problems.push(`${at} setting "credential" is required when auth is ${String(auth)}: the NAME of the secret`);
      } else if (!CREDENTIAL_NAME_RE.test(credential)) {
        problems.push(`${at} setting "credential" ${JSON.stringify(credential)} must be the secret's NAME in UPPER CASE letters, digits and "_"`);
      }
    }
    if (auth === 'header') {
      const header = config['authHeader'];
      if (typeof header !== 'string' || header.trim() === '') {
        problems.push(`${at} setting "authHeader" is required when auth is header (e.g. X-API-Key)`);
      } else if (!HEADER_NAME.test(header)) {
        problems.push(`${at} setting "authHeader" ${JSON.stringify(header)} is not a header name`);
      }
    }

    const timeout = config['timeoutMs'];
    if (typeof timeout === 'number' && (timeout < MIN_TIMEOUT_MS || timeout > MAX_TIMEOUT_MS)) {
      problems.push(`${at} setting "timeoutMs" must be between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}`);
    }
    return problems;
  },
  actions(node) {
    // A url validation refused names no host, so it derives nothing: the load reports the url itself.
    const host = literalHostOf(node.config?.['url']);
    if (host === null) return [];
    return [isRead(node.config?.['method']) ? `http:${host}` : `http-write:${host}`];
  },
  build(node, _graph, env) {
    const config = node.config ?? {};
    const method = config['method'] as HttpMethod;
    const urlSpec = config['url'] as string;
    const querySpec = config['query'];
    const headersSpec = config['headers'];
    const bodySpec = typeof config['body'] === 'string' && config['body'].trim() !== '' ? config['body'] : undefined;
    const bodyType = (config['bodyType'] as string | undefined) ?? 'json';
    const authKind = (config['auth'] as string | undefined) ?? 'none';
    const response = (config['response'] as 'auto' | 'json' | 'text' | undefined) ?? 'auto';
    const timeoutMs = (config['timeoutMs'] as number | undefined) ?? DEFAULT_TIMEOUT_MS;
    const failOnStatus = config['failOnStatus'] !== false;
    const host = literalHostOf(urlSpec) as string;
    const what = `http "${node.id}"`;

    const auth: HttpAuth | undefined = authKind === 'none'
      ? undefined
      : {
        kind: authKind as 'bearer' | 'header',
        credential: config['credential'] as string,
        ...(authKind === 'header' ? { header: config['authHeader'] as string } : {}),
      };

    const text = (value: unknown, where: string): string => {
      if (typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'boolean') return String(value);
      throw new Error(`${what}: ${where} resolved to ${value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value}, which is not text, a number or true/false`);
    };

    return async (ctx) => {
      const scope = await scopeWith(ctx, env, urlSpec, querySpec, headersSpec, bodySpec);

      const resolvedUrl = resolveTemplate(urlSpec, scope);
      if (typeof resolvedUrl !== 'string') throw new Error(`${what}: the address resolved to ${typeof resolvedUrl}, not text`);
      let target: URL;
      try {
        target = new URL(resolvedUrl);
      } catch {
        throw new Error(`${what}: the address resolved to ${JSON.stringify(resolvedUrl)}, which is not a web address`);
      }
      // A reference in the path cannot move the host at load, and this proves it at run time too.
      if (target.host !== host) {
        throw new Error(`${what}: the address resolved to host "${target.host}", but the node's host is "${host}"`);
      }
      if (isRecord(querySpec)) {
        for (const [name, value] of Object.entries(resolveValue(querySpec, scope) as Record<string, unknown>)) {
          for (const one of Array.isArray(value) ? value : [value]) target.searchParams.append(name, text(one, `query "${name}"`));
        }
      }

      const headers: Record<string, string> = {};
      if (isRecord(headersSpec)) {
        for (const [name, value] of Object.entries(resolveValue(headersSpec, scope) as Record<string, unknown>)) {
          headers[name] = text(value, `header "${name}"`);
        }
      }

      let body: string | undefined;
      if (bodySpec !== undefined) {
        const value = resolveTemplate(bodySpec, scope);
        if (bodyType === 'text') {
          if (typeof value !== 'string') throw new Error(`${what}: the body resolved to ${value === null ? 'null' : typeof value}, but bodyType is text; use json for an object`);
          body = value;
        } else {
          body = typeof value === 'string' ? value : JSON.stringify(value);
          if (body === undefined) throw new Error(`${what}: the body resolved to nothing`);
          if (!Object.keys(headers).some((n) => n.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
        }
      }

      const result = await env.caps.http.request({
        method,
        url: target.href,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(body !== undefined ? { body } : {}),
        timeoutMs,
        ...(auth !== undefined ? { auth } : {}),
        response,
      });
      // `ok` is null for a preview's captured write, which must pass.
      if (failOnStatus && result.ok === false) {
        throw new Error(`${what}: ${method} ${host} answered ${result.status}${clip(result.body)}`);
      }
      return result;
    };
  },
};
