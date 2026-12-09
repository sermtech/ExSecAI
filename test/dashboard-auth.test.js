import { test } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createDashboardAuth } from '../scripts/dashboard/server/lib/dashboard-auth.js';

/**
 * The real middleware and the real upgrade rejection, on a real http server bound to
 * 127.0.0.1 port 0, wired the way index.js wires them. No data root is touched.
 */
async function start(pass) {
  const auth = createDashboardAuth({ user: 'admin', pass });
  const app = express();
  app.use(auth.middleware);
  app.get('/api/ping', (req, res) => res.send('pong'));
  app.get('/api/stream', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: hi\n\n');
    res.end();
  });
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!auth.check(req)) return auth.rejectUpgrade(socket);
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const close = () => new Promise((r) => { wss.close(); server.closeAllConnections(); server.close(r); });
  return { port, close };
}

const basic = (u, p) => 'Basic ' + Buffer.from(u + ':' + p).toString('base64');

function wsOutcome(port, headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws/x', { headers });
    ws.on('open', () => { ws.close(); resolve('open'); });
    ws.on('unexpected-response', (req, res) => resolve('status:' + res.statusCode));
    ws.on('error', () => {});
  });
}

test('no DASHBOARD_PASS: requests and upgrades pass untouched', async () => {
  const s = await start('');
  try {
    assert.strictEqual((await fetch('http://127.0.0.1:' + s.port + '/api/ping')).status, 200);
    assert.strictEqual(await wsOutcome(s.port, {}), 'open');
  } finally { await s.close(); }
});

test('DASHBOARD_PASS set: 401 with a challenge without credentials, 200 with them', async () => {
  const s = await start('s3cret');
  try {
    for (const p of ['/api/ping', '/api/stream']) {
      const no = await fetch('http://127.0.0.1:' + s.port + p);
      assert.strictEqual(no.status, 401, p);
      assert.match(no.headers.get('www-authenticate'), /^Basic realm=/);
      const bad = await fetch('http://127.0.0.1:' + s.port + p, { headers: { Authorization: basic('admin', 'wrong') } });
      assert.strictEqual(bad.status, 401, p);
      const ok = await fetch('http://127.0.0.1:' + s.port + p, { headers: { Authorization: basic('admin', 's3cret') } });
      assert.strictEqual(ok.status, 200, p);
    }
  } finally { await s.close(); }
});

test('DASHBOARD_PASS set: a WebSocket upgrade is refused without credentials and accepted with them', async () => {
  const s = await start('s3cret');
  try {
    assert.strictEqual(await wsOutcome(s.port, {}), 'status:401');
    assert.strictEqual(await wsOutcome(s.port, { Authorization: basic('admin', 'wrong') }), 'status:401');
    assert.strictEqual(await wsOutcome(s.port, { Authorization: basic('admin', 's3cret') }), 'open');
  } finally { await s.close(); }
});

function rawStatus(port, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/ping', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end();
  });
}

test('Basic scheme is case-insensitive and tolerates extra spaces (RFC 7617)', async () => {
  const s = await start('s3cret');
  try {
    const b64 = Buffer.from('admin:s3cret').toString('base64');
    for (const h of ['basic ' + b64, 'BASIC ' + b64, 'Basic   ' + b64, 'Basic ' + b64 + '  ']) {
      assert.strictEqual(await rawStatus(s.port, { Authorization: h }), 200, JSON.stringify(h));
    }
    assert.strictEqual(await rawStatus(s.port, { Authorization: 'Bearer ' + b64 }), 401);
    assert.strictEqual(await rawStatus(s.port, { Authorization: 'Basic ' + Buffer.from('admin:nope').toString('base64') }), 401);
  } finally { await s.close(); }
});

test('the local token header opens a password-protected dashboard; a wrong token does not', async () => {
  const auth = createDashboardAuth({ user: 'admin', pass: 'pw', localToken: 'tok-123' });
  const app = express();
  app.use(auth.middleware);
  app.get('/api/ping', (req, res) => res.send('pong'));
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!auth.check(req)) return auth.rejectUpgrade(socket);
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    assert.strictEqual(await rawStatus(port, {}), 401);
    assert.strictEqual(await rawStatus(port, { 'x-exsecai-local-token': 'tok-123' }), 200);
    assert.strictEqual(await rawStatus(port, { 'x-exsecai-local-token': 'tok-124' }), 401);
    assert.strictEqual(await rawStatus(port, { 'x-exsecai-local-token': '' }), 401);
    assert.strictEqual(await wsOutcome(port, { 'x-exsecai-local-token': 'tok-123' }), 'open');
    assert.strictEqual(await wsOutcome(port, { 'x-exsecai-local-token': 'bad' }), 'status:401');
  } finally {
    await new Promise((r) => { wss.close(); server.closeAllConnections(); server.close(r); });
  }
});
