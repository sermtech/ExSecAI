import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import phoenixDiagRouter from '../scripts/dashboard/server/routes/system/phoenix-diag.js';

// The beacon fires every couple of seconds from every phone running Phoenix, so
// the route must never touch the event loop with synchronous fs calls.

const SYNC_METHODS = ['appendFileSync', 'statSync', 'writeFileSync', 'readFileSync'];

async function withServer(fn) {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phoenix-diag-'));
  const app = express();
  app.use(express.json());
  app.use('/api/phoenix-diag', phoenixDiagRouter(configDir));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/phoenix-diag`;
  const logPath = path.join(configDir, 'phoenix-diag.log');
  try {
    // Warm-up: body-parser lazily require()s iconv-lite on its first body, and the
    // module loader reads with readFileSync, which the stubs below would trip.
    await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    fs.rmSync(logPath, { force: true });
    await fn({ base, configDir, logPath });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(configDir, { recursive: true, force: true });
  }
}

// Replace the sync fs methods with throwing stubs for the duration of fn.
async function withSyncFsBanned(fn) {
  const saved = {};
  for (const m of SYNC_METHODS) {
    saved[m] = fs[m];
    fs[m] = () => { throw new Error(`sync fs call forbidden: ${m}`); };
  }
  try {
    return await fn();
  } finally {
    for (const m of SYNC_METHODS) fs[m] = saved[m];
  }
}

const post = (base, body) => fetch(base, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('POST appends the beacon line without any synchronous fs call', () => withServer(async ({ base, logPath }) => {
  const res = await withSyncFsBanned(() => post(base, { tag: 'one' }));
  assert.equal(res.status, 200);
  const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).tag, 'one');
}));

test('GET returns the last N lines without any synchronous fs call', () => withServer(async ({ base, logPath }) => {
  fs.writeFileSync(logPath, ['{"n":1}', '{"n":2}', '{"n":3}'].join('\n') + '\n');
  const res = await withSyncFsBanned(() => fetch(`${base}?n=2`));
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).lines, ['{"n":2}', '{"n":3}']);
}));

test('GET on a missing log answers an empty list', () => withServer(async ({ base }) => {
  const res = await withSyncFsBanned(() => fetch(base));
  assert.deepEqual(await res.json(), { lines: [] });
}));

test('DELETE clears the log without any synchronous fs call', () => withServer(async ({ base, logPath }) => {
  fs.writeFileSync(logPath, '{"n":1}\n');
  const res = await withSyncFsBanned(() => fetch(base, { method: 'DELETE' }));
  assert.equal(res.status, 200);
  assert.equal(fs.readFileSync(logPath, 'utf8'), '');
}));

test('a log past 1MB is truncated before the next append', () => withServer(async ({ base, logPath }) => {
  fs.writeFileSync(logPath, 'x'.repeat(1024 * 1024 + 10));
  const res = await withSyncFsBanned(() => post(base, { tag: 'fresh' }));
  assert.equal(res.status, 200);
  const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).tag, 'fresh');
}));

test('an oversize payload is refused with 413 and nothing is written', () => withServer(async ({ base, logPath }) => {
  const res = await post(base, { blob: 'y'.repeat(9 * 1024) });
  assert.equal(res.status, 413);
  assert.equal(fs.existsSync(logPath), false);
}));

test('a write error answers 500', () => withServer(async ({ base, configDir }) => {
  // A directory squatting on the log path makes appendFile fail.
  fs.mkdirSync(path.join(configDir, 'phoenix-diag.log'));
  const res = await post(base, { tag: 'doomed' });
  assert.equal(res.status, 500);
}));

test('concurrent POSTs both land as intact lines (serialised chain)', () => withServer(async ({ base, logPath }) => {
  const bodies = Array.from({ length: 8 }, (_, i) => ({ tag: `c${i}`, pad: 'z'.repeat(2000) }));
  const results = await withSyncFsBanned(() => Promise.all(bodies.map((b) => post(base, b))));
  for (const r of results) assert.equal(r.status, 200);
  const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 8);
  const tags = lines.map((l) => JSON.parse(l).tag).sort();
  assert.deepEqual(tags, bodies.map((b) => b.tag).sort());
}));
