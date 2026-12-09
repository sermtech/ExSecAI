/**
 * READ-ONLY probe of the live MEMORY/.lancedb store.
 *
 * Reports, per table: row count, declared indices, vector dimension, and the
 * wall time of one vectorSearch -- the exact call memory_search /
 * memory_graph_query make. Opens tables and reads; writes nothing, creates no
 * index, runs no sync.
 *
 * Usage: node --import tsx/esm test/manual/_freeze-probe-lancedb.mjs <dbPath>
 */
import * as lancedb from '@lancedb/lancedb';

const dbPath = process.argv[2];
if (!dbPath) throw new Error('usage: _freeze-probe-lancedb.mjs <path to .lancedb>');

let maxLag = 0;
let last = Date.now();
const sampler = setInterval(() => {
  const now = Date.now();
  const lag = now - last - 50;
  if (lag > maxLag) maxLag = lag;
  last = now;
}, 50);

const t0 = Date.now();
const db = await lancedb.connect(dbPath);
console.log(`connect: ${Date.now() - t0}ms`);
const names = await db.tableNames();
console.log(`tables: ${names.join(', ')}\n`);

for (const name of names) {
  const tOpen = Date.now();
  const table = await db.openTable(name);
  const openMs = Date.now() - tOpen;

  const tCount = Date.now();
  const rows = await table.countRows();
  const countMs = Date.now() - tCount;

  let indices = [];
  try { indices = await table.listIndices(); } catch (e) { indices = [{ name: 'ERR ' + e.message }]; }

  const schema = await table.schema();
  const vecField = schema.fields.find(f => f.type && String(f.type).includes('Vector')
    || (f.type && f.type.listSize));
  const dim = vecField && vecField.type && vecField.type.listSize ? vecField.type.listSize : null;

  console.log(`=== ${name} ===`);
  console.log(`  open=${openMs}ms  countRows=${countMs}ms  rows=${rows}`);
  console.log(`  indices: ${indices.map(i => `${i.name}[${i.indexType}]`).join(', ') || '(none)'}`);
  console.log(`  vector dim: ${dim}`);

  if (dim) {
    const vec = new Array(dim).fill(0).map(() => Math.random());
    maxLag = 0; last = Date.now();
    const tSearch = Date.now();
    try {
      const r = await table.vectorSearch(vec).limit(20).toArray();
      console.log(`  vectorSearch(limit 20): ${Date.now() - tSearch}ms  hits=${r.length}  loopBlocked=${maxLag}ms`);
    } catch (e) {
      console.log(`  vectorSearch THREW after ${Date.now() - tSearch}ms: ${e.message}`);
    }
  }
  console.log('');
}
clearInterval(sampler);
