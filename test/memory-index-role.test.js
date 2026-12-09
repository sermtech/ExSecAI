/**
 * C2 wiring, the fast half (temp roots only, no model calls):
 *  - ROLE: a process that never declares is a reader (in-process index, no host child, no
 *    watcher, no sync); the dashboard's declaration makes it the writer host (proxy).
 *  - ROUTING: a reader's enrich goes to the dashboard when a live lease exists, is done under
 *    a lease it takes itself when none does, and any other mutator throws naming the writer.
 *  - supervisor.js (a REAL run against a temp root) skips its sync under a live lease.
 *  - compact-memory-index.js refuses under a live lease, naming the holder.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MemoryIndexManager,
  configureMemoryIndexRole,
  getMemoryIndexRole,
} from '../scripts/dashboard/server/lib/memory-index-singleton.js';
import { RoutedReaderIndex, createRoutedReader } from '../scripts/core/memory-index-access.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';
import { MemoryIndexProxy } from '../scripts/core/memory-index-proxy.js';
import { acquireIndexWriterLease, readIndexWriterLease, INDEX_WRITER_LOCK_NAME } from '../scripts/core/locks.js';
import { memoryIndexDbPath } from '../scripts/core/memory-index.js';

after(async () => { await terminateMemoryIndexWorker(); });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpRoot = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-role-'));
  fs.mkdirSync(path.join(dir, 'MEMORY'), { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('a process that never declares a role is a reader: routed in-process index, no watcher, no sync', async (t) => {
  assert.equal(getMemoryIndexRole(), 'reader');
  const root = tmpRoot(t);
  fs.writeFileSync(path.join(root, 'MEMORY', 'a.md'), '# a\n\nhello');
  const mgr = new MemoryIndexManager(root);
  const idx = mgr.getOrCreate();
  assert.ok(idx instanceof RoutedReaderIndex);
  assert.equal(mgr.watcherEnabled, false);
  assert.equal(mgr.getStatus().role, 'reader');
  await mgr.enableWatcher(); // a reader never watches, whatever the setting says
  assert.equal(mgr.watcherEnabled, false);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(fs.existsSync(memoryIndexDbPath(path.join(root, 'MEMORY'))), false, 'a reader must not create or sync a store');
  assert.equal(readIndexWriterLease(path.join(root, 'MEMORY')), null, 'a reader must not take the lease');
  await mgr.shutdown();
});

test('the dashboard declaring writer-host makes the singleton a proxy to the host child', async (t) => {
  configureMemoryIndexRole('writer-host');
  t.after(() => configureMemoryIndexRole('reader'));
  assert.equal(getMemoryIndexRole(), 'writer-host');
  assert.throws(() => configureMemoryIndexRole('bogus'), /must be 'writer-host' or 'reader'/);
  const root = tmpRoot(t);
  const mgr = new MemoryIndexManager(root);
  const idx = mgr.getOrCreate();
  assert.ok(idx instanceof MemoryIndexProxy);
  assert.equal(mgr.getStatus().role, 'writer-host');
  // The watcher starts after an async import; shutting down before it exists would leak it.
  for (let i = 0; i < 50 && !mgr.watcherEnabled; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(mgr.watcherEnabled, true, 'the writer host runs the watcher');
  await mgr.shutdown();
});

test('reader mutators: unrouted ones throw naming the writer; markDirty is a quiet no-op', async (t) => {
  const root = tmpRoot(t);
  const memDir = path.join(root, 'MEMORY');
  const lease = acquireIndexWriterLease(memDir, 'dashboard pid 4242');
  t.after(() => lease.release());
  const idx = createRoutedReader(memDir);
  await assert.rejects(() => idx.updateEntity('x', {}), /read-only in this process.*writer is dashboard pid 4242/);
  await assert.rejects(() => idx.deleteRelationship('a|b'), /read-only in this process/);
  assert.equal(idx.markDirty(), undefined);
  await idx.close();
});

test('enrich with a live writer goes to the dashboard route and returns its answer', async (t) => {
  const memDir = path.join(tmpRoot(t), 'MEMORY');
  const lease = acquireIndexWriterLease(memDir, 'dashboard pid 4242');
  t.after(() => lease.release());
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), method: init.method });
    return { ok: true, status: 200, json: async () => ({ routed: true }) };
  };
  const idx = new RoutedReaderIndex(memDir, { baseUrl: 'http://127.0.0.1:9', fetchFn });
  assert.deepEqual(await idx.enrichDocument('core.md'), { routed: true });
  assert.deepEqual(await idx.enrichAll(), { routed: true });
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.body]), [
    ['POST', 'http://127.0.0.1:9/api/memory/graph/enrich', { file: 'core.md' }],
    ['POST', 'http://127.0.0.1:9/api/memory/graph/enrich', { all: true }],
  ]);
  assert.equal(readIndexWriterLease(memDir).owner, 'dashboard pid 4242', 'the reader never touched the lease');
  await idx.close();
});

test('enrich with a live writer but an unreachable dashboard fails loudly, changing nothing', async (t) => {
  const memDir = path.join(tmpRoot(t), 'MEMORY');
  const lease = acquireIndexWriterLease(memDir, 'dashboard pid 4242');
  t.after(() => lease.release());
  const idx = new RoutedReaderIndex(memDir, { baseUrl: 'http://127.0.0.1:9', fetchFn: async () => { throw new Error('ECONNREFUSED'); } });
  await assert.rejects(() => idx.enrichAll(), /dashboard pid 4242.*unreachable.*ECONNREFUSED.*Nothing was changed/);
  await idx.close();
});

test('enrich with NO live writer takes the lease for that one call and releases it', async (t) => {
  const memDir = path.join(tmpRoot(t), 'MEMORY');
  // A stale corpse: heartbeat far in the past. If the reader really takes the lease it
  // overwrites this and, on release, removes the file; if it does not, the corpse stays.
  fs.writeFileSync(path.join(memDir, INDEX_WRITER_LOCK_NAME),
    JSON.stringify({ pid: 1, host: 'x', startedAt: 1, heartbeatAt: Date.now() - 120_000, owner: 'dead', token: 'dead-token' }));
  let fetched = false;
  const idx = new RoutedReaderIndex(memDir, { owner: 'unit reader', fetchFn: async () => { fetched = true; } });
  const res = await idx.enrichDocument('missing.md'); // no model call: a missing file returns before extraction
  assert.deepEqual(res, { error: 'File not found' });
  assert.equal(fetched, false, 'no live writer: nothing may be sent to a dashboard');
  assert.equal(fs.existsSync(path.join(memDir, INDEX_WRITER_LOCK_NAME)), false, 'lease taken over and released');
  await idx.close();
});

function run(script, args, env) {
  return spawnSync(process.execPath, ['--import', 'tsx/esm', path.join(ROOT, 'scripts', script), ...args], {
    encoding: 'utf8', timeout: 120_000, env: { ...process.env, ...env },
  });
}

test('a real supervisor.js run skips its memory sync while a live writer lease exists', (t) => {
  const root = tmpRoot(t);
  const memDir = path.join(root, 'MEMORY');
  fs.writeFileSync(path.join(memDir, 'a.md'), '# a\n\nhello alpha');
  const lease = acquireIndexWriterLease(memDir, 'dashboard pid 4242');
  t.after(() => lease.release());
  const r = run('supervisor.js', ['--task=nothing.md'], { EXSECAI_DATA_DIR: root });
  const text = `${r.stdout}\n${r.stderr}`;
  assert.match(text, /sync skipped: dashboard pid 4242/);
  assert.doesNotMatch(text, /Full rebuild|Indexed \d+ chunks/, 'the supervisor must not have indexed anything');
  assert.equal(fs.existsSync(memoryIndexDbPath(memDir)), false);
  assert.equal(readIndexWriterLease(memDir).owner, 'dashboard pid 4242');
});

test('a real supervisor.js run with NO writer syncs under the lease and releases it', (t) => {
  const root = tmpRoot(t);
  const memDir = path.join(root, 'MEMORY');
  fs.writeFileSync(path.join(memDir, 'a.md'), '# a\n\nhello alpha');
  const r = run('supervisor.js', ['--task=nothing.md'], { EXSECAI_DATA_DIR: root });
  assert.match(`${r.stdout}\n${r.stderr}`, /Indexed \d+ chunks/);
  assert.equal(fs.existsSync(path.join(memDir, INDEX_WRITER_LOCK_NAME)), false, 'lease released');
});

test('compact-memory-index.js refuses while a live writer lease exists, naming the holder', (t) => {
  const root = tmpRoot(t);
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memoryIndexDbPath(memDir), { recursive: true });
  const lease = acquireIndexWriterLease(memDir, 'dashboard pid 4242');
  t.after(() => lease.release());
  const r = run('compact-memory-index.js', [`--data-root=${root}`], {});
  assert.equal(r.status, 1);
  assert.match(r.stderr, /REFUSING to compact.*dashboard pid 4242/s);
  assert.doesNotMatch(r.stdout, /before\s+:/, 'it must refuse before measuring or opening the store');
  assert.equal(readIndexWriterLease(memDir).owner, 'dashboard pid 4242');
});

test('compact-memory-index.js with no writer takes and releases the lease', (t) => {
  const root = tmpRoot(t); // no .lancedb: it stops at "No store", after the lease step
  const r = run('compact-memory-index.js', [`--data-root=${root}`], {});
  assert.equal(r.status, 1);
  assert.match(r.stderr, /No store at/);
  assert.equal(fs.existsSync(path.join(root, 'MEMORY', INDEX_WRITER_LOCK_NAME)), false);
});
