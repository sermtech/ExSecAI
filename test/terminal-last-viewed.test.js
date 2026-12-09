import { test, after } from 'node:test';
import assert from 'node:assert';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { WebSocket } from 'ws';
import { terminalSessionManager } from '../scripts/dashboard/server/lib/terminal-session-manager.js';
import { setupTerminal } from '../scripts/dashboard/server/routes/realtime/terminal.js';

/**
 * The server-held last-viewed terminal (docs/plans/2026-11-19-voice-terminal-routing.md):
 * "switch to terminal" opens it. Real PTYs over a temp terminals dir.
 */

const CWD = process.cwd();
const TERMINALS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-last-viewed-'));
const { router, wss, ready } = setupTerminal(CWD, { terminalsDir: TERMINALS_DIR });
await ready;
const app = express();
app.use(express.json());
app.use('/api/terminal', router);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.on('listening', resolve));
server.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req)));
const BASE = `http://127.0.0.1:${server.address().port}/api/terminal`;

after(async () => {
  server.close();
  await terminalSessionManager.shutdownHost();
  await terminalSessionManager.shutdownAll();
  await fs.promises.rm(TERMINALS_DIR, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
});

async function api(method, p, body) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, body: json };
}

const create = () => terminalSessionManager.createSession(CWD, 80, 24, {});
const destroy = (id) => terminalSessionManager.destroySession(id, -1, 'test-cleanup');

test('manager: setLastViewed refuses a non-live id, notifies only on change', async () => {
  const id = await create();
  let notices = 0;
  const off = terminalSessionManager.onChange(() => { notices += 1; });
  try {
    assert.strictEqual(terminalSessionManager.setLastViewed('missing'), false);
    assert.strictEqual(terminalSessionManager.getLastViewed(), null);
    assert.strictEqual(notices, 0);
    assert.strictEqual(terminalSessionManager.setLastViewed(id), true);
    assert.strictEqual(terminalSessionManager.getLastViewed(), id);
    assert.strictEqual(notices, 1);
    assert.strictEqual(terminalSessionManager.setLastViewed(id), true);
    assert.strictEqual(notices, 1, 'the same id again is no change');
    assert.strictEqual(terminalSessionManager.setLastViewed(null), true);
    assert.strictEqual(terminalSessionManager.getLastViewed(), null);
    assert.strictEqual(notices, 2);
  } finally {
    if (typeof off === 'function') off();
    await destroy(id);
  }
});

test('manager: the last viewed id is cleared, with a change notice, when its session ends', async () => {
  const id = await create();
  terminalSessionManager.setLastViewed(id);
  let notices = 0;
  const off = terminalSessionManager.onChange(() => { notices += 1; });
  try {
    await destroy(id);
    assert.strictEqual(terminalSessionManager.getLastViewed(), null);
    assert.ok(notices >= 1, 'listeners were told');
  } finally {
    if (typeof off === 'function') off();
  }
});

test('PUT /last-viewed: 200 for a live id and null, 404 no_match for a non-live id, 400 otherwise', async () => {
  const id = await create();
  try {
    let r = await api('PUT', '/last-viewed', { sessionId: id });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body, { ok: true, sessionId: id });
    assert.strictEqual(terminalSessionManager.getLastViewed(), id);

    r = await api('PUT', '/last-viewed', { sessionId: 'missing' });
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.body.code, 'no_match');
    assert.strictEqual(terminalSessionManager.getLastViewed(), id, 'a refused id changes nothing');

    for (const bad of [{}, { sessionId: 5 }, { sessionId: undefined }, { name: 'x' }]) {
      r = await api('PUT', '/last-viewed', bad);
      assert.strictEqual(r.status, 400, JSON.stringify(bad));
    }

    r = await api('PUT', '/last-viewed', { sessionId: null });
    assert.deepStrictEqual(r.body, { ok: true, sessionId: null });
    assert.strictEqual(terminalSessionManager.getLastViewed(), null);
  } finally {
    await destroy(id);
  }
});

test('GET /sessions carries lastViewedSessionId', async () => {
  const id = await create();
  try {
    let r = await api('GET', '/sessions');
    assert.strictEqual(r.body.lastViewedSessionId, null);
    terminalSessionManager.setLastViewed(id);
    r = await api('GET', '/sessions');
    assert.strictEqual(r.body.lastViewedSessionId, id);
  } finally {
    await destroy(id);
  }
});

test('sessions-updated carries lastViewedSessionId', async () => {
  const id = await create();
  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/`);
  try {
    await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
    const seen = [];
    const got = new Promise((resolve) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        seen.push(msg);
        if (msg.type === 'sessions-updated' && msg.lastViewedSessionId === id) resolve(msg);
      });
    });
    ws.send(JSON.stringify({ type: 'subscribe-sessions' }));
    await new Promise((r) => setTimeout(r, 200));
    terminalSessionManager.setLastViewed(id);
    const msg = await Promise.race([got, new Promise((_, rej) => setTimeout(() => rej(new Error(`no broadcast: ${JSON.stringify(seen)}`)), 5000))]);
    assert.strictEqual(msg.lastViewedSessionId, id);
    terminalSessionManager.setLastViewed(null);
  } finally {
    ws.close();
    await destroy(id);
  }
});
