/**
 * READ-ONLY probe: does a LanceDB search leak OS handles in proportion to the
 * store's fragment count?
 *
 * This is the competing hypothesis to the chokidar watcher: the live store grew
 * to 10,032 files / 31.5 GB in five days, and a native reader that opens
 * fragments per scan without closing them would leak linearly per query --
 * which would match the reported onset far better than a static watcher cost.
 *
 * Connects, opens each table, then runs N vectorSearch calls, sampling this
 * process's own Windows HandleCount at every step. Opens and reads only.
 * Writes nothing, creates no index, runs no sync.
 *
 * Usage: node test/manual/_freeze-probe-lancedb-handles.mjs <dbPath> [n]
 */
import { execSync } from 'child_process';
import * as lancedb from '@lancedb/lancedb';

const dbPath = process.argv[2];
const N = Number(process.argv[3] || 20);
if (!dbPath) throw new Error('usage: _freeze-probe-lancedb-handles.mjs <dbPath> [n]');

const h = () => Number(execSync(
  `powershell -NoProfile -Command "(Get-Process -Id ${process.pid}).HandleCount"`,
  { encoding: 'utf8' },
).trim());

const mark = (label, extra = '') => console.log(`${String(h()).padStart(7)}  ${label}${extra}`);

console.log('handles  step');
mark('baseline (node started)');

const db = await lancedb.connect(dbPath);
mark('after connect');

const names = await db.tableNames();
mark('after tableNames', `  [${names.join(', ')}]`);

const tables = [];
for (const name of names) {
  const t = await db.openTable(name);
  const rows = await t.countRows();
  tables.push({ name, t, rows });
  mark(`after openTable ${name}`, `  rows=${rows}`);
}

// Pick the table with a vector column and hammer it.
for (const { name, t } of tables) {
  const schema = await t.schema();
  const vecField = schema.fields.find((f) => f.type && f.type.listSize);
  if (!vecField) { console.log(`        (${name}: no vector column, skipped)`); continue; }
  const dim = vecField.type.listSize;

  const before = h();
  let ms = 0;
  for (let i = 0; i < N; i++) {
    const vec = new Array(dim).fill(0).map(() => Math.random());
    const t0 = Date.now();
    await t.vectorSearch(vec).limit(20).toArray();
    ms += Date.now() - t0;
  }
  const after = h();
  console.log('');
  console.log(`${name}: ${N} vectorSearch calls, dim=${dim}`);
  console.log(`  handles ${before} -> ${after}   delta=${after - before}   per search=${((after - before) / N).toFixed(2)}`);
  console.log(`  avg search time = ${(ms / N).toFixed(1)}ms`);
}

console.log('');
console.log('VERDICT: a per-search handle delta near 0 clears LanceDB as the leak;');
console.log('a delta that scales with N confirms it.');
