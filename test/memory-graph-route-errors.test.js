// LIBB-04: a graph read that the memory host cannot answer in time (a sync in
// progress, a long computation) or at all (the host exited) was a bare
// `500 {error: 'Failed to analyze graph'}`. It is a 503 that says why, and any
// other failure is a 500 that carries the reason.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import memoryRouter from '../scripts/dashboard/server/routes/content/memory.js';
import { MemoryCallTimeoutError, MemoryHostExitedError } from '../scripts/core/memory-index-proxy.js';

async function serve(index) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-route-'));
  const memoryDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memoryDir, { recursive: true });
  const app = express();
  app.use(express.json());
  app.use('/api/memory', memoryRouter(memoryDir, { getMemoryIndex: () => index }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  return { server, base: `http://127.0.0.1:${server.address().port}/api/memory` };
}

const failing = (err) => new Proxy({}, { get: () => async () => { throw err; } });

test('a memory-host timeout is a 503 naming the call and the deadline', async () => {
  const { server, base } = await serve(failing(new MemoryCallTimeoutError('analyzeGraph', 10000)));
  try {
    for (const p of ['/graph/analysis', '/graph/entity/x', '/graph/path?from=a&to=b', '/graph/search?query=q', '/graph/stats', '/search?query=q']) {
      const r = await fetch(base + p);
      assert.equal(r.status, 503, p);
      const body = await r.json();
      assert.equal(body.code, 'memory_busy', p);
      assert.match(body.error, /10000ms|10 s/, p);
    }
  } finally { server.close(); }
});

test('a memory host that exited is a 503 too', async () => {
  const { server, base } = await serve(failing(new MemoryHostExitedError('getEntity', 1, null)));
  try {
    const r = await fetch(`${base}/graph/entity/x`);
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, 'memory_unavailable');
  } finally { server.close(); }
});

test('any other failure stays a 500 but carries its reason', async () => {
  const { server, base } = await serve(failing(new Error('lance table missing')));
  try {
    const r = await fetch(`${base}/graph/analysis`);
    assert.equal(r.status, 500);
    assert.match((await r.json()).error, /analyze graph.*lance table missing/);
  } finally { server.close(); }
});

test('a working index still answers 200', async () => {
  const { server, base } = await serve({ analyzeGraph: async () => ({ communities: [], gaps: [], bridges: [] }) });
  try {
    const r = await fetch(`${base}/graph/analysis`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { communities: [], gaps: [], bridges: [] });
  } finally { server.close(); }
});
