/**
 * Compaction gate: MemoryIndex must reclaim the dataset versions its own
 * writes create.
 *
 * Nothing in memory-index.js ever called LanceDB's optimize(), so every
 * mergeInsert, delete and createIndex left its superseded version and index
 * directory on disk permanently. Measured on the live store 2026-09-03: a
 * 6.9 MB markdown corpus had grown a multi-gigabyte store, with
 * relationships.lance holding 41,921 manifest versions against
 * entities.lance's 229.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { MemoryIndex, memoryIndexDbPath } from '../scripts/core/memory-index.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';

after(async () => { try { await terminateMemoryIndexWorker(); } catch { /* */ } });

function makeMemoryDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-compact-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });
  return memDir;
}

/** Manifest files on disk are the ground truth for "how many versions exist". */
function versionCount(memDir, table) {
  const dir = path.join(memoryIndexDbPath(memDir), `${table}.lance`, '_versions');
  try { return fs.readdirSync(dir).length; } catch { return 0; }
}

test('compact() prunes superseded dataset versions it created', async () => {
  const memDir = makeMemoryDir();
  const idx = new MemoryIndex(memDir);

  // Each edit + sync writes a delete and an add against memory_chunks, so
  // versions accumulate. Six rounds is enough to be unambiguous without
  // paying for a large corpus.
  fs.writeFileSync(path.join(memDir, 'a.md'), 'the kettle boils water for tea\n');
  await idx.sync();
  for (let i = 0; i < 6; i++) {
    fs.writeFileSync(path.join(memDir, 'a.md'), `the kettle boils water for tea, revision ${i}\n`);
    await idx.sync();
  }

  const before = versionCount(memDir, 'memory_chunks');
  assert.ok(before > 1, `expected accumulated versions before compaction, got ${before}`);

  // retainDays: 0 prunes everything except the current version.
  const stats = await idx.compact({ retainDays: 0 });
  const after_ = versionCount(memDir, 'memory_chunks');

  assert.ok(
    after_ < before,
    `compaction must reclaim versions: ${before} before, ${after_} after`,
  );
  assert.ok(stats.memory_chunks, 'stats must be reported per table');
  assert.ok(
    stats.memory_chunks.oldVersionsRemoved > 0,
    `expected oldVersionsRemoved > 0, got ${JSON.stringify(stats.memory_chunks)}`,
  );

  // The index must still answer after being compacted -- pruning versions
  // must not cost us the current data.
  const results = await idx.search('kettle', 3);
  assert.ok(results.length > 0, 'search must still work after compaction');

  idx.close();
});

/**
 * Orphaned relationships must be deleted in batches, not one call per edge.
 *
 * Forensics on the live store 2026-09-03: 41,733 of relationships.lance's
 * 41,942 transactions were single-pair deletes issued by a per-row loop, one
 * rebuild alone emitting 7,359 of them, with `_deletions/` grown to 35,804
 * arrow files. The entities table does the same job with one batched
 * `entity_id IN (...)` and had accrued 229 versions over the same window.
 */
test('_deleteRelationshipPairs batches deletes instead of one call per edge', async () => {
  const memDir = makeMemoryDir();
  const idx = new MemoryIndex(memDir);

  const predicates = [];
  idx.relationshipsTable = {
    delete: async (predicate) => { predicates.push(predicate); },
  };

  const pairs = Array.from({ length: 450 }, (_, i) => ({ source: `a${i}`, target: `b${i}` }));
  const ops = await idx._deleteRelationshipPairs(pairs);

  assert.strictEqual(ops, 3, '450 pairs at batch size 200 must be 3 delete calls');
  assert.strictEqual(predicates.length, 3);
  assert.ok(predicates[0].includes(' OR '), 'a batch predicate must OR its pairs together');
  assert.strictEqual(
    (predicates[0].match(/source_entity = /g) || []).length,
    200,
    'the first batch must carry 200 pairs',
  );
  // The escaping contract still has to hold inside a batch.
  const [op] = [await idx._deleteRelationshipPairs([{ source: "o'brien", target: 'x' }])];
  assert.strictEqual(op, 1);
  assert.ok(predicates[3].includes("o''brien"), 'single quotes must stay SQL-escaped');

  idx.close();
});

test('compactIfDue holds off until the operation threshold is reached', async () => {
  const memDir = makeMemoryDir();
  const idx = new MemoryIndex(memDir);
  fs.writeFileSync(path.join(memDir, 'a.md'), 'a single short note about tea\n');
  await idx.sync();

  let compactCalls = 0;
  idx.compact = async () => { compactCalls++; return {}; };

  idx._modOps = 0;
  assert.strictEqual(await idx.compactIfDue(), null, 'must not compact with no pending ops');
  assert.strictEqual(compactCalls, 0);

  idx._modOps = 19;
  assert.strictEqual(await idx.compactIfDue(), null, 'must not compact below the threshold');
  assert.strictEqual(compactCalls, 0);

  idx._modOps = 20;
  await idx.compactIfDue();
  assert.strictEqual(compactCalls, 1, 'must compact once the threshold is reached');

  idx.close();
});

test('compactIfDue defers while a graph rebuild is pending or in flight', async () => {
  const memDir = makeMemoryDir();
  const idx = new MemoryIndex(memDir);
  fs.writeFileSync(path.join(memDir, 'a.md'), 'a single short note about tea\n');
  await idx.sync();

  let compactCalls = 0;
  idx.compact = async () => { compactCalls++; return {}; };
  idx._modOps = 100;

  // A debounced rebuild is scheduled: compaction and an UPSERT storm against
  // the same tables must not overlap.
  idx._graphRebuildTimer = setTimeout(() => {}, 60_000);
  assert.strictEqual(await idx.compactIfDue(), null, 'must defer while a rebuild is pending');
  clearTimeout(idx._graphRebuildTimer);
  idx._graphRebuildTimer = null;

  idx._currentRebuildAbort = new AbortController();
  assert.strictEqual(await idx.compactIfDue(), null, 'must defer while a rebuild is in flight');
  idx._currentRebuildAbort = null;

  assert.strictEqual(compactCalls, 0, 'compact must not have run while deferred');

  await idx.compactIfDue();
  assert.strictEqual(compactCalls, 1, 'must run once the rebuild window is clear');

  idx.close();
});

/**
 * DEFERRING IS NOT SKIPPING, and until 2026-09-17 it was.
 *
 * compactIfDue had exactly one caller, at the end of _doSync, and both branches
 * that reach it are dead ends:
 *   - nothing changed -> _doSync returns early and never reaches the call;
 *   - something changed -> _scheduleGraphRebuild sets _graphRebuildTimer three
 *     lines earlier, and compactIfDue's own guard then bails on that timer.
 * So compaction deferred on every sync that had work and was unreachable on
 * every sync that did not. Measured consequence on the live root: MEMORY/.lancedb
 * was rebuilt on 2026-09-13 and reached 10,032 files / 31.5 GB in five days,
 * with 2,425 unreclaimed version manifests on relationships.lance alone.
 *
 * Fragment count is not cosmetic. Holding rows constant at 12,000 and varying
 * only how many appends they arrived in: 1 fragment searched in 8.4ms and took
 * 337ms to write, 1,600 fragments searched in 125.4ms and took 95,091ms to
 * write. Reads degrade 15x and WRITES 282x, and every write adds a fragment --
 * so the cost compounds rather than settling.
 */
test('compaction runs once the graph rebuild that deferred it has finished', async (t) => {
  const memDir = makeMemoryDir();
  const idx = new MemoryIndex(memDir);

  let compactCalls = 0;
  idx.compact = async () => { compactCalls++; return {}; };
  idx._extractAndStoreGraph = async () => { /* the rebuild itself is not under test */ };
  idx._modOps = 100;

  t.mock.timers.enable({ apis: ['setTimeout'] });
  idx._scheduleGraphRebuild({ changedFileContents: [{ relPath: 'a.md', content: 'tea' }] });

  // Correct so far: the UPSERT storm and compaction must not overlap.
  assert.strictEqual(await idx.compactIfDue(), null, 'must defer while the rebuild is pending');
  assert.strictEqual(compactCalls, 0);

  // The debounce fires, the rebuild runs and settles. THAT is the moment the
  // guard is genuinely clear, and the moment nothing used to look again.
  t.mock.timers.tick(30_000);
  t.mock.timers.reset();
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));

  assert.strictEqual(
    compactCalls, 1,
    'the rebuild that deferred compaction must hand it back when it finishes',
  );

  idx.close();
});

test('an idle sync still flushes a compaction backlog', async () => {
  const memDir = makeMemoryDir();
  fs.writeFileSync(path.join(memDir, 'a.md'), 'the kettle boils water for tea\n');
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  let compactCalls = 0;
  idx.compact = async () => { compactCalls++; return {}; };
  idx._modOps = 100;
  // Isolate the early-return path: the rebuild guard is the OTHER test's subject.
  if (idx._graphRebuildTimer) {
    clearTimeout(idx._graphRebuildTimer);
    idx._graphRebuildTimer = null;
  }

  // Nothing changed on disk. This used to return before reaching compactIfDue,
  // so a backlog accrued by earlier syncs could never be worked off at rest --
  // which is precisely when it is safe to.
  await idx.sync();

  assert.strictEqual(compactCalls, 1, 'an idle sync must work off the backlog');

  idx.close();
});
