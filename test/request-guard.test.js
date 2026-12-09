import { test } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createRequestGuard } from '../scripts/dashboard/server/lib/request-guard.js';
import { createDashboardAuth } from '../scripts/dashboard/server/lib/dashboard-auth.js';

/**
 * The real guard and auth on a real http server (127.0.0.1, port 0), wired the way
 * index.js wires them: guard first, hook routes before auth, upgrades guard then auth.
 */
async function start(env) {
  const guard = createRequestGuard({ env });
  const auth = createDashboardAuth({ user: 'admin', pass: env.DASHBOARD_PASS || '' });
  const app = express();
  app.use(guard.middleware);
  app.post('/hooks/deploy', (req, res) => res.send('hook'));
  app.post('/api/triggers/hook/tok', (req, res) => res.send('trigger'));
  app.use(auth.middleware);
  app.get('/api/ping', (req, res) => res.send('pong'));
  app.post('/api/do', (req, res) => res.send('done'));
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!guard.checkUpgrade(req)) return guard.rejectUpgrade(socket);
    if (!auth.check(req)) return auth.rejectUpgrade(socket);
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const close = () => new Promise((r) => { wss.close(); server.closeAllConnections(); server.close(r); });
  return { port, close };
}

function send(port, { method = 'GET', path = '/api/ping', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

function wsOutcome(port, headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws/x', { headers });
    ws.on('open', () => { ws.close(); resolve('open'); });
    ws.on('unexpected-response', (req, res) => resolve('status:' + res.statusCode));
    ws.on('error', () => {});
  });
}

test('a state-changing request with a foreign Origin is refused 403; same Origin, no Origin and GET pass', async () => {
  const s = await start({});
  try {
    const own = 'http://127.0.0.1:' + s.port;
    assert.strictEqual(await send(s.port, { method: 'POST', path: '/api/do', headers: { Origin: 'http://evil.example' } }), 403);
    assert.strictEqual(await send(s.port, { method: 'POST', path: '/api/do', headers: { Origin: 'null' } }), 403);
    assert.strictEqual(await send(s.port, { method: 'POST', path: '/api/do', headers: { Origin: own } }), 200);
    assert.strictEqual(await send(s.port, { method: 'POST', path: '/api/do' }), 200);
    assert.strictEqual(await send(s.port, { method: 'GET', headers: { Origin: 'http://evil.example' } }), 200);
  } finally { await s.close(); }
});

test('the webhook routes are exempt from the Origin check', async () => {
  const s = await start({});
  try {
    const h = { Origin: 'http://evil.example' };
    assert.strictEqual(await send(s.port, { method: 'POST', path: '/hooks/deploy', headers: h }), 200);
    assert.strictEqual(await send(s.port, { method: 'POST', path: '/api/triggers/hook/tok', headers: h }), 200);
  } finally { await s.close(); }
});

test('a WebSocket upgrade with a foreign Origin is refused 403; same Origin and no Origin open', async () => {
  const s = await start({});
  try {
    assert.strictEqual(await wsOutcome(s.port, { Origin: 'http://evil.example' }), 'status:403');
    assert.strictEqual(await wsOutcome(s.port, { Origin: 'http://127.0.0.1:' + s.port }), 'open');
    assert.strictEqual(await wsOutcome(s.port, {}), 'open');
  } finally { await s.close(); }
});

test('no password: a Host that is not loopback or allowed is refused (DNS rebinding), on HTTP and upgrade', async () => {
  const s = await start({});
  try {
    assert.strictEqual(await send(s.port, { headers: { Host: 'evil.example' } }), 403);
    assert.strictEqual(await send(s.port, { headers: { Host: 'evil.example:' + s.port } }), 403);
    assert.strictEqual(await send(s.port, { headers: { Host: 'localhost:3001' } }), 200);
    assert.strictEqual(await send(s.port, { headers: { Host: '127.5.5.5:3001' } }), 200);
    assert.strictEqual(await send(s.port, { headers: { Host: '[::1]:3001' } }), 200);
    assert.strictEqual(await wsOutcome(s.port, { Host: 'evil.example' }), 'status:403');
  } finally { await s.close(); }
});

test('no password: EXSECAI_ALLOWED_HOSTS names extra hosts; EXSECAI_ALLOW_OPEN_NETWORK=1 lifts the check', async () => {
  const a = await start({ EXSECAI_ALLOWED_HOSTS: 'box.ts.net, other.lan' });
  try {
    assert.strictEqual(await send(a.port, { headers: { Host: 'box.ts.net:3002' } }), 200);
    assert.strictEqual(await send(a.port, { headers: { Host: 'OTHER.lan' } }), 200);
    assert.strictEqual(await send(a.port, { headers: { Host: 'evil.example' } }), 403);
  } finally { await a.close(); }
  const b = await start({ EXSECAI_ALLOW_OPEN_NETWORK: '1' });
  try {
    assert.strictEqual(await send(b.port, { headers: { Host: 'evil.example' } }), 200);
  } finally { await b.close(); }
});

test('with a password the Host allowlist is not applied (Basic auth guards instead)', async () => {
  const s = await start({ DASHBOARD_PASS: 'pw' });
  try {
    assert.strictEqual(await send(s.port, { headers: { Host: 'box.ts.net' } }), 401);
    const ok = 'Basic ' + Buffer.from('admin:pw').toString('base64');
    assert.strictEqual(await send(s.port, { headers: { Host: 'box.ts.net', Authorization: ok } }), 200);
  } finally { await s.close(); }
});

test('no password: only a literal 127.d.d.d, localhost or a listed name passes; a name that starts with 127. is refused', async () => {
  const s = await start({});
  try {
    for (const h of ['127.evil.example', '127.0.0.1.evil.example', '127.0.0.256', '127.0.0', '127.0.0.1.', '127.1', 'localhost.evil.example', '127.0.0.x', '1270.0.0.1']) {
      assert.strictEqual(await send(s.port, { headers: { Host: h + ':3001' } }), 403, h);
      assert.strictEqual(await send(s.port, { headers: { Host: h } }), 403, h);
    }
    assert.strictEqual(await wsOutcome(s.port, { Host: '127.evil.example' }), 'status:403');
    for (const h of ['127.0.0.1', '127.255.255.254', 'LOCALHOST']) {
      assert.strictEqual(await send(s.port, { headers: { Host: h + ':3001' } }), 200, h);
    }
  } finally { await s.close(); }
});

test('an explicit default port in Host equals the Origin without it (x:443 vs https://x, x:80 vs http://x)', async () => {
  const s = await start({ EXSECAI_ALLOWED_HOSTS: 'x.example' });
  try {
    const post = (host, origin) => send(s.port, { method: 'POST', path: '/api/do', headers: { Host: host, Origin: origin } });
    assert.strictEqual(await post('x.example:443', 'https://x.example'), 200);
    assert.strictEqual(await post('x.example:80', 'http://x.example'), 200);
    assert.strictEqual(await post('x.example', 'https://x.example:443'), 200);
    assert.strictEqual(await post('x.example:80', 'https://x.example'), 403);
    assert.strictEqual(await post('x.example:443', 'http://x.example'), 403);
    assert.strictEqual(await post('x.example:8443', 'https://x.example'), 403);
  } finally { await s.close(); }
});
