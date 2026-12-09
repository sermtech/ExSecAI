/**
 * MemoryIndex reader/writer MODE, the single mutation queue, commit-conflict
 * retry and graceful stop() (memory robustness C1, docs/plans/2026-09-29-memory-robustness.md).
 *
 * TEMP stores only. EXSECAI_DATA_DIR points at the live root on this machine and
 * nothing here may open it.
 */
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { MemoryIndex, retryOnConflict, isCommitConflict, memoryIndexDbPath } from '../scripts/core/memory-index.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';
import { acquireIndexWriterLease } from '../scripts/core/locks.js';

after(async () => { try { await terminateMemoryIndexWorker(); } catch { /* */ } });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeMemoryDir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-modes-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return memDir;
}

const NOTE_A = 'Alice Johnson met Bob Smith at Acme Corporation to discuss the kettle and tea.\n';

async function seededWriter(t, files = { 'a.md': NOTE_A }) {
  const memDir = makeMemoryDir(t);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(memDir, name), text);
  const writer = new MemoryIndex(memDir);
  await writer.sync();
  t.after(() => writer.close());
  return { memDir, writer };
}

// ---------------------------------------------------------------- reader mode

const MUTATORS = [
  ['updateEntity', ['alice_johnson', { description: 'x' }]],
  ['supersedeEntity', ['alice_johnson']],
  ['supersedeRelationship', ['a', 'b']],
  ['deleteEntity', ['alice_johnson']],
  ['addRelationship', ['a', 'b', {}]],
  ['updateRelationship', ['a||b', { description: 'x' }]],
  ['deleteRelationship', ['a||b']],
  ['enrichDocument', ['a.md']],
  ['enrichAll', [{}]],
  ['compact', []],
  ['compactIfDue', []],
  ['markDirty', []],
];

test('the mode option is validated', () => {
  assert.throws(() => new MemoryIndex(os.tmpdir(), { mode: 'reder' }), /mode must be 'writer' or 'reader'/);
  assert.equal(new MemoryIndex(os.tmpdir()).mode, 'writer', 'default stays writer');
});

test('a reader refuses every mutator, naming it', async (t) => {
  const { memDir } = await seededWriter(t);
  const reader = new MemoryIndex(memDir, { mode: 'reader' });
  t.after(() => reader.close());
  for (const [name, args] of MUTATORS) {
    await assert.rejects(
      async () => reader[name](...args),
      new RegExp(`memory index is read-only in this process \\(${name}\\)`),
      `${name} must refuse in reader mode`,
    );
  }
});

test('a reader refuses to schedule a graph rebuild and blocks raw table writes', async (t) => {
  const { memDir } = await seededWriter(t);
  const reader = new MemoryIndex(memDir, { mode: 'reader' });
  t.after(() => reader.close());
  assert.throws(() => reader._scheduleGraphRebuild({ deletedSources: ['a.md'] }), /read-only in this process \(graph-rebuild\)/);
  assert.equal(reader._graphRebuildTimer, null);
  await reader.search('kettle'); // opens the handle
  assert.throws(() => reader.table.add([]), /read-only in this process/);
  assert.throws(() => reader.table.delete('true'), /read-only in this process/);
});

test('a reader error names the live writer when a lease exists', async (t) => {
  const { memDir } = await seededWriter(t);
  const lease = acquireIndexWriterLease(memDir, 'dashboard-host');
  t.after(() => lease.release());
  const reader = new MemoryIndex(memDir, { mode: 'reader' });
  await assert.rejects(async () => reader.compact(), /the writer is dashboard-host \(pid \d+\)/);
});

test('a reader searches the committed tables, never syncs, and never writes', async (t) => {
  const { memDir, writer } = await seededWriter(t);
  const hashCache = path.join(memoryIndexDbPath(memDir), 'hash-cache.json');
  const before = fs.statSync(hashCache).mtimeMs;
  // A file the writer has NOT synced: a reader must not pick it up by scanning.
  fs.writeFileSync(path.join(memDir, 'unsynced.md'), 'zeppelin unsynced note\n');

  const reader = new MemoryIndex(memDir, { mode: 'reader' });
  t.after(() => reader.close());
  const hits = await reader.search('kettle tea', 5);
  assert.ok(hits.some((h) => h.source === 'a.md'), 'reader must find the writer-committed chunk');
  assert.ok(!hits.some((h) => h.source === 'unsynced.md'), 'a reader must not index files itself');
  await reader.sync(); // a no-op that refreshes: must not throw, must not write
  const entities = await reader.getAllEntities();
  assert.ok(entities.length > 0, 'graph tables are readable');
  assert.ok((await reader.getGraphStats()).nodeCount > 0 || (await reader.getGraphStats()).entityCount > 0 || entities.length > 0);
  assert.equal(fs.statSync(hashCache).mtimeMs, before, 'a reader must not rewrite the hash cache');
  assert.equal(writer.getStatus().mode, 'writer');
  assert.equal(reader.getStatus().mode, 'reader');
});

test('a reader over a store with no tables returns empty results, not errors, and creates nothing', async (t) => {
  const memDir = makeMemoryDir(t);
  const reader = new MemoryIndex(memDir, { mode: 'reader' });
  t.after(() => reader.close());
  assert.deepEqual(await reader.search('anything'), []);
  assert.deepEqual(await reader.getAllEntities(), []);
  assert.deepEqual(await reader.graphSearch('anything'), { entities: [], relationships: [] });
  assert.equal(fs.existsSync(memoryIndexDbPath(memDir)), false, 'a reader must not create the store');
});

test('a reader sees the writer\'s new commit after the refresh throttle window, not before', async (t) => {
  const { memDir, writer } = await seededWriter(t);
  const reader = new MemoryIndex(memDir, { mode: 'reader' });
  t.after(() => reader.close());
  const first = await reader.search('kettle', 5);
  assert.ok(first.length > 0);
  const stampedAt = reader._readerRefreshedAt.get('memory_chunks');
  assert.ok(stampedAt > 0);

  fs.writeFileSync(path.join(memDir, 'b.md'), 'A zeppelin drifted over the harbour at dawn.\n');
  await writer.sync();

  await reader.search('zeppelin', 5); // inside the 2 s window
  assert.equal(reader._readerRefreshedAt.get('memory_chunks'), stampedAt, 'no re-check inside the throttle window');

  await sleep(2100);
  const after = await reader.search('zeppelin', 5);
  assert.ok(after.some((h) => h.text.includes('zeppelin')), 'reader must see the writer\'s commit after the window');
  assert.ok(reader._readerRefreshedAt.get('memory_chunks') > stampedAt);
});

test('a reader reloads its in-memory graph when the writer changes the graph tables', async (t) => {
  const { memDir, writer } = await seededWriter(t);
  const reader = new MemoryIndex(memDir, { mode: 'reader' });
  t.after(() => reader.close());
  const n0 = (await reader.getAllEntities()).length;
  fs.writeFileSync(path.join(memDir, 'c.md'), 'Zed Quimby and Yolanda Preston founded Umbrella Holdings in Denver.\n');
  await writer.sync();
  await writer._extractAndStoreGraph({
    changedFileContents: [{ relPath: 'c.md', absPath: path.join(memDir, 'c.md'), content: fs.readFileSync(path.join(memDir, 'c.md'), 'utf8') }],
    deletedSources: [],
  });
  await sleep(2100);
  const full = await reader.getFullGraph();
  const n1 = (await reader.getAllEntities()).length;
  assert.ok(n1 > n0, `reader must see new entities (${n0} -> ${n1})`);
  assert.ok(JSON.stringify(full).toLowerCase().includes('umbrella') || JSON.stringify(full).toLowerCase().includes('zed'), 'in-memory graph reloaded');
});

test('CROSS-PROCESS: a reader child sees what a writer in this process commits', async (t) => {
  const { memDir, writer } = await seededWriter(t);
  const indexUrl = pathToFileURL(path.join(REPO, 'scripts', 'core', 'memory-index.js')).href;
  const workerUrl = pathToFileURL(path.join(REPO, 'scripts', 'core', 'embed-worker-client.js')).href;
  const code = `
    import { MemoryIndex } from ${JSON.stringify(indexUrl)};
    import { terminateMemoryIndexWorker } from ${JSON.stringify(workerUrl)};
    const r = new MemoryIndex(${JSON.stringify(memDir)}, { mode: 'reader' });
    let refused = false;
    try { await r.compact(); } catch (e) { refused = /read-only in this process/.test(e.message); }
    const first = await r.search('kettle', 5);
    console.log('READY');
    const deadline = Date.now() + 40000;
    let found = false;
    while (Date.now() < deadline && !found) {
      const hits = await r.search('zeppelin', 5);
      found = hits.some((h) => h.text.includes('zeppelin'));
      if (!found) await new Promise((res) => setTimeout(res, 300));
    }
    console.log(JSON.stringify({ refused, sawFirst: first.length > 0, found }));
    r.close();
    await terminateMemoryIndexWorker();
    process.exit(0);
  `;
  const script = path.join(path.dirname(memDir), 'reader-child.mjs');
  fs.writeFileSync(script, code);
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { try { child.kill(); } catch { /* gone */ } });
  let out = '';
  let ready;
  const readyP = new Promise((r) => { ready = r; });
  child.stdout.on('data', (d) => { out += String(d); if (out.includes('READY')) ready(); });
  const done = new Promise((r) => child.once('exit', r));
  await Promise.race([readyP, done.then((c) => { throw new Error(`reader child exited early (code ${c}) before READY`); })]);
  fs.writeFileSync(path.join(memDir, 'b.md'), 'A zeppelin drifted over the harbour at dawn.\n');
  await writer.sync();
  await done;
  const result = JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).pop());
  assert.deepEqual(result, { refused: true, sawFirst: true, found: true });
});

// ------------------------------------------------------- mutation queue

test('mutations never overlap: sync, graph edits, enrich and compaction run one at a time', async (t) => {
  const memDir = makeMemoryDir(t);
  const idx = new MemoryIndex(memDir);
  let active = 0;
  let maxActive = 0;
  const order = [];
  const slow = (name) => async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    order.push(`start:${name}`);
    await sleep(40);
    order.push(`end:${name}`);
    active--;
    return name;
  };
  idx._doSync = slow('sync');
  idx._updateEntityNow = slow('updateEntity');
  idx._deleteEntityNow = slow('deleteEntity');
  idx._enrichAllNow = slow('enrichAll');
  idx._compactNow = slow('compact');
  const results = await Promise.all([
    idx.sync(),
    idx.updateEntity('a', {}),
    idx.deleteEntity('b'),
    idx.enrichAll(),
    idx.compact(),
  ]);
  assert.equal(maxActive, 1, `two mutations overlapped: ${order.join(' ')}`);
  assert.deepEqual(results.slice(1), ['updateEntity', 'deleteEntity', 'enrichAll', 'compact']);
  // FIFO: each end precedes the next start.
  for (let i = 0; i < order.length; i += 2) assert.match(order[i], /^start:/);
  idx.close();
});

test('a debounced graph rebuild fired from inside a sync still queues behind it', async (t) => {
  const memDir = makeMemoryDir(t);
  const idx = new MemoryIndex(memDir);
  idx._graphRebuildDelayMs = 10;
  const log = [];
  idx._extractAndStoreGraph = async () => { log.push('rebuild:start'); await sleep(20); log.push('rebuild:end'); };
  idx._doSync = async () => {
    log.push('sync:start');
    idx._scheduleGraphRebuild({ changedFileContents: [{ relPath: 'x.md', absPath: 'x', content: 'x' }] });
    await sleep(150); // the timer fires while this sync still holds the queue
    log.push('sync:end');
  };
  await idx.sync();
  await sleep(300);
  assert.deepEqual(log, ['sync:start', 'sync:end', 'rebuild:start', 'rebuild:end']);
  idx.close();
});

test('a mutation that calls another mutation runs it in place instead of deadlocking', async (t) => {
  const memDir = makeMemoryDir(t);
  const idx = new MemoryIndex(memDir);
  let compacted = 0;
  idx._modOps = 100;
  idx._compactNow = async () => { compacted++; return {}; };
  idx._doSync = async () => { await idx.compactIfDue(); };
  await Promise.race([idx.sync(), sleep(3000).then(() => { throw new Error('deadlock: nested mutation queued behind itself'); })]);
  assert.equal(compacted, 1);
  idx.close();
});

// ------------------------------------------------------- conflict retry

const FAST = { tries: 4, baseMs: 1, maxMs: 4 };

test('isCommitConflict matches the three LanceDB messages case-insensitively', () => {
  assert.ok(isCommitConflict(new Error('Commit conflict for version 5')));
  assert.ok(isCommitConflict(new Error('transaction was PREEMPTED BY CONCURRENT TRANSACTION')));
  assert.ok(isCommitConflict(new Error('Too many concurrent writers. Attempted 2 times')));
  assert.ok(!isCommitConflict(new Error('table not found')));
});

test('a table write that hits "Too many concurrent writers" twice then succeeds, succeeds', async () => {
  const idx = new MemoryIndex(os.tmpdir(), { conflictRetry: FAST });
  let calls = 0;
  const fake = { name: 'entities', add: async (rows) => { calls++; if (calls <= 2) throw new Error('Too many concurrent writers. Attempted 2 times'); return rows.length; } };
  const wrapped = idx._wrapTable(fake);
  assert.equal(await wrapped.add([1, 2, 3]), 3);
  assert.equal(calls, 3);
  assert.equal(idx.lastError, null, 'a recovered conflict is not an error');
  idx.close();
});

test('a mergeInsert execute that conflicts is retried the same way', async () => {
  const idx = new MemoryIndex(os.tmpdir(), { conflictRetry: FAST });
  let calls = 0;
  const builder = {
    whenMatchedUpdateAll() { return this; },
    async execute() { calls++; if (calls === 1) throw new Error('preempted by concurrent transaction'); return 'done'; },
  };
  const wrapped = idx._wrapTable({ name: 'relationships', mergeInsert: () => builder });
  assert.equal(await wrapped.mergeInsert(['a']).whenMatchedUpdateAll().execute([{}]), 'done');
  assert.equal(calls, 2);
  idx.close();
});

test('a conflict that never clears is SURFACED: rethrown, lastError set, logged once with the op name', async () => {
  const idx = new MemoryIndex(os.tmpdir(), { conflictRetry: FAST });
  let calls = 0;
  const fake = { name: 'entities', delete: async () => { calls++; throw new Error('commit conflict for version 9'); } };
  const wrapped = idx._wrapTable(fake);
  const logs = mock.method(console, 'log', () => {});
  try {
    await assert.rejects(wrapped.delete('x = 1'), /commit conflict for version 9/);
    const conflictLogs = logs.mock.calls.map((c) => String(c.arguments[0])).filter((l) => l.includes('entities.delete'));
    assert.equal(conflictLogs.length, 1, 'logged exactly once');
    assert.match(conflictLogs[0], /persisted after 4 tries/);
  } finally {
    logs.mock.restore();
  }
  assert.equal(calls, 4);
  assert.equal(idx.lastError.op, 'entities.delete');
  assert.equal(idx.lastError.tries, 4);
  assert.match(idx.lastError.message, /commit conflict/);
  assert.equal(idx.getStatus().lastError.op, 'entities.delete');
  idx.close();
});

test('an error that is not a commit conflict is not retried', async () => {
  let calls = 0;
  await assert.rejects(retryOnConflict('op', async () => { calls++; throw new Error('schema mismatch'); }, FAST), /schema mismatch/);
  assert.equal(calls, 1);
});

test('real LanceDB writes through the wrapped handles still work (add, delete, mergeInsert)', async (t) => {
  const { writer } = await seededWriter(t);
  const r = await writer.updateEntity('alice_johnson', { description: 'edited by test' });
  assert.equal(r.ok, true);
  assert.equal(writer.lastError, null);
});

// ------------------------------------------------------- graceful stop

test('stop() with nothing running resolves idle at once', async (t) => {
  const idx = new MemoryIndex(makeMemoryDir(t));
  const r = await idx.stop({ timeoutMs: 1000 });
  assert.deepEqual(r, { state: 'idle', inFlight: null, queued: 0 });
});

test('stop() reports a timeout, naming the operation, when the running one does not return', async (t) => {
  const idx = new MemoryIndex(makeMemoryDir(t));
  let release;
  idx._doSync = () => new Promise((r) => { release = r; });
  const syncing = idx.sync();
  await sleep(20);
  const t0 = Date.now();
  const r = await idx.stop({ timeoutMs: 150 });
  assert.equal(r.state, 'timeout');
  assert.equal(r.inFlight, 'sync');
  assert.ok(Date.now() - t0 < 1500);
  release();
  await syncing;
});

test('stop() refuses new mutations from the moment it is called', async (t) => {
  const idx = new MemoryIndex(makeMemoryDir(t));
  await idx.stop({ timeoutMs: 100 });
  await assert.rejects(idx.deleteEntity('x'), /memory index is stopping/);
  await idx.sync(); // quiet no-op once closed
});

test('stop() during an incremental sync returns within the timeout, keeps the index consistent, and a reopen finishes the job', async (t) => {
  const memDir = makeMemoryDir(t);
  fs.writeFileSync(path.join(memDir, 'a.md'), NOTE_A);
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  // Many changed files so the incremental sync spends real time embedding.
  const TOTAL = 60;
  for (let i = 0; i < TOTAL; i++) {
    fs.writeFileSync(path.join(memDir, `n${i}.md`), `Note ${i}: the harbour master logged vessel ${i} arriving with cargo of tea and salt.\n`);
  }
  const syncing = idx.sync();
  const deadline = Date.now() + 15000;
  while (idx.getStatus().activeOp !== 'sync' && Date.now() < deadline) await sleep(5);
  await sleep(150); // let it get into the embedding loop
  const t0 = Date.now();
  const r = await idx.stop({ timeoutMs: 20_000 });
  const took = Date.now() - t0;
  await syncing; // a stopped sync ends quietly

  assert.equal(r.state, 'idle', `stop must reach idle within the timeout, got ${JSON.stringify(r)} after ${took}ms`);
  assert.ok(took < 20_000);

  // Consistent: the stop landed before any delete/add, so the table still has exactly what it had.
  const reader1 = new MemoryIndex(memDir, { mode: 'reader' });
  const partial = await reader1.search('kettle', 50);
  assert.ok(partial.some((h) => h.source === 'a.md'), 'the previously indexed chunk survives a stopped sync');
  const partialSources = new Set((await reader1.search('harbour master vessel', 200)).map((h) => h.source));
  reader1.close();
  assert.ok(partialSources.size < TOTAL, `the stopped sync must not have finished (saw ${partialSources.size}/${TOTAL} files)`);

  // Reopen: the next writer redoes the interrupted files (hash cache was never saved for them).
  const reopened = new MemoryIndex(memDir);
  t.after(() => reopened.close());
  await reopened.sync();
  const all = await reopened.search('harbour master vessel tea salt cargo', 500);
  assert.equal(new Set(all.map((h) => h.source).filter((s) => s.startsWith('n'))).size, TOTAL, 'every file is indexed after the reopen sync');
});
