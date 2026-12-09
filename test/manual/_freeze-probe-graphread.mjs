/**
 * READ-ONLY probe of the suspected dashboard wedge.
 *
 * memory-index.js#_runIncrementalGraphRebuild reads the ENTIRE graph tables on
 * every debounced rebuild, regardless of diff size:
 *     entitiesTable.query().limit(100000).toArray()       (12,833 rows)
 *     relationshipsTable.query().limit(500000).toArray()  (74,082 rows)
 * then walks each result in an un-yielded `for` loop doing an object spread and
 * a JSON.parse per row. This reproduces exactly that, against the live store,
 * while sampling event-loop lag -- because whatever this blocks for is time the
 * dashboard cannot answer HTTP.
 *
 * It ALSO keeps an HTTP server up and pings it throughout, so the result is
 * stated in the user's own terms: does the web UI stop loading?
 *
 * Queries and reads only. Writes nothing, creates no index, runs no sync.
 *
 * Usage: node test/manual/_freeze-probe-graphread.mjs <dbPath>
 */
import http from 'http';
import * as lancedb from '@lancedb/lancedb';

const dbPath = process.argv[2];
if (!dbPath) throw new Error('usage: _freeze-probe-graphread.mjs <dbPath>');

const parseJsonArray = (v) => {
  if (!v) return [];
  try { return JSON.parse(v); } catch { return []; }
};

const server = http.createServer((req, res) => res.end('ok'));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

let phase = 'idle';
const samples = [];
const pinger = setInterval(() => {
  const t0 = Date.now();
  http.get({ host: '127.0.0.1', port }, (res) => {
    res.resume();
    res.on('end', () => samples.push({ phase, ms: Date.now() - t0 }));
  }).on('error', () => samples.push({ phase, ms: -1 }));
}, 250);

let maxLag = 0;
let last = Date.now();
const lagger = setInterval(() => {
  const now = Date.now();
  const lag = now - last - 50;
  if (lag > maxLag) maxLag = lag;
  last = now;
}, 50);

const worst = (p) => {
  const s = samples.filter((x) => x.phase === p).map((x) => x.ms);
  if (!s.length) return 'no samples';
  return `n=${s.length} max=${Math.max(...s)}ms`;
};

const db = await lancedb.connect(dbPath);
const names = await db.tableNames();
await new Promise((r) => setTimeout(r, 2000));
console.log(`HTTP while idle: ${worst('idle')}`);

for (const name of names) {
  if (name === 'memory_chunks') continue; // not read by the graph rebuild path
  const table = await db.openTable(name);
  const limit = name === 'relationships' ? 500000 : 100000;

  phase = name;
  maxLag = 0; last = Date.now();

  const tQuery = Date.now();
  const rows = await table.query().limit(limit).toArray();
  const queryMs = Date.now() - tQuery;
  const lagAfterQuery = maxLag;

  maxLag = 0; last = Date.now();
  const tLoop = Date.now();
  const map = new Map();
  for (const r of rows) {
    map.set(r.entity_id || `${r.source_entity}|${r.target_entity}`,
      { ...r, sources: parseJsonArray(r.sources), source_file: parseJsonArray(r.source_file) });
  }
  const loopMs = Date.now() - tLoop;
  const lagAfterLoop = maxLag;

  await new Promise((r) => setTimeout(r, 1500));
  console.log('');
  console.log(`=== ${name} (limit ${limit}) ===`);
  console.log(`  rows              : ${rows.length}`);
  console.log(`  .toArray()        : ${queryMs}ms   event-loop lag ${lagAfterQuery}ms`);
  console.log(`  un-yielded for{}  : ${loopMs}ms   event-loop lag ${lagAfterLoop}ms`);
  console.log(`  TOTAL BLOCKING    : ${queryMs + loopMs}ms`);
  console.log(`  HTTP during       : ${worst(name)}`);
  map.clear();
}

clearInterval(pinger);
clearInterval(lagger);
console.log('');
console.log('This runs on EVERY debounced graph rebuild -- i.e. after any edit to a');
console.log('watched MEMORY/*.md file -- regardless of how small the change was.');
server.close();
