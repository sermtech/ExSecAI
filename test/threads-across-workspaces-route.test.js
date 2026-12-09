// CROSS-16: Home made one /api/workspaces/<id>/threads request per workspace
// (~21) on load. GET /api/threads?status=a,b lists threads across EVERY
// workspace in one read: the same thread records the per-workspace list returns,
// plus `workspaceId`, newest first, optionally filtered by status.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import { allThreadsRouter } from '../scripts/dashboard/server/routes/workspace/threads.js';
import { createThread, updateThread, listThreads, listThreadsAsync } from '../scripts/dashboard/server/lib/thread-store.js';

function setup() {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'threads-all-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'threads-all-b-'));
  const gone = path.join(os.tmpdir(), `threads-all-missing-${Date.now()}`);
  const workspaces = [
    { id: 'fw-aaaa1111', directory: a },
    { id: 'fw-bbbb2222', directory: b },
    { id: 'fw-cccc3333', directory: gone }, // directory missing: lists nothing, never an error
  ];
  const wsManager = { list: () => workspaces, get: (id) => workspaces.find(w => w.id === id) || null };
  const t1 = createThread(a, { prompt: 'one', mode: 'local' });
  updateThread(a, t1.id, { status: 'queued' });
  updateThread(a, t1.id, { status: 'running' });
  const t2 = createThread(a, { prompt: 'two', mode: 'local' });
  for (const s of ['queued', 'running', 'done']) updateThread(a, t2.id, { status: s });
  const t3 = createThread(b, { prompt: 'three', mode: 'local' });
  updateThread(b, t3.id, { status: 'queued' });
  // A stray non-thread entry and a corrupt record are skipped, as listThreads skips them.
  fs.mkdirSync(path.join(b, '.exsecai', 'threads', 'not-a-thread'), { recursive: true });
  fs.mkdirSync(path.join(b, '.exsecai', 'threads', 'th-corrupt-0001'), { recursive: true });
  fs.writeFileSync(path.join(b, '.exsecai', 'threads', 'th-corrupt-0001', 'thread.json'), '{not json');
  return { wsManager, a, b, t1, t2, t3 };
}

async function serve(wsManager) {
  const app = express();
  app.use('/api/threads', allThreadsRouter(wsManager));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  return { server, base: `http://127.0.0.1:${server.address().port}/api/threads` };
}

test('listThreadsAsync returns exactly what listThreads returns', async () => {
  const { a, b } = setup();
  assert.deepEqual(await listThreadsAsync(a), listThreads(a));
  assert.deepEqual(await listThreadsAsync(b), listThreads(b));
  assert.deepEqual(await listThreadsAsync(path.join(a, 'missing')), []);
});

test('GET /api/threads lists every workspace\'s threads with workspaceId, filtered by status', async () => {
  const { wsManager, a, t1, t3 } = setup();
  const { server, base } = await serve(wsManager);
  try {
    const all = await (await fetch(base)).json();
    assert.equal(all.length, 3);
    assert.ok(all.every(t => typeof t.workspaceId === 'string'));
    const active = await (await fetch(`${base}?status=queued,running`)).json();
    assert.deepEqual(active.map(t => t.id).sort(), [t1.id, t3.id].sort());
    const one = active.find(t => t.id === t1.id);
    assert.equal(one.workspaceId, 'fw-aaaa1111');
    // Same record the per-workspace list serves, plus workspaceId.
    assert.deepEqual({ ...one, workspaceId: undefined }, { ...listThreads(a).find(t => t.id === t1.id), workspaceId: undefined });
    // Newest first across workspaces.
    const created = all.map(t => t.createdAt);
    assert.deepEqual(created, [...created].sort().reverse());
    const bad = await fetch(`${base}?status=running,bogus`);
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /bogus/);
  } finally {
    server.close();
  }
});
