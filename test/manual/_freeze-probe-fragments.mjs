/**
 * Does FRAGMENT COUNT -- not row count -- drive LanceDB query cost?
 *
 * This is the variable that grows daily in the live store, because
 * compactIfDue() is structurally unreachable. Live: relationships = 74,082 rows
 * across 7,756 files, searching in 175ms; entities = 12,833 rows across 1,023
 * files, searching in 17.8ms. Same engine, 10x the time, 7.6x the files.
 *
 * Holds ROWS CONSTANT and varies only how many appends they arrived in, then
 * times a vector search and an FTS index build on each.
 *
 * Synthetic tables in os.tmpdir(). The live store is never written to.
 *
 * Usage: node test/manual/_freeze-probe-fragments.mjs [fragmentCounts...]
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as lancedb from '@lancedb/lancedb';

const ARGS = process.argv.slice(2).map(Number).filter(Boolean);
const FRAG_COUNTS = ARGS.length ? ARGS : [1, 50, 400, 1600];
const ROWS = 12000;
const DIM = 64;

const row = (i) => ({
  id: `e${i}`,
  description: `entity ${i} meeting invoice calendar project deadline budget contact`,
  vector: Array.from({ length: DIM }, (_, d) => ((i * 31 + d * 7) % 100) / 100),
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'frag-probe-'));
const db = await lancedb.connect(root);

console.log(`holding ${ROWS} rows constant, varying only how many appends they arrived in`);
console.log('');
console.log('fragments   build      files on disk   vectorSearch   FTS createIndex');

for (const frags of FRAG_COUNTS) {
  const per = Math.ceil(ROWS / frags);
  const name = `f${frags}`;

  const t0 = Date.now();
  let table = null;
  for (let f = 0; f < frags; f++) {
    const batch = [];
    for (let i = f * per; i < Math.min((f + 1) * per, ROWS); i++) batch.push(row(i));
    if (!batch.length) break;
    if (!table) table = await db.createTable(name, batch, { mode: 'overwrite' });
    else await table.add(batch);
  }
  const buildMs = Date.now() - t0;

  const files = fs.readdirSync(path.join(root, `${name}.lance`), { recursive: true }).length;

  // vector search, averaged over 5
  const probe = Array.from({ length: DIM }, () => Math.random());
  let vms = 0;
  for (let i = 0; i < 5; i++) {
    const t = Date.now();
    await table.vectorSearch(probe).limit(20).toArray();
    vms += Date.now() - t;
  }

  const tf = Date.now();
  await table.createIndex('description', { config: lancedb.Index.fts(), replace: true });
  const ftsMs = Date.now() - tf;

  console.log(`${String(frags).padEnd(11)} ${String(buildMs + 'ms').padEnd(10)} ${String(files).padEnd(15)} `
    + `${String((vms / 5).toFixed(1) + 'ms').padEnd(14)} ${ftsMs}ms`);
}

console.log('');
console.log('Live store for comparison: entities 1,023 files / 17.8ms search;');
console.log('relationships 7,756 files / 175ms search; 10,032 files total, 31.5 GB,');
console.log('grown from nothing since 2026-09-13 with compaction never firing.');

fs.rmSync(root, { recursive: true, force: true });
