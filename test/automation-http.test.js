/**
 * The `http` node and the `http` / `http-write` capability, end to end against a LOCAL
 * server started inside each test (node:http on port 0, closed in teardown). Nothing here
 * reaches the network.
 *
 * Spec: docs/plans/2026-09-29-n8n-parity-nodes.md section 2. What is proved, by
 * "Done when" line:
 *
 *   GET parses JSON, POST sends JSON, bearer and header auth send the secret
 *   the secret is in no output, run record, node-outputs file or preview journal
 *   a missing `uses` entry refuses the call naming http:<host> / http-write:<host>
 *   a templated host, an authorization header, a body on GET are refused at LOAD
 *   non-2xx throws by default; cross-host redirect, timeout and >5 MB throw
 *   preview performs the GET and captures the POST; the plan lists both
 *
 * The credential is a SENTINEL string, so "the secret appears nowhere" is a grep and
 * not a hope.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAutomationCapabilities } from '../scripts/supervisor/automation-capabilities.js';
import { loadAutomation } from '../scripts/supervisor/automation-module.js';
import { createNodeEnv } from '../scripts/supervisor/automation-node-env.js';
import { buildPlan, planningCapabilities, renderPlan } from '../scripts/supervisor/automation-plan.js';
import { createPreviewCapabilities, renderPreview, writePreviewJournal } from '../scripts/supervisor/automation-preview.js';
import { declaredActions, defineAutomation, malformedAction } from '../scripts/automation/src/graph/define.ts';
import { execute } from '../scripts/automation/src/run/execute.ts';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'sk-SENTINEL-9f3a7c1e-do-not-leak';
const CRED = 'HTTPTEST_KEY';
const ENV_VAR = `EXSECAI_CRED_${CRED}`;

const event = (id = 'e-1', payload = { type: 'manual' }) => ({ id, at: '2026-09-29T12:00:00.000Z', payload });

// ---- the local server -------------------------------------------------------------

async function startServer(t) {
  const hits = [];
  let flaky = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      hits.push({ method: req.method, url: req.url, headers: req.headers, body });
      const u = new URL(req.url, 'http://x');
      const json = (status, value, headers = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(value));
      };
      const port = server.address().port;
      switch (u.pathname) {
        case '/json':
          return json(200, { ok: true, n: 1 });
        case '/text':
          res.writeHead(200, { 'content-type': 'text/plain' });
          return res.end('plain words');
        case '/echo':
          return json(200, {
            method: req.method,
            contentType: req.headers['content-type'] ?? null,
            query: Object.fromEntries(u.searchParams),
            body,
          });
        case '/headers':
          // Echoes what it was sent, INCLUDING the credential: the host must scrub it.
          return json(Number(u.searchParams.get('status') ?? 200), { headers: req.headers });
        case '/status/404':
          return json(404, { error: 'nope' });
        case '/status/500':
          return json(500, { error: 'boom' });
        case '/redirect-same':
          res.writeHead(302, { location: '/json' });
          return res.end();
        case '/redirect-other':
          res.writeHead(302, { location: `http://localhost:${port}/json` });
          return res.end();
        case '/redirect-loop':
          res.writeHead(302, { location: '/redirect-loop' });
          return res.end();
        case '/flaky':
          flaky += 1;
          return flaky === 1 ? json(500, { error: 'first try fails' }) : json(200, { attempt: flaky });
        case '/hang':
          return undefined; // never answers
        case '/big':
          res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(6 * 1024 * 1024) });
          return res.end(Buffer.alloc(6 * 1024 * 1024, 97));
        case '/big-chunked':
          // No content-length: the cap has to hold while streaming, not only from a header.
          res.writeHead(200, { 'content-type': 'text/plain' });
          for (let i = 0; i < 6; i += 1) res.write(Buffer.alloc(1024 * 1024, 97));
          return res.end();
        default:
          return json(404, { error: 'no route', path: u.pathname });
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  }));
  const port = server.address().port;
  return { port, host: `127.0.0.1:${port}`, base: `http://127.0.0.1:${port}`, hits };
}

function withCredential(t, value = SECRET) {
  process.env[ENV_VAR] = value;
  t.after(() => { delete process.env[ENV_VAR]; });
}

// ---- graph and capability helpers -------------------------------------------------

const httpNode = (id, config, extra = {}) => ({ id, kind: 'step', type: 'http', label: id, config, ...extra });
const get = (id, url, extra = {}, config = {}) => httpNode(id, { method: 'GET', url, ...config }, extra);

function seed(t, nodes, { edges, uses = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-http-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  const dir = path.join(root, 'AUTOMATIONS', 'demo');
  fs.mkdirSync(dir, { recursive: true });
  const ids = nodes.map((n) => n.id);
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify({
    id: 'demo',
    label: 'Demo',
    uses,
    nodes: [{ id: 'wake', kind: 'trigger' }, ...nodes],
    edges: edges ?? [{ from: 'wake', to: ids[0] }, ...ids.slice(1).map((id, i) => ({ from: ids[i], to: id }))],
  }), 'utf8');
  return { root, dir };
}

const nodeEnv = () => createNodeEnv({ runDir: 'AUTOMATIONS/demo/runs/r1/work' }).nodeEnv;

/** Load through the REAL loader with the REAL capabilities; only the network is (locally) real too. */
async function loadLive(t, nodes, options) {
  const { root, dir } = seed(t, nodes, options);
  const stableDir = path.join(root, 'stable');
  fs.mkdirSync(stableDir, { recursive: true });
  const makeCaps = (definition) => createAutomationCapabilities({
    codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir,
    account: null, declared: declaredActions(definition), automationId: definition.id,
  });
  const loaded = await loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, name: 'demo', makeCaps, nodeEnv: nodeEnv() });
  return { root, dir, ...loaded };
}

async function runLive(t, nodes, options = {}) {
  const flow = await loadLive(t, nodes, options);
  const recordDir = path.join(flow.root, 'record');
  fs.mkdirSync(recordDir, { recursive: true });
  const result = await execute(flow.workflow, flow.bodies, event(), 'r-1', { recordDir });
  return { ...flow, result, recordDir };
}

const capsFor = (t, declared) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-http-caps-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return createAutomationCapabilities({
    codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir: path.join(root, 'stable'),
    account: null, declared: new Set(declared), automationId: 'demo',
  });
};

const allFilesText = (dir) => fs.readdirSync(dir, { recursive: true })
  .map((f) => path.join(dir, f))
  .filter((f) => fs.statSync(f).isFile())
  .map((f) => fs.readFileSync(f, 'utf8'))
  .join('\n');

const loadFails = async (t, nodes, pattern, options) => {
  await assert.rejects(loadLive(t, nodes, options), pattern);
};

// ---- GET and POST ------------------------------------------------------------------

test('GET against a local server returns parsed JSON in { status, ok, url, contentType, body } and nothing else', async (t) => {
  const s = await startServer(t);
  const { result } = await runLive(t, [get('call', `${s.base}/json`)]);
  assert.equal(result.outcomes.call, 'ok');
  const out = result.outputs.call;
  assert.deepEqual(Object.keys(out).sort(), ['body', 'contentType', 'ok', 'status', 'url']);
  assert.equal(out.status, 200);
  assert.equal(out.ok, true);
  assert.deepEqual(out.body, { ok: true, n: 1 });
  assert.match(out.contentType, /application\/json/);
  assert.equal(out.url, `${s.base}/json`);
  assert.equal(s.hits.length, 1);
});

test('response text and json modes: auto keeps text/plain as text, json mode parses, a bad json body throws', async (t) => {
  const s = await startServer(t);
  const auto = await runLive(t, [get('call', `${s.base}/text`)]);
  assert.equal(auto.result.outputs.call.body, 'plain words');
  const asText = await runLive(t, [get('call', `${s.base}/json`, {}, { response: 'text' })]);
  assert.equal(asText.result.outputs.call.body, '{"ok":true,"n":1}');
  const asJson = await runLive(t, [get('call', `${s.base}/json`, {}, { response: 'json' })]);
  assert.deepEqual(asJson.result.outputs.call.body, { ok: true, n: 1 });
  await assert.rejects(runLive(t, [get('call', `${s.base}/text`, {}, { response: 'json' })]), /not valid JSON/);
});

test('HEAD is a read: it answers with a status and a null body', async (t) => {
  const s = await startServer(t);
  const { result, definition } = await runLive(t, [httpNode('probe', { method: 'HEAD', url: `${s.base}/json` })]);
  assert.equal(result.outputs.probe.status, 200);
  assert.equal(result.outputs.probe.body, null);
  assert.ok(definition.uses.includes(`http:${s.host}`), definition.uses.join(', '));
});

test('query values are resolved and URL-encoded, and headers reach the server', async (t) => {
  const s = await startServer(t);
  const { result } = await runLive(t, [
    get('call', `${s.base}/echo`, {}, {
      query: { q: 'a b&c', who: '{{ trigger.type }}' },
      headers: { 'X-Trace': 'abc-123' },
    }),
  ]);
  assert.deepEqual(result.outputs.call.body.query, { q: 'a b&c', who: 'manual' });
  assert.match(s.hits[0].url, /q=a\+b%26c/);
  assert.equal(s.hits[0].headers['x-trace'], 'abc-123');
});

test('POST sends a JSON body: a reference to an object is encoded with content-type application/json', async (t) => {
  const s = await startServer(t);
  const { result, definition } = await runLive(t, [
    { id: 'prep', kind: 'step', type: 'set', config: { fields: { name: 'Ann', kind: '{{ trigger.type }}' } } },
    httpNode('post', { method: 'POST', url: `${s.base}/echo`, body: '{{ prep }}' }),
  ]);
  const out = result.outputs.post;
  assert.equal(out.body.method, 'POST');
  assert.match(out.body.contentType, /^application\/json/);
  assert.deepEqual(JSON.parse(out.body.body), { name: 'Ann', kind: 'manual' });
  assert.ok(definition.uses.includes(`http-write:${s.host}`), definition.uses.join(', '));
  assert.ok(!definition.uses.includes(`http:${s.host}`), 'a write does not imply the read');
});

test('POST with a literal JSON string sends it as is, and bodyType text sends text/plain-style bodies untouched', async (t) => {
  const s = await startServer(t);
  const asJson = await runLive(t, [httpNode('post', { method: 'PUT', url: `${s.base}/echo`, body: '{"a":1}' })]);
  assert.equal(asJson.result.outputs.post.body.method, 'PUT');
  assert.equal(asJson.result.outputs.post.body.body, '{"a":1}');
  assert.match(asJson.result.outputs.post.body.contentType, /^application\/json/);

  const asText = await runLive(t, [httpNode('post', { method: 'PATCH', url: `${s.base}/echo`, body: 'hello {{ trigger.type }}', bodyType: 'text' })]);
  assert.equal(asText.result.outputs.post.body.body, 'hello manual');
  assert.doesNotMatch(asText.result.outputs.post.body.contentType ?? '', /json/);
});

// ---- auth and redaction ---------------------------------------------------------------

test('bearer auth sends Authorization: Bearer <secret>; header auth sends the named header', async (t) => {
  withCredential(t);
  const s = await startServer(t);
  await runLive(t, [get('bearer', `${s.base}/json`, {}, { auth: 'bearer', credential: CRED })]);
  assert.equal(s.hits[0].headers['authorization'], `Bearer ${SECRET}`);
  await runLive(t, [get('keyed', `${s.base}/json`, {}, { auth: 'header', credential: CRED, authHeader: 'X-API-Key' })]);
  assert.equal(s.hits[1].headers['x-api-key'], SECRET);
  assert.equal(s.hits[1].headers['authorization'], undefined);
});

test('REDACTION: a server that echoes the credential back cannot put it in the output, an error, the run record or node-outputs.json', async (t) => {
  withCredential(t);
  const s = await startServer(t);

  const { result, recordDir } = await runLive(t, [get('call', `${s.base}/headers`, {}, { auth: 'bearer', credential: CRED })]);
  assert.match(s.hits[0].headers['authorization'], new RegExp(SECRET), 'the server DID receive it (the test is capable of failing)');
  assert.equal(result.outputs.call.body.headers.authorization, 'Bearer [redacted]');
  assert.ok(fs.existsSync(path.join(recordDir, 'run-record.json')));
  assert.ok(fs.existsSync(path.join(recordDir, 'node-outputs.json')));
  const artifacts = allFilesText(recordDir);
  assert.ok(artifacts.length > 0);
  assert.ok(!artifacts.includes(SECRET), 'run-record.json / node-outputs.json must not hold the secret');
  assert.ok(!JSON.stringify(result).includes(SECRET), 'the in-memory result must not hold the secret');
  assert.ok(!JSON.stringify(result.outputs.call).includes('headers":{"authorization":"Bearer sk'), 'no partial value either');

  // The failure path carries a body snippet into its message: scrubbed too.
  const failing = await runLive(t, [get('call', `${s.base}/headers?status=500`, { canFail: true }, { auth: 'header', credential: CRED, authHeader: 'X-API-Key' }),
    { id: 'after', kind: 'step', type: 'set', config: { fields: { v: '1' } } }], {
    edges: [{ from: 'wake', to: 'call' }, { from: 'call', to: 'after', kind: 'error' }],
  });
  assert.equal(failing.result.outcomes.call, 'failed');
  const failedText = allFilesText(failing.recordDir) + JSON.stringify(failing.result.routedFailures);
  assert.ok(!failedText.includes(SECRET), 'the routed failure message and its artifacts must not hold the secret');
});

test('the request headers are never part of the node output, even non-secret ones', async (t) => {
  const s = await startServer(t);
  const { result } = await runLive(t, [get('call', `${s.base}/json`, {}, { headers: { 'X-Trace': 'visible-only-to-server' } })]);
  assert.ok(!JSON.stringify(result.outputs.call).includes('visible-only-to-server'));
});

test('a missing credential variable throws naming the VARIABLE, before any request is made', async (t) => {
  delete process.env.EXSECAI_CRED_NOPE_NOT_SET;
  const s = await startServer(t);
  await assert.rejects(
    runLive(t, [get('call', `${s.base}/json`, {}, { auth: 'bearer', credential: 'NOPE_NOT_SET' })]),
    (e) => e.message.includes('EXSECAI_CRED_NOPE_NOT_SET'),
  );
  assert.equal(s.hits.length, 0);
});

test('a credential that cannot be a header value is refused naming the variable, never echoing the value', async (t) => {
  withCredential(t, `${SECRET}\r\nX-Injected: 1`);
  const s = await startServer(t);
  await assert.rejects(
    runLive(t, [get('call', `${s.base}/json`, {}, { auth: 'bearer', credential: CRED })]),
    (e) => e.message.includes(ENV_VAR) && !e.message.includes('SENTINEL'),
  );
  assert.equal(s.hits.length, 0);
});

// ---- uses: the permission ----------------------------------------------------------------

test('the host refuses a call whose host or method class is not declared, naming http:<host> / http-write:<host>', async (t) => {
  const s = await startServer(t);
  const none = capsFor(t, []);
  await assert.rejects(
    none.http.request({ method: 'GET', url: `${s.base}/json` }),
    new RegExp(`performed "http:${s.host.replace(/[.]/g, '\\.')}", which it does not declare`),
  );
  const readOnly = capsFor(t, [`http:${s.host}`]);
  await assert.rejects(
    readOnly.http.request({ method: 'POST', url: `${s.base}/echo`, body: '{}' }),
    new RegExp(`performed "http-write:${s.host.replace(/[.]/g, '\\.')}", which it does not declare`),
  );
  const writeOnly = capsFor(t, [`http-write:${s.host}`]);
  await assert.rejects(writeOnly.http.request({ method: 'GET', url: `${s.base}/json` }), /performed "http:127/);
  const otherHost = capsFor(t, ['http:api.example.org']);
  await assert.rejects(otherHost.http.request({ method: 'GET', url: `${s.base}/json` }), /performed "http:127/);
  assert.equal(s.hits.length, 0, 'nothing reached the server for any refusal');

  const both = capsFor(t, [`http:${s.host}`, `http-write:${s.host}`]);
  assert.equal((await both.http.request({ method: 'GET', url: `${s.base}/json` })).status, 200);
  assert.equal((await both.http.request({ method: 'POST', url: `${s.base}/echo`, body: '{}' })).status, 200);
});

test('the host also refuses an authorization header passed by hand, and an unknown method', async (t) => {
  const s = await startServer(t);
  const caps = capsFor(t, [`http:${s.host}`, `http-write:${s.host}`]);
  await assert.rejects(caps.http.request({ method: 'GET', url: `${s.base}/json`, headers: { Authorization: 'Bearer x' } }), /authorization/i);
  await assert.rejects(caps.http.request({ method: 'TRACE', url: `${s.base}/json` }), /method/i);
  assert.equal(s.hits.length, 0);
});

// ---- load refusals -------------------------------------------------------------------------

test('LOAD refuses a templated host, in every position before the path starts', async (t) => {
  for (const url of [
    'https://{{ trigger.host }}/x',
    'https://api.example.org{{ trigger.path }}',
    'https://api.{{ trigger.domain }}/x',
    '{{ trigger.url }}',
    'https://api.example.org:{{ trigger.port }}/x',
  ]) {
    await loadFails(t, [get('call', url)], /host must be written out literally|http.*literal/i);
  }
});

test('LOAD accepts a reference in the path and query of a literal host', async (t) => {
  const { definition } = await loadLive(t, [get('call', 'https://api.example.org/items/{{ trigger.id }}?k={{ trigger.k }}')]);
  assert.ok(definition.uses.includes('http:api.example.org'), definition.uses.join(', '));
});

test('LOAD refuses a bad scheme, userinfo in the url, and an unusable host', async (t) => {
  await loadFails(t, [get('call', 'ftp://example.org/x')], /http:\/\/ or https:\/\//);
  await loadFails(t, [get('call', 'https://user:pw@example.org/x')], /user name or password/);
  await loadFails(t, [get('call', 'https:///x')], /host/);
  await loadFails(t, [get('call', 'https://exa mple.org/x')], /host/);
});

test('LOAD refuses an authorization header in any case, and points at auth', async (t) => {
  for (const name of ['authorization', 'Authorization', 'AuThOrIzAtIoN']) {
    await loadFails(t, [get('call', 'https://example.org/x', {}, { headers: { [name]: 'Bearer x' } })], /auth.*credential|credential/i);
  }
  // Other header names, including ones with hyphens, are fine.
  const { definition } = await loadLive(t, [get('call', 'https://example.org/x', {}, { headers: { 'X-API-Key': 'k', accept: 'application/json' } })]);
  assert.ok(definition.uses.includes('http:example.org'));
});

test('LOAD refuses a body on GET and HEAD, and allows one on POST', async (t) => {
  for (const method of ['GET', 'HEAD']) {
    await loadFails(t, [httpNode('call', { method, url: 'https://example.org/x', body: '{}' })], /body.*GET|GET.*body|no body/i);
  }
  await loadLive(t, [httpNode('call', { method: 'POST', url: 'https://example.org/x', body: '{}' })]);
});

test('LOAD refuses auth without its credential settings, and a credential name that is not UPPER_SNAKE', async (t) => {
  await loadFails(t, [get('call', 'https://example.org/x', {}, { auth: 'bearer' })], /"credential" is required/);
  await loadFails(t, [get('call', 'https://example.org/x', {}, { auth: 'header', credential: CRED })], /"authHeader" is required/);
  await loadFails(t, [get('call', 'https://example.org/x', {}, { auth: 'bearer', credential: 'my-key' })], /credential.*upper/i);
  await loadFails(t, [get('call', 'https://example.org/x', {}, { auth: 'header', credential: CRED, authHeader: 'bad header' })], /authHeader/);
  await loadLive(t, [get('call', 'https://example.org/x', {}, { auth: 'header', credential: CRED, authHeader: 'X-API-Key' })]);
});

test('LOAD refuses an unknown method, an out-of-range timeout and an unknown setting', async (t) => {
  await loadFails(t, [httpNode('call', { method: 'TRACE', url: 'https://example.org/x' })], /must be one of GET, POST, PUT, PATCH, DELETE, HEAD/);
  for (const timeoutMs of [999, 120001, 0, -5]) {
    await loadFails(t, [get('call', 'https://example.org/x', {}, { timeoutMs })], /timeoutMs.*1000.*120000/);
  }
  await loadFails(t, [get('call', 'https://example.org/x', {}, { cookies: 'x' })], /unknown setting "cookies"/);
});

// ---- status, redirects, timeout, size ---------------------------------------------------------

test('a non-2xx status THROWS by default, naming the status and host', async (t) => {
  const s = await startServer(t);
  await assert.rejects(
    runLive(t, [get('call', `${s.base}/status/404`)]),
    (e) => e.message.includes('404') && e.message.includes(s.host),
  );
});

test('failOnStatus false returns the non-2xx response instead of throwing', async (t) => {
  const s = await startServer(t);
  const { result } = await runLive(t, [get('call', `${s.base}/status/404`, {}, { failOnStatus: false })]);
  assert.equal(result.outputs.call.status, 404);
  assert.equal(result.outputs.call.ok, false);
  assert.deepEqual(result.outputs.call.body, { error: 'nope' });
});

test('a failing status is what retry retries: a flaky endpoint succeeds on the second try', async (t) => {
  const s = await startServer(t);
  const { result } = await runLive(t, [get('call', `${s.base}/flaky`, { retry: { max: 2, waitMs: 0 } })]);
  assert.equal(result.outcomes.call, 'ok');
  assert.equal(result.outputs.call.body.attempt, 2);
  assert.equal(s.hits.length, 2);
});

test('a failing status is what canFail routes: the error edge is taken', async (t) => {
  const s = await startServer(t);
  const { result } = await runLive(
    t,
    [get('call', `${s.base}/status/500`, { canFail: true }), { id: 'recover', kind: 'step', type: 'set', config: { fields: { v: '1' } } }],
    { edges: [{ from: 'wake', to: 'call' }, { from: 'call', to: 'recover', kind: 'error' }] },
  );
  assert.equal(result.outcomes.recover, 'ok');
  assert.match(result.routedFailures.call, /500/);
});

test('a redirect within the SAME host is followed', async (t) => {
  const s = await startServer(t);
  const { result } = await runLive(t, [get('call', `${s.base}/redirect-same`)]);
  assert.deepEqual(result.outputs.call.body, { ok: true, n: 1 });
  assert.equal(result.outputs.call.url, `${s.base}/json`, 'reports the final address');
});

test('a redirect to ANOTHER host throws naming both hosts, and the other host is never contacted', async (t) => {
  withCredential(t);
  const s = await startServer(t);
  await assert.rejects(
    runLive(t, [get('call', `${s.base}/redirect-other`, {}, { auth: 'bearer', credential: CRED })]),
    (e) => e.message.includes(s.host) && e.message.includes(`localhost:${s.port}`) && !e.message.includes(SECRET),
  );
  assert.equal(s.hits.length, 1, 'only the first request was made; the redirect target got nothing, least of all the credential');
});

test('a redirect loop stops after 5 redirects', async (t) => {
  const s = await startServer(t);
  await assert.rejects(runLive(t, [get('call', `${s.base}/redirect-loop`)]), /more than 5 redirects/);
  assert.equal(s.hits.length, 6);
});

test('a request that outlives timeoutMs throws', async (t) => {
  const s = await startServer(t);
  const caps = capsFor(t, [`http:${s.host}`]);
  await assert.rejects(caps.http.request({ method: 'GET', url: `${s.base}/hang`, timeoutMs: 150 }), /timed out after 150ms/);
});

test('a response over 5 MB throws, whether announced by content-length or discovered while streaming', async (t) => {
  const s = await startServer(t);
  const caps = capsFor(t, [`http:${s.host}`]);
  await assert.rejects(caps.http.request({ method: 'GET', url: `${s.base}/big` }), /5 MB/);
  await assert.rejects(caps.http.request({ method: 'GET', url: `${s.base}/big-chunked` }), /5 MB/);
});

// ---- preview ---------------------------------------------------------------------------------------

async function loadPreview(t, nodes, options) {
  const { root } = seed(t, nodes, options);
  let journal;
  const makeCaps = (definition) => {
    const built = createPreviewCapabilities({
      codeRoot: CODE_ROOT, account: null, declared: declaredActions(definition), automationId: definition.id, dataRoot: root,
    });
    journal = built.journal;
    return built.caps;
  };
  const loaded = await loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, name: 'demo', makeCaps, nodeEnv: nodeEnv() });
  return { root, ...loaded, journal: () => journal };
}

test('PREVIEW performs the GET for real and CAPTURES the POST with the marked synthetic result', async (t) => {
  const s = await startServer(t);
  const flow = await loadPreview(t, [
    get('read', `${s.base}/json`),
    httpNode('write', { method: 'POST', url: `${s.base}/echo`, body: '{"a":1}' }),
  ]);
  const recordDir = path.join(flow.root, 'preview-record');
  fs.mkdirSync(recordDir, { recursive: true });
  const result = await execute(flow.workflow, flow.bodies, event('preview:1'), 'p-1', { recordDir });

  assert.deepEqual(result.outputs.read.body, { ok: true, n: 1 });
  assert.equal(s.hits.filter((h) => h.method === 'GET').length, 1, 'the GET really happened');
  assert.equal(s.hits.filter((h) => h.method === 'POST').length, 0, 'the POST never left the machine');
  assert.deepEqual(result.outputs.write, { preview: true, captured: `http POST ${s.host}`, status: null, ok: null, body: null });

  const journal = flow.journal();
  assert.equal(journal.httpWrites.length, 1);
  assert.equal(journal.httpWrites[0].method, 'POST');
  assert.equal(journal.httpWrites[0].host, s.host);
  assert.equal(journal.reads.length, 1);
  assert.match(journal.reads[0].command, /^http GET/);

  const text = renderPreview({
    definition: flow.definition, run: result, journal, event: event('preview:1'), nodeOrder: ['read', 'write'], ms: 5,
  });
  assert.match(text, new RegExp(`http GET .*${s.host.replace(/[.]/g, '\\.')}.*real`));
  assert.match(text, new RegExp(`would call {2}http POST ${s.host.replace(/[.]/g, '\\.')}`));
  assert.match(text, /WRITES CAPTURED {3}1 /);
});

test('PREVIEW: the secret is in no journal, record, node-outputs file or rendering, even when the server echoes it', async (t) => {
  withCredential(t);
  const s = await startServer(t);
  const flow = await loadPreview(t, [
    get('read', `${s.base}/headers`, {}, { auth: 'bearer', credential: CRED }),
    httpNode('write', { method: 'POST', url: `${s.base}/echo`, body: '{"a":1}', auth: 'header', credential: CRED, authHeader: 'X-API-Key' }),
  ]);
  const recordDir = path.join(flow.root, 'preview-record');
  fs.mkdirSync(recordDir, { recursive: true });
  const result = await execute(flow.workflow, flow.bodies, event('preview:1'), 'p-1', { recordDir });
  writePreviewJournal(recordDir, 'p-1', flow.journal());
  assert.ok(fs.existsSync(path.join(recordDir, 'journal.json')));
  assert.match(s.hits[0].headers['authorization'], new RegExp(SECRET), 'the GET did carry it (the test can fail)');
  const text = renderPreview({
    definition: flow.definition, run: result, journal: flow.journal(), event: event('preview:1'), nodeOrder: ['read', 'write'], ms: 5,
  });
  const everything = `${allFilesText(recordDir)}\n${JSON.stringify(flow.journal())}\n${text}\n${JSON.stringify(result)}`;
  assert.ok(!everything.includes(SECRET));
});

test('PREVIEW still enforces uses: an undeclared host is refused, not captured', async (t) => {
  const s = await startServer(t);
  const { root } = seed(t, [get('read', `${s.base}/json`)]);
  const { caps, journal } = createPreviewCapabilities({
    codeRoot: CODE_ROOT, account: null, declared: new Set(), automationId: 'demo', dataRoot: root,
  });
  await assert.rejects(caps.http.request({ method: 'GET', url: `${s.base}/json` }), /performed "http:127/);
  await assert.rejects(caps.http.request({ method: 'POST', url: `${s.base}/echo`, body: '{}' }), /performed "http-write:127/);
  assert.deepEqual(journal.httpWrites, []);
  assert.equal(s.hits.length, 0);
});

// ---- the plan --------------------------------------------------------------------------------------

async function planOf(t, nodes, options) {
  const { root } = seed(t, nodes, options);
  const { definition, workflow } = await loadAutomation({
    dataRoot: root, codeRoot: CODE_ROOT, name: 'demo', makeCaps: () => planningCapabilities({ account: null }),
    nodeEnv: createNodeEnv({ runDir: '(planning: no run folder)' }).nodeEnv,
  });
  const plan = buildPlan({ definition, workflow, file: 'AUTOMATIONS/demo/graph.json' });
  return { plan, text: renderPlan(plan) };
}

test('the plan lists the read and the write per host, and withdraws the network guarantee', async (t) => {
  const { plan, text } = await planOf(t, [
    get('read', 'http://127.0.0.1:8123/json'),
    httpNode('write', { method: 'DELETE', url: 'http://api.example.org/items/1' }),
  ]);
  assert.deepEqual(plan.httpReads.map((r) => r.host), ['127.0.0.1:8123']);
  assert.deepEqual(plan.httpWrites.map((r) => r.host), ['api.example.org']);
  assert.match(text, /^ {4}read {3}http GET 127\.0\.0\.1:8123$/m);
  assert.match(text, /^ {4}write {2}http DELETE api\.example\.org$/m);
  assert.doesNotMatch(text, /reach any web address/);
  assert.doesNotMatch(text, /reach the network, filesystem or a shell except through those actions/);
  assert.doesNotMatch(text, /nothing -- it declares no outward action at all/);
});

test('the WILL NOT block says it cannot reach any web address when no http host is declared', async (t) => {
  const { plan, text } = await planOf(t, [{ id: 's', kind: 'step', type: 'set', config: { fields: { a: '1' } } }]);
  assert.deepEqual(plan.httpReads, []);
  assert.deepEqual(plan.httpWrites, []);
  assert.match(text, /reach any web address/);
  assert.match(text, /reach the network, filesystem or a shell except through those actions/);
});

test('a hand-declared write host with no typed node still reads as a write, naming every method it covers', async (t) => {
  const { text } = await planOf(t, [{ id: 's', kind: 'step', type: 'set', config: { fields: { a: '1' } } }], { uses: ['http-write:hooks.example.org', 'http:feeds.example.org'] });
  assert.match(text, /^ {4}write {2}http POST\|PUT\|PATCH\|DELETE hooks\.example\.org$/m);
  assert.match(text, /^ {4}read {3}http GET\|HEAD feeds\.example\.org$/m);
});

// ---- the grammar -----------------------------------------------------------------------------------------

test('malformedAction accepts http:<host> and http-write:<host[:port]> and refuses everything else', () => {
  for (const ok of ['http:api.github.com', 'http:localhost:8080', 'http-write:hooks.example.org', 'http-write:127.0.0.1:65535']) {
    assert.equal(malformedAction(ok), null, ok);
  }
  for (const bad of [
    'http:', 'http-write:', 'http:API.example.com', 'http:example.org/path', 'http:https://example.org', 'http:exa mple.org',
    'http:example.org:', 'http:example.org:notaport', 'http:*.example.org', 'http:-bad.example.org', 'http', 'http-write',
  ]) {
    assert.notEqual(malformedAction(bad), null, bad);
  }
  assert.doesNotThrow(() => defineAutomation({ id: 'x', label: 'X', uses: ['http:api.github.com'], build: () => ({}) }));
  assert.throws(() => defineAutomation({ id: 'x', label: 'X', uses: ['http:Api.GitHub.com'], build: () => ({}) }), /malformed "uses"/);
});

// ---- retry safety (T1 x T2) --------------------------------------------------------------------------------

test('retry on an http GET node loads; retry on an http POST node is refused naming http-write:<host>', async (t) => {
  const retry = { max: 2, waitMs: 0 };
  await loadLive(t, [get('call', 'https://example.org/x', { retry })]);
  await loadLive(t, [httpNode('head', { method: 'HEAD', url: 'https://example.org/x' }, { retry })]);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    await assert.rejects(
      loadLive(t, [httpNode('call', { method, url: 'https://example.org/x' }, { retry })]),
      /node "call" cannot retry: http-write:example\.org is not safe to repeat/,
      method,
    );
  }
});
