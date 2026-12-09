import { test } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createDashboardAuth } from '../scripts/dashboard/server/lib/dashboard-auth.js';
import { createLocalToken, localAuthHeaders, withLocalAuth, LOCAL_TOKEN_HEADER } from '../scripts/core/local-token.js';
import { localTokenPath } from '../scripts/core/ensure-workspace.js';
import { createLoopbackApi } from '../scripts/dashboard/server/lib/capabilities/api.js';
import { reportRun } from '../scripts/supervisor/report-run.js';
import { main as exsecaiMain } from '../scripts/exsecai.js';

function tmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ltok-'));
  fs.mkdirSync(path.join(root, 'CONFIG'));
  return root;
}

/** A password-protected server that only the local token (or Basic creds) opens. */
async function startProtected(token) {
  const auth = createDashboardAuth({ user: 'admin', pass: 'pw', localToken: token });
  const app = express();
  app.use(auth.middleware);
  app.use(express.json());
  app.get('/api/capabilities', (req, res) => res.json({ capabilities: [] }));
  app.get('/api/x', (req, res) => res.json({ ok: true }));
  app.post('/api/fleet/task-finished', (req, res) => res.json({ ok: true }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: 'http://127.0.0.1:' + server.address().port, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

test('createLocalToken writes a fresh 32-byte hex token each boot at the data-root path', async () => {
  const root = tmpRoot();
  const a = await createLocalToken(root);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.strictEqual(fs.readFileSync(localTokenPath(root), 'utf8').trim(), a);
  const b = await createLocalToken(root);
  assert.notStrictEqual(a, b);
  assert.strictEqual(fs.readFileSync(localTokenPath(root), 'utf8').trim(), b);
});

test('localAuthHeaders reads the token; no file means no header; a different failure throws', async () => {
  const root = tmpRoot();
  assert.deepStrictEqual(await localAuthHeaders({ dataRoot: root }), {});
  const token = await createLocalToken(root);
  assert.deepStrictEqual(await localAuthHeaders({ dataRoot: root }), { [LOCAL_TOKEN_HEADER]: token });
  assert.deepStrictEqual(await localAuthHeaders({ env: { EXSECAI_DATA_DIR: root } }), { [LOCAL_TOKEN_HEADER]: token });
  fs.rmSync(localTokenPath(root));
  fs.mkdirSync(localTokenPath(root));
  await assert.rejects(() => localAuthHeaders({ dataRoot: root }));
});

test('withLocalAuth adds the token only for loopback URLs and keeps the caller headers', async () => {
  const root = tmpRoot();
  const token = await createLocalToken(root);
  const seen = [];
  const f = withLocalAuth(async (url, init) => { seen.push({ url, headers: init.headers }); return {}; }, { dataRoot: root });
  await f('http://127.0.0.1:3001/api/x', { headers: { 'Content-Type': 'application/json' } });
  await f('http://localhost:3001/api/x');
  await f('https://example.com/api/x', { headers: { A: 'b' } });
  assert.deepStrictEqual(seen[0].headers, { 'Content-Type': 'application/json', [LOCAL_TOKEN_HEADER]: token });
  assert.deepStrictEqual(seen[1].headers, { [LOCAL_TOKEN_HEADER]: token });
  assert.deepStrictEqual(seen[2].headers, { A: 'b' });
});

test('createLoopbackApi reaches a password-protected dashboard with the local token', async () => {
  const root = tmpRoot();
  const token = await createLocalToken(root);
  const s = await startProtected(token);
  try {
    assert.deepStrictEqual(await createLoopbackApi({ baseUrl: s.base, dataRoot: root })('GET', '/api/x'), { ok: true });
    await assert.rejects(() => createLoopbackApi({ baseUrl: s.base, dataRoot: tmpRoot() })('GET', '/api/x'), /401/);
  } finally { await s.close(); }
});

test('reportRun rings the bell of a password-protected dashboard with the local token', async () => {
  const root = tmpRoot();
  const token = await createLocalToken(root);
  const s = await startProtected(token);
  try {
    const logs = [];
    const outboxDir = path.join(root, 'outbox');
    fs.mkdirSync(outboxDir);
    const record = { name: 't', status: 'completed' };
    await reportRun(record, { baseUrl: s.base, outboxDir, dataRoot: root, log: (l) => logs.push(l) });
    assert.deepStrictEqual(logs, []);
    await reportRun(record, { baseUrl: s.base, outboxDir, dataRoot: tmpRoot(), log: (l) => logs.push(l) });
    assert.match(logs.join('\n'), /401/);
  } finally { await s.close(); }
});

test('the exsecai CLI works against a password-protected dashboard through the data root token', async () => {
  const root = tmpRoot();
  const token = await createLocalToken(root);
  const s = await startProtected(token);
  const run = async (dir) => {
    const out = []; const err = [];
    const code = await exsecaiMain(['list', '--url', s.base], {
      stdout: { write: (x) => out.push(x) }, stderr: { write: (x) => err.push(x) }, env: { EXSECAI_DATA_DIR: dir },
    });
    return { code, err: err.join('') };
  };
  try {
    assert.strictEqual((await run(root)).code, 0);
    const bad = await run(tmpRoot());
    assert.notStrictEqual(bad.code, 0);
    assert.match(bad.err, /401/);
  } finally { await s.close(); }
});

test('withLocalAuth sends the token only to a literal loopback host, never to a name that starts with 127.', async () => {
  const root = tmpRoot();
  await createLocalToken(root);
  const seen = [];
  const f = withLocalAuth(async (url, init) => { seen.push(init.headers); return {}; }, { dataRoot: root });
  await f('http://127.evil.example/api/x');
  await f('http://127.0.0.1.evil.example/api/x');
  await f('http://localhost.evil.example/api/x');
  await f('http://127.0.0.1:3001/api/x');
  await f('http://[::1]:3001/api/x');
  assert.deepStrictEqual(seen.slice(0, 3), [undefined, undefined, undefined]);
  assert.ok(seen[3][LOCAL_TOKEN_HEADER]);
  assert.ok(seen[4][LOCAL_TOKEN_HEADER]);
});

test('withLocalAuth keeps the headers of a Headers instance and throws on an array', async () => {
  const root = tmpRoot();
  const token = await createLocalToken(root);
  const seen = [];
  const f = withLocalAuth(async (url, init) => { seen.push(init.headers); return {}; }, { dataRoot: root });
  await f('http://127.0.0.1:3001/api/x', { headers: new Headers({ 'Content-Type': 'application/json' }) });
  assert.deepStrictEqual(seen[0], { 'content-type': 'application/json', [LOCAL_TOKEN_HEADER]: token });
  await assert.rejects(() => f('http://127.0.0.1:3001/api/x', { headers: [['A', 'b']] }), /headers/i);
  assert.strictEqual(seen.length, 1);
});
