#!/usr/bin/env node
/**
 * exsecai -- the command-line face of the capability registry
 * (scripts/dashboard/server/lib/capabilities/). A thin client of the RUNNING dashboard's
 * /api/capabilities routes, exactly as the chat tools are (capabilities/tools.js): every
 * rule -- validation, risk tiers, confirmation, expiry -- lives in the registry, and this
 * file keeps no copy of any of it. The one thing done here is turning `key=value` text
 * into typed params, using the schema `list` returns.
 *
 * Data goes to stdout (`--json` for the server's body unchanged), diagnostics to stderr,
 * and the exit code is the verdict (EXIT below). A `spend` action never runs from invoke:
 * it prints a pending card and exits PENDING; `exsecai confirm <card>` runs it.
 */
import { pathToFileURL } from 'url';
import { withLocalAuth } from './core/local-token.js';

export const EXIT = Object.freeze({ OK: 0, REJECTED: 1, USAGE: 2, UNREACHABLE: 3, PENDING: 4 });

const USAGE = `usage: exsecai list [--json]
       exsecai <capability> <action> [key=value ...] [--params '<json object>'] [--json]
       exsecai card|confirm|cancel <card id> [--json]
options: --url <base>   dashboard address (default: $EXSECAI_URL, else http://127.0.0.1:3001)
         --json         print the server's JSON body instead of text
exit:    0 ok, 1 rejected or failed, 2 usage, 3 dashboard unreachable, 4 waiting for confirm
`;

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = { json: false, url: null, params: null, help: false, positional: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--url' || arg === '--params') {
      if (i + 1 >= argv.length) throw new UsageError(`${arg} needs a value`);
      opts[arg.slice(2)] = argv[++i];
    } else if (arg.startsWith('--')) throw new UsageError(`unknown option ${arg}`);
    else opts.positional.push(arg);
  }
  return opts;
}

/** `key=value` strings to typed params, by the action's declared property types. */
function coerceParams(pairs, schema, where) {
  const props = schema?.properties || {};
  const out = {};
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new UsageError(`expected key=value, got ${JSON.stringify(pair)}`);
    const key = pair.slice(0, eq);
    const raw = pair.slice(eq + 1);
    const type = props[key]?.type;
    if (type === 'number' || type === 'integer') {
      const n = Number(raw);
      if (raw.trim() === '' || Number.isNaN(n)) throw new UsageError(`${where} ${key}: expected a number, got ${JSON.stringify(raw)}`);
      out[key] = n;
    } else if (type === 'boolean') {
      if (raw !== 'true' && raw !== 'false') throw new UsageError(`${where} ${key}: expected true or false, got ${JSON.stringify(raw)}`);
      out[key] = raw === 'true';
    } else if (type === 'array') {
      out[key] = raw === '' ? [] : raw.split(',');
    } else {
      // A string, or a key the schema does not declare -- the registry rejects the latter.
      out[key] = raw;
    }
  }
  return out;
}

/** One request. Returns { status, body }; an unreachable dashboard throws `reachable: false`. */
async function request(fetchFn, base, method, urlPath, body) {
  const url = `${base}${urlPath}`;
  let res;
  try {
    res = await fetchFn(url, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw Object.assign(new Error(`cannot reach the dashboard at ${url}: ${err.cause?.code || err.message}`), { reachable: false });
  }
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { error: text.slice(0, 500) };
  }
  return { status: res.status, body: parsed };
}

function cardLine(card) {
  const line = `card ${card.id} (${card.kind}, ${card.state})`;
  return card.kind === 'confirm' && card.state === 'pending'
    ? `${line} -- run it with: exsecai confirm ${card.id}\n`
    : `${line}\n`;
}

/** Verdict for a 2xx body: a pending card means nothing ran; a failed card means it failed. */
function verdict(body) {
  const card = body?.card || (body?.kind ? body : null);
  if (card?.state === 'pending') return EXIT.PENDING;
  if (card?.state === 'failed') return EXIT.REJECTED;
  return EXIT.OK;
}

/**
 * @param {string[]} argv - arguments after the script name
 * @param {{ stdout: {write: Function}, stderr: {write: Function}, env: object }} io
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, { stdout, stderr, env }) {
  let opts;
  try {
    opts = parseArgs(argv);
    if (opts.help) {
      stdout.write(USAGE);
      return EXIT.OK;
    }
    const base = (opts.url || env.EXSECAI_URL || `http://127.0.0.1:${env.PORT || 3001}`).replace(/\/+$/, '');
    const [cmd, arg, ...rest] = opts.positional;
    // Loopback calls carry the data root's local token past DASHBOARD_PASS (core/local-token.js).
    const authFetch = withLocalAuth(fetch, { env });
    if (!cmd) throw new UsageError('missing command');

    let res;
    if (cmd === 'list') {
      if (arg !== undefined) throw new UsageError('list takes no arguments');
      res = await request(authFetch, base, 'GET', '/api/capabilities');
      if (res.status < 300 && !opts.json) {
        for (const cap of res.body.capabilities) {
          for (const a of cap.actions) stdout.write(`${cap.id} ${a.name} (${a.risk}): ${a.summary}\n`);
        }
        return EXIT.OK;
      }
    } else if (cmd === 'card' || cmd === 'confirm' || cmd === 'cancel') {
      if (!arg || rest.length) throw new UsageError(`${cmd} takes exactly one card id`);
      const id = encodeURIComponent(arg);
      res = cmd === 'card'
        ? await request(authFetch, base, 'GET', `/api/capabilities/cards/${id}`)
        : await request(authFetch, base, 'POST', `/api/capabilities/cards/${id}/${cmd}`, {});
    } else {
      if (!arg) throw new UsageError(`missing action for capability ${JSON.stringify(cmd)}`);
      let params = {};
      if (opts.params !== null) {
        try {
          params = JSON.parse(opts.params);
        } catch (err) {
          throw new UsageError(`--params is not valid JSON: ${err.message}`);
        }
        if (params === null || typeof params !== 'object' || Array.isArray(params)) throw new UsageError('--params must be a JSON object');
      }
      if (rest.length) {
        const listed = await request(authFetch, base, 'GET', '/api/capabilities');
        if (listed.status >= 300) {
          stderr.write(`exsecai: rejected (${listed.status}): ${listed.body?.error || 'unknown error'}\n`);
          return EXIT.REJECTED;
        }
        const schema = listed.body.capabilities.find((c) => c.id === cmd)?.actions.find((a) => a.name === arg)?.params;
        params = { ...params, ...coerceParams(rest, schema, `${cmd} ${arg}`) };
      }
      res = await request(authFetch, base, 'POST', '/api/capabilities/invoke', { capability: cmd, action: arg, params, origin: 'cli' });
    }

    if (res.status >= 300) {
      stderr.write(`exsecai: rejected (${res.status}): ${res.body?.error || 'unknown error'}\n`);
      return EXIT.REJECTED;
    }
    const code = verdict(res.body);
    if (opts.json) {
      stdout.write(`${JSON.stringify(res.body, null, 2)}\n`);
    } else {
      const card = res.body?.card || (res.body?.kind ? res.body : null);
      if (res.body?.text && code !== EXIT.REJECTED) stdout.write(`${res.body.text}\n`);
      if (card) stdout.write(cardLine(card));
    }
    if (code === EXIT.REJECTED) stderr.write(`exsecai: failed: ${res.body?.text || res.body?.card?.error || 'card failed'}\n`);
    return code;
  } catch (err) {
    if (err instanceof UsageError) {
      stderr.write(`exsecai: ${err.message}\n${USAGE}`);
      return EXIT.USAGE;
    }
    if (err.reachable === false) {
      stderr.write(`exsecai: ${err.message}\n`);
      return EXIT.UNREACHABLE;
    }
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr, env: process.env })
    .then((code) => { process.exitCode = code; });
}
