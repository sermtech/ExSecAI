/**
 * The REAL memory host (child process + real LanceDB + real embed worker) over a
 * small synthetic store in a temp root. Slow by nature (embedding model load);
 * the lifecycle rules are covered fast in memory-index-proxy.test.js against a fake.
 *  - the main thread's event loop stays free while the host syncs and rebuilds the graph
 *  - search / graphSearch through the proxy equal a direct MemoryIndex over the same store
 *  - killing the host mid-sync rejects the pending call by name, the test process
 *    survives, and the next call succeeds against a restarted host
 * The full-size (~11k entity) version of the first check is the runnable probe
 * test/manual/memory-host-eventloop.mjs.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { MemoryIndexProxy } from '../scripts/core/memory-index-proxy.js';
import { MemoryIndex, memoryIndexDbPath } from '../scripts/core/memory-index.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';
import { seedMemory } from './helpers/memory-seed.js';

const memDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-host-'));
seedMemory(memDir, 30);
fs.writeFileSync(path.join(memDir, 'team.md'), '## Roster\n\nthe roster follows. Alice Johnson works with Bob Smith on the project.\n');

const logs = [];
const proxy = new MemoryIndexProxy(memDir, {
  log: (l) => logs.push(l),
  backoff: { baseMs: 50, maxMs: 200, healthyMs: 60_000 },
});
let eventLoop;

before(async () => {
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  await proxy.sync();
  h.disable();
  eventLoop = { maxMs: h.max / 1e6, p99Ms: h.percentile(99) / 1e6 };
  console.log(`[event loop during host sync] max=${eventLoop.maxMs.toFixed(1)}ms p99=${eventLoop.p99Ms.toFixed(1)}ms`);
});

after(async () => {
  await proxy.close();
  await terminateMemoryIndexWorker();
  fs.rmSync(memDir, { recursive: true, force: true });
  fs.rmSync(memoryIndexDbPath(memDir), { recursive: true, force: true });
});

// What a direct call returns, minus the embedding vectors (they never leave the host).
const plain = (v) => JSON.parse(JSON.stringify(v, (k, val) => (k === 'vector' ? undefined : val)));

test('the main thread event loop stays under 200ms while the host syncs and rebuilds the graph', () => {
  assert.ok(proxy.status().filesIndexed >= 31, 'the host really indexed the store');
  assert.ok(eventLoop.maxMs < 200, `event loop max ${eventLoop.maxMs.toFixed(1)}ms`);
});

test('search, graphSearch and stats through the proxy equal a direct MemoryIndex on the same store', async () => {
  // A second host that LOADS the store from disk, like the direct index below: a graph
  // built in-process and a graph loaded from disk differ in row shape (MemoryIndex quirk),
  // which is not what this test is about.
  const reader = new MemoryIndexProxy(memDir, { log: () => {} });
  const direct = new MemoryIndex(memDir);
  try {
    const slow = { deadlineMs: 120_000 };
    await reader.call('sync', [], slow);
    await direct.sync(); // nothing changed: loads tables, mutates nothing
    const q = 'Alice Johnson Bob Smith project roster';
    assert.deepEqual(plain(await reader.search(q, 5)), plain(await direct.search(q, 5)));
    const opts = { mode: 'hybrid', maxResults: 5, hops: 2 };
    const viaProxy = await reader.graphSearch(q, opts);
    assert.ok(viaProxy.entities.length > 0, 'graphSearch found entities');
    assert.deepEqual(viaProxy, plain(await direct.graphSearch(q, opts)));
    assert.deepEqual(await reader.getGraphStats(), plain(await direct.getGraphStats()));
    const rows = await reader.getAllEntities();
    assert.ok(rows.length > 0 && rows.every((r) => !('vector' in r)), 'no vector leaves the host');
    assert.ok((await reader._supersededEntityIds()) instanceof Set);
  } finally {
    direct.close();
    await reader.close();
  }
});

test('killing the host mid-sync rejects the pending call by name; the next call succeeds', async () => {
  // A store that has never been indexed: the first sync is a full rebuild (model load
  // plus embedding), so a kill 2s in is guaranteed to land mid-call.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-host-kill-'));
  seedMemory(dir, 8);
  const victim = new MemoryIndexProxy(dir, { log: () => {}, backoff: { baseMs: 50, maxMs: 200, healthyMs: 60_000 } });
  try {
    const outcome = victim.sync().then(() => 'resolved', (e) => e);
    await new Promise((r) => setTimeout(r, 2000));
    const first = victim.status();
    assert.equal(first.pending, 1, 'the sync is still in flight');
    process.kill(first.pid, 'SIGKILL');
    const err = await outcome;
    assert.equal(err.name, 'MemoryHostExitedError', `pending sync ended with ${(err && err.name) || err}`);
    assert.equal(victim.status().alive, false);

    // A fresh host has no tables loaded, so a search first syncs; give it room.
    const hits = await victim.call('search', ['Note 3', 3], { deadlineMs: 180_000 });
    assert.ok(Array.isArray(hits), 'search answered after the restart');
    const st = victim.status();
    assert.equal(st.alive, true);
    assert.notEqual(st.pid, first.pid);
    assert.equal(st.restarts, 1);
  } finally {
    await victim.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(memoryIndexDbPath(dir), { recursive: true, force: true });
  }
});
