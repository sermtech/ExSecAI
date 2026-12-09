/**
 * READ-ONLY: does the knowledge graph still carry rows attributed to the
 * de-indexed backup directory?
 *
 * Removing `knowledge.backup-2026-08-03` from the indexable set dropped its 259
 * files' CHUNKS, and scheduled a debounced graph rebuild to strip their source
 * attributions -- but that rebuild is on a 30-second timer, and a short-lived
 * maintenance script exits first. This counts what is left.
 *
 * Queries only. Writes nothing.
 *
 * Usage: node test/manual/_freeze-probe-graph-orphans.mjs <dbPath> [needle]
 */
import * as lancedb from '@lancedb/lancedb';

const dbPath = process.argv[2];
const needle = process.argv[3] || 'knowledge.backup-';
if (!dbPath) throw new Error('usage: _freeze-probe-graph-orphans.mjs <dbPath> [needle]');

const db = await lancedb.connect(dbPath);
const names = await db.tableNames();

for (const name of names) {
  if (name === 'memory_chunks') {
    const t = await db.openTable(name);
    const rows = await t.query().limit(500000).toArray();
    const hits = rows.filter((r) => String(r.source || '').includes(needle));
    console.log(`${name.padEnd(15)} rows=${rows.length}  referencing "${needle}": ${hits.length}`);
    continue;
  }
  const t = await db.openTable(name);
  const rows = await t.query().limit(500000).toArray();
  // entities carry `sources`, relationships carry `source_file`; both are JSON arrays.
  const hits = rows.filter((r) => {
    const blob = `${r.sources || ''}${r.source_file || ''}`;
    return blob.includes(needle);
  });
  const only = rows.filter((r) => {
    const blob = `${r.sources || ''}${r.source_file || ''}`;
    if (!blob.includes(needle)) return false;
    // Attributed ONLY to the dead directory -- these are the true orphans.
    try {
      const arr = JSON.parse(r.sources || r.source_file || '[]');
      return Array.isArray(arr) && arr.length > 0 && arr.every((s) => String(s).includes(needle));
    } catch { return false; }
  });
  console.log(`${name.padEnd(15)} rows=${rows.length}  referencing "${needle}": ${hits.length}  attributed ONLY to it: ${only.length}`);
}
