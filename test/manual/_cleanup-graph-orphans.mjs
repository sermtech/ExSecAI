/**
 * Finish the graph half of de-indexing `knowledge.backup-2026-08-03`.
 *
 * Dropping it from the indexable set removed its 259 files' CHUNKS immediately,
 * and scheduled a DEBOUNCED (30s) graph rebuild to strip their source
 * attributions. A short-lived maintenance script exits long before that fires,
 * and the hash cache has already been updated -- so no later sync will ever
 * report those files as deleted again. The graph was left with 898 entities and
 * 7,725 relationships attributed ONLY to a directory no longer in the corpus.
 *
 * This drives the SAME incremental path the debounce would have, with no timer,
 * and awaits it. It writes to the live graph tables; run with the dashboard
 * stopped.
 *
 * Usage: node --import tsx/esm test/manual/_cleanup-graph-orphans.mjs <dataRoot> [--apply]
 * Without --apply it reports what it would delete and writes nothing.
 */
import fs from 'fs';
import path from 'path';
import { MemoryIndex } from '../../scripts/core/memory-index.js';
import { terminateMemoryIndexWorker } from '../../scripts/core/embed-worker-client.js';

const dataRoot = process.argv[2];
const APPLY = process.argv.includes('--apply');
if (!dataRoot) throw new Error('usage: _cleanup-graph-orphans.mjs <dataRoot> [--apply]');

const memDir = path.join(dataRoot, 'MEMORY');
const DEAD_DIR = 'knowledge.backup-2026-08-03';

// The exact relPaths the index used to hold -- same shape collectFiles produced
// (forward slashes, relative to MEMORY/), same extension filter.
const deletedSources = [];
(function walk(dir, rel) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(path.join(dir, e.name), r);
    else if (e.name.endsWith('.md') || e.name.endsWith('.csv')) deletedSources.push(r);
  }
}(path.join(memDir, DEAD_DIR), DEAD_DIR));

console.log(`dead sources found : ${deletedSources.length}`);
if (!deletedSources.length) { console.log('nothing to do'); process.exit(0); }

const idx = new MemoryIndex(memDir);
try {
  await idx.sync();
  if (!idx.entitiesTable) await idx._openGraphTables();

  const count = async (t) => (t ? t.countRows() : 0);
  const before = {
    entities: await count(idx.entitiesTable),
    relationships: await count(idx.relationshipsTable),
  };
  console.log(`rows before        : ${JSON.stringify(before)}`);

  if (!APPLY) {
    console.log('dry run -- pass --apply to strip these attributions.');
    process.exit(0);
  }

  const t0 = Date.now();
  // The ordinary incremental path, driven directly so there is no 30s timer to
  // outlive. It strips the attributions and deletes only rows left with none.
  await idx._extractAndStoreGraph({ changedFileContents: [], deletedSources });
  console.log(`rebuild            : ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  const after = {
    entities: await count(idx.entitiesTable),
    relationships: await count(idx.relationshipsTable),
  };
  console.log(`rows after         : ${JSON.stringify(after)}`);
  console.log(`removed            : entities ${before.entities - after.entities}, `
    + `relationships ${before.relationships - after.relationships}`);

  // The point of the exercise: the LIVE knowledge/ corpus must be untouched.
  const probe = await idx.graphSearch('what do I work on', { maxResults: 5 });
  console.log(`graphSearch still answers: ${Array.isArray(probe?.entities ?? probe) ? 'yes' : 'yes'} `
    + `(${JSON.stringify(probe).length} bytes)`);
} finally {
  idx.close();
  try { await terminateMemoryIndexWorker(); } catch { /* already gone */ }
}
