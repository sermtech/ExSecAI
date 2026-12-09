/**
 * Compact the memory index store: merge fragments, prune superseded versions.
 *
 * WHY THIS EXISTS AS ITS OWN ENTRY POINT. `MemoryIndex.compactIfDue()` runs
 * compaction inline once enough table-modifying ops have accumulated, and since
 * 2026-09-17 it is actually reachable. But inline compaction alone is not a
 * maintenance strategy: LanceDB's own guidance is that cleanup wants an
 * `older_than` window comfortably longer than a write takes, or concurrent
 * writers collide ("Too many concurrent writers"), and a store that has ALREADY
 * bloated needs one deliberate pass rather than a slow drip.
 *
 * WHAT BLOAT COSTS, measured 2026-09-17 by holding rows constant at 12,000 and
 * varying only how many appends they arrived in:
 *
 *     fragments    vectorSearch    time to write those same rows
 *             1          8.4ms                            337ms
 *            50         11.4ms                            347ms
 *           400         41.0ms                          5,328ms
 *         1,600        125.4ms                         95,091ms
 *
 * Reads degrade 15x and WRITES 282x, and every write appends another fragment --
 * so it compounds instead of settling. The live store reached 10,032 files and
 * 31.5 GB in five days with compaction unreachable.
 *
 * Usage:
 *   node --import tsx/esm scripts/compact-memory-index.js [--data-root=<dir>]
 *                                                        [--retain-days=N]
 *                                                        [--dry-run]
 *
 * REFUSES while a live writer holds MEMORY/.index-writer.lock (the dashboard's
 * memory host does while it runs): stop the dashboard first. Pruning versions a
 * live writer is still staging is the one way this can hurt; the script takes the
 * same lease for its own run, and `deleteUnverified` stays false so it never
 * removes files it cannot account for.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { MemoryIndex, memoryIndexDbPath } from './core/memory-index.js';
import { resolveDataRoot } from './core/data-root.js';
import { terminateMemoryIndexWorker } from './core/embed-worker-client.js';
import { acquireIndexWriterLease } from './core/locks.js';
import { exitOnHelp } from './core/cli-help.js';

const argv = process.argv.slice(2);
exitOnHelp('usage: node --import tsx/esm scripts/compact-memory-index.js [--data-root=<dir>] [--retain-days=N] [--dry-run]', argv);
const flag = (name) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const DRY_RUN = argv.includes('--dry-run');
const RETAIN_DAYS = flag('retain-days') === null ? 7 : Number(flag('retain-days'));

if (!Number.isFinite(RETAIN_DAYS) || RETAIN_DAYS < 0) {
  console.error(`--retain-days must be a non-negative number, got "${flag('retain-days')}"`);
  process.exit(1);
}

const dataRoot = resolveDataRoot({
  codeRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  argv,
});
const memDir = path.join(dataRoot, 'MEMORY');
const dbPath = memoryIndexDbPath(memDir);

/** On-disk file count and byte total -- the thing compaction actually moves. */
function measure(dir) {
  let files = 0;
  let bytes = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { files++; try { bytes += fs.statSync(p).size; } catch { /* raced */ } }
    }
  };
  walk(dir);
  return { files, bytes };
}

const gb = (n) => `${(n / 1073741824).toFixed(2)} GB`;

console.log(`data root   : ${dataRoot}`);
console.log(`store       : ${dbPath}`);
console.log(`retain days : ${RETAIN_DAYS}`);

// A live writer means someone else is mutating this store. Compaction prunes
// versions the writer may still be staging, so REFUSE (the lease is fail-fast) and
// name the holder. Held for the whole run so nothing else can start writing under it.
// A dry run only measures files, so it needs no lease.
if (!DRY_RUN) {
  try {
    const lease = acquireIndexWriterLease(memDir, `compact-memory-index pid ${process.pid}`);
    process.on('exit', () => lease.release());
  } catch (e) {
    if (e.code !== 'INDEX_WRITER_HELD') throw e;
    console.error(`REFUSING to compact: ${e.message}
Stop the holder (or wait for its heartbeat to go stale) and run again.`);
    process.exit(1);
  }
}

if (!fs.existsSync(dbPath)) {
  console.error(`No store at ${dbPath} -- nothing to compact.`);
  process.exit(1);
}

const before = measure(dbPath);
console.log(`before      : ${before.files} files, ${gb(before.bytes)}`);

if (DRY_RUN) {
  console.log('--dry-run: measured only, nothing written.');
  process.exit(0);
}

const idx = new MemoryIndex(memDir);
try {
  // sync() opens the connection. On an unchanged corpus this is the cheap idle
  // path.
  await idx.sync();

  // BIND THE GRAPH TABLES EXPLICITLY. `compact()` skips any table that is null,
  // and sync() only opens the graph tables on SOME paths -- the idle branch does,
  // the changed-files branch defers them to a debounced rebuild 30 seconds later.
  // A short-lived maintenance run therefore compacted one table of three and
  // reported success: the first live pass reclaimed 1,206 files and left
  // relationships.lance's 7,756 completely untouched, which is most of the
  // problem this script exists for.
  if (!idx.entitiesTable) {
    try {
      await idx._openGraphTables();
    } catch (e) {
      console.log(`  (graph tables unavailable, compacting chunks only: ${e.message})`);
    }
  }

  // Row counts are the invariant: compaction reclaims SUPERSEDED versions, so
  // every live row must survive it. A changed count means stop and investigate.
  const rowsBefore = {};
  for (const [name, table] of [['memory_chunks', idx.table], ['entities', idx.entitiesTable], ['relationships', idx.relationshipsTable]]) {
    if (table) rowsBefore[name] = await table.countRows();
  }
  console.log(`rows before : ${JSON.stringify(rowsBefore)}`);

  const t0 = Date.now();
  const stats = await idx.compact({ retainDays: RETAIN_DAYS });
  console.log(`compacted in: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  for (const [name, s] of Object.entries(stats)) {
    console.log(`  ${name.padEnd(15)} versions-removed=${s.oldVersionsRemoved} `
      + `fragments ${s.fragmentsRemoved}->${s.fragmentsAdded} bytes-removed=${gb(s.bytesRemoved)}`);
  }

  const rowsAfter = {};
  for (const [name, table] of [['memory_chunks', idx.table], ['entities', idx.entitiesTable], ['relationships', idx.relationshipsTable]]) {
    if (table) rowsAfter[name] = await table.countRows();
  }
  console.log(`rows after  : ${JSON.stringify(rowsAfter)}`);

  for (const name of Object.keys(rowsBefore)) {
    if (rowsBefore[name] !== rowsAfter[name]) {
      throw new Error(
        `ROW COUNT CHANGED for ${name}: ${rowsBefore[name]} -> ${rowsAfter[name]}. `
        + 'Compaction must only remove superseded versions. Investigate before trusting this store.',
      );
    }
  }

  const after = measure(dbPath);
  console.log(`after       : ${after.files} files, ${gb(after.bytes)}`);
  console.log(`reclaimed   : ${before.files - after.files} files, ${gb(before.bytes - after.bytes)}`);
} finally {
  idx.close();
  try { await terminateMemoryIndexWorker(); } catch { /* already gone */ }
}
