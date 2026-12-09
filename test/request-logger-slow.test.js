/**
 * Slow requests reach the health log with their START time.
 *
 * The console's `[REQ] GET /api/status 200 23003ms` lines carry no timestamp
 * and live only in dashboard-console.log, so a slow request could never be laid
 * against the `[Stall]` that delayed it (2026-10-07). `onSlow` gets one record
 * per request at or over `slowMs`, which index.js writes with logHealth.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { requestLogger } from '../scripts/dashboard/server/lib/request-logger.js';

async function withApp(slowMs, fn) {
  const slow = [];
  const app = express();
  app.use(requestLogger({ slowMs, onSlow: (r) => slow.push(r), log: () => {} }));
  app.get('/fast', (req, res) => res.json({ ok: true }));
  app.get('/slow', (req, res) => setTimeout(() => res.status(201).json({ ok: true }), 120));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, slow);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('a request at or over slowMs is reported once, with method, path, status, duration and start time', async () => {
  await withApp(100, async (base, slow) => {
    const before = Date.now();
    await fetch(`${base}/slow?x=1`);
    assert.equal(slow.length, 1);
    const [r] = slow;
    assert.equal(r.method, 'GET');
    assert.equal(r.path, '/slow');
    assert.equal(r.status, 201);
    assert.ok(r.ms >= 100, `ms ${r.ms}`);
    assert.ok(Date.parse(r.startedAt) >= before - 5 && Date.parse(r.startedAt) <= before + 100, r.startedAt);
    assert.match(r.line, /^\[SlowReq\] GET \/slow 201 \d+ms started=\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  });
});

test('a fast request is not reported', async () => {
  await withApp(100, async (base, slow) => {
    await fetch(`${base}/fast`);
    assert.equal(slow.length, 0);
  });
});
