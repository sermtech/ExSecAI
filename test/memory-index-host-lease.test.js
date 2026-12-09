/**
 * The REAL memory host child and the writer lease (C2), temp roots only:
 *  - the host takes the lease at start (owner names the dashboard and the host pid) and
 *    releases it on shutdown;
 *  - a live lease held by someone else: the host runs as a reader (mutations refused, status
 *    says who holds it), does not fight, and takes over once the holder lets go;
 *  - LEASE LOSS: a takeover behind its back makes the host stop writing (a mutation is now
 *    refused), status says lost, and it reacquires when the lease frees up.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryIndexProxy } from '../scripts/core/memory-index-proxy.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';
import { acquireIndexWriterLease, readIndexWriterLease, INDEX_WRITER_LOCK_NAME } from '../scripts/core/locks.js';
import { memoryIndexDbPath } from '../scripts/core/memory-index.js';

process.env.MEMORY_HOST_LEASE_HEARTBEAT_MS = '150';
process.env.MEMORY_HOST_LEASE_RETRY_MS = '250';

after(async () => { await terminateMemoryIndexWorker(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, what, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await sleep(50);
  }
  assert.fail(`timed out waiting for ${what}`);
}

function setup(t, owner = 'dashboard pid 999') {
  const memDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-hostlease-'));
  const logs = [];
  const proxy = new MemoryIndexProxy(memDir, { owner, log: (l) => logs.push(l) });
  t.after(async () => {
    await proxy.close();
    fs.rmSync(memDir, { recursive: true, force: true });
    fs.rmSync(memoryIndexDbPath(memDir), { recursive: true, force: true });
  });
  return { memDir, proxy, logs };
}

// A mutation that touches no model: a writer accepts it (nothing to delete, no error); a
// reader refuses it before anything happens.
const mutate = (proxy) => proxy.call('deleteEntity', ['no-such-entity']);
const READONLY = /read-only in this process/;

test('the host takes the writer lease at start, names the dashboard, and releases it on shutdown', async (t) => {
  const { memDir, proxy } = setup(t);
  await proxy.call('getGraphStats'); // starts the child
  await until(() => proxy.status().writer?.role === 'writer', 'writer role');
  const lease = readIndexWriterLease(memDir);
  assert.equal(lease.alive, true);
  assert.match(lease.owner, /^dashboard pid 999 \(memory host pid \d+\)$/);
  assert.equal(lease.pid, proxy.status().pid);
  assert.equal(proxy.status().index.mode, 'writer');
  await mutate(proxy); // a writer accepts it
  await proxy.close();
  assert.equal(fs.existsSync(path.join(memDir, INDEX_WRITER_LOCK_NAME)), false, 'lease released on shutdown');
});

test('a live lease held by someone else: the host is a reader, refuses mutations, and takes over when it is freed', async (t) => {
  const { memDir, proxy } = setup(t);
  const other = acquireIndexWriterLease(memDir, 'cli supervisor pid 7');
  t.after(() => other.release());
  await proxy.call('getGraphStats');
  await until(() => proxy.status().writer?.role === 'reader', 'reader role');
  assert.equal(proxy.status().writer.holder.owner, 'cli supervisor pid 7');
  assert.equal(proxy.status().index.mode, 'reader');
  await assert.rejects(() => mutate(proxy), /read-only in this process.*cli supervisor pid 7/);
  assert.equal(readIndexWriterLease(memDir).owner, 'cli supervisor pid 7', 'the host did not fight for it');
  other.release();
  await until(() => proxy.status().writer?.role === 'writer', 'takeover after release');
  assert.equal(proxy.status().index.mode, 'writer');
  assert.match(readIndexWriterLease(memDir).owner, /memory host pid/);
});

test('lease loss: the host stops writing at once, status says so, and it reacquires later', async (t) => {
  const { memDir, proxy, logs } = setup(t);
  await proxy.call('getGraphStats');
  await until(() => proxy.status().writer?.role === 'writer', 'writer role');
  await mutate(proxy); // a writer accepts it

  // Someone else takes the lease behind the host's back (what a >30 s stall followed by
  // a stale takeover looks like from the host's side: a different token in the file).
  const lockPath = path.join(memDir, INDEX_WRITER_LOCK_NAME);
  fs.writeFileSync(lockPath, JSON.stringify({
    pid: 1234, host: 'x', startedAt: Date.now(), heartbeatAt: Date.now(), owner: 'usurper', token: 'usurper-token',
  }));
  await until(() => proxy.status().writer?.lost === true, 'lost flag in status');
  const w = proxy.status().writer;
  assert.equal(w.role, 'reader');
  assert.equal(w.held, false);
  assert.equal(w.holder.owner, 'usurper');
  assert.equal(proxy.status().index.mode, 'reader');
  await assert.rejects(() => mutate(proxy), /read-only in this process.*usurper/, 'a mutation after onLost is refused');
  assert.ok(logs.some((l) => /WRITER LEASE LOST to usurper/.test(l)), 'loudly logged');
  assert.equal(readIndexWriterLease(memDir).owner, 'usurper', 'the old holder did not take it back from a live holder');

  // The usurper goes away: the host reacquires and is a writer again.
  fs.unlinkSync(lockPath);
  await until(() => proxy.status().writer?.role === 'writer' && proxy.status().writer.lost === false, 'reacquire');
  assert.ok(proxy.status().writer.reacquiredAt);
  await mutate(proxy); // a writer accepts it
});
