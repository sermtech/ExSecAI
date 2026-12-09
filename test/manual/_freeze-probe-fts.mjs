/**
 * Does the forced FTS index rebuild block the Node main thread, and how does it
 * scale with row count?
 *
 * memory-index.js#search() awaits _rebuildFtsIfDue(..., {force:true}) on the
 * CHAT REQUEST PATH, and graphSearch() forces the same over the relationships
 * table (74,082 rows live). The code comment estimates "~200-400ms". This
 * measures it for real.
 *
 * Builds SYNTHETIC tables in os.tmpdir() -- the live store is never written to.
 *
 * INSTRUMENT NOTE: event-loop lag is measured as the max GAP between
 * consecutive timer firings, read only AFTER awaiting a macrotask. Reading a
 * sampler's max immediately after a synchronous block measures nothing, because
 * the sampler cannot fire during the block.
 *
 * Usage: node test/manual/_freeze-probe-fts.mjs [rows...]
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as lancedb from '@lancedb/lancedb';

const COUNTS = process.argv.slice(2).map(Number).filter(Boolean);
const ROW_COUNTS = COUNTS.length ? COUNTS : [10000, 40000, 74082];

const WORDS = ('alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike '
  + 'november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu '
  + 'meeting invoice calendar project deadline budget contact family health travel').split(' ');
const desc = (i) => {
  const out = [];
  for (let w = 0; w < 24; w++) out.push(WORDS[(i * 7 + w * 13) % WORDS.length]);
  return out.join(' ');
};

// Max gap between consecutive firings of a 25ms timer == how long the loop was blocked.
class LoopGauge {
  constructor() { this.max = 0; this.last = Date.now(); this.t = setInterval(() => {
    const now = Date.now();
    const gap = now - this.last;
    if (gap > this.max) this.max = gap;
    this.last = now;
  }, 25); }
  reset() { this.max = 0; this.last = Date.now(); }
  async read() { await new Promise((r) => setTimeout(r, 120)); return Math.max(0, this.max - 25); }
  stop() { clearInterval(this.t); }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fts-probe-'));
const db = await lancedb.connect(root);
const gauge = new LoopGauge();

console.log('rows      createIndex    loop BLOCKED    verdict');
for (const n of ROW_COUNTS) {
  const records = [];
  for (let i = 0; i < n; i++) {
    records.push({ id: `e${i}`, description: desc(i), vector: [i % 10, (i % 7) / 7, 0.5, 0.25] });
  }
  const table = await db.createTable(`t${n}`, records, { mode: 'overwrite' });

  gauge.reset();
  const t0 = Date.now();
  await table.createIndex('description', { config: lancedb.Index.fts(), replace: true });
  const ms = Date.now() - t0;
  const blocked = await gauge.read();

  const verdict = blocked > 1000 ? 'BLOCKS THE LOOP' : blocked > 200 ? 'noticeable stall' : 'async, loop free';
  console.log(`${String(n).padEnd(9)} ${String(ms + 'ms').padEnd(14)} ${String(blocked + 'ms').padEnd(15)} ${verdict}`);
}
gauge.stop();

console.log('');
console.log('Live table sizes: memory_chunks 12,818 | entities 12,833 | relationships 74,082.');
console.log('search() forces the chunks rebuild on the chat path; graphSearch() forces');
console.log('BOTH entities and relationships. A blocked loop here means the whole web UI');
console.log('stops answering, not just that one request.');

fs.rmSync(root, { recursive: true, force: true });
