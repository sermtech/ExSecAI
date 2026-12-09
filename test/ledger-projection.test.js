/**
 * The ledger projection answers every MEMORY/events.jsonl query the dashboard
 * serves without re-reading the file (docs/plans/2026-10-07-read-model.md,
 * phase 2).
 *
 * Before: `/api/events` (every 5 s per client), `/api/events/analytics` (10 s)
 * and `chatCostTotals` (every banked chat turn) each read and parsed the WHOLE
 * ledger synchronously on the main thread -- 49 MB, 370 ms + ~280 MB of heap
 * per call idle, seconds under contention, one stall of 15.6 s. 47.4 MB of it
 * is `audit` rows no aggregate reads.
 *
 * Every assertion compares against the ORIGINAL functions run over a fresh
 * `readEvents(file)` -- the drift test the rail requires of any mirror.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLedgerProjection } from '../scripts/core/ledger-projection.js';
import { readEvents, filterEvents, aggregateDailyCosts, computeAnalytics } from '../scripts/core/parse-events.js';

const now = Date.now();
const iso = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();

const ROWS = [
  { type: 'stats', task: 'triage.md', cost: 0.12, tokens: { input: 900, output: 80 }, model: 'm', ts: iso(30), status: 'Completed' },
  { type: 'audit', action: 'bash', input: { command: 'x'.repeat(2000) }, task: 'triage.md', ts: iso(29) },
  { type: 'stats', task: 'chat:ws1/c1', cost: 0.01, ts: iso(20) },
  { type: 'audit', action: 'read', input: { path: 'é/ü/文件' }, task: 'Work/brief.md', ts: iso(19) },
  { type: 'stats', task: 'chat:ws1/c1', cost: 0.02, ts: iso(10) },
  { type: 'task_deleted', task: 'old.md', ts: iso(9) },
  { type: 'stats', task: 'failure-report.md', tokens: { input: 10, output: 5 }, model: 'm', completed: iso(5) },
];

function tmpLedger() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-proj-'));
  return path.join(dir, 'events.jsonl');
}
const line = (row) => JSON.stringify(row) + '\n';
function write(file, rows, extra = '') {
  fs.writeFileSync(file, rows.map(line).join('') + extra);
}
function append(file, text) {
  fs.appendFileSync(file, text);
  return Buffer.byteLength(text);
}

const QUERIES = [
  { limit: 100 },
  { type: 'stats', limit: 100 },
  { type: 'audit', limit: 1 },
  { task: 'Work/brief.md', limit: 100 }, // basename match: the legacy compatibility rule
  { from: iso(25), to: iso(8), limit: 100 },
];

async function assertMatchesFreshRead(projection, file) {
  const fresh = () => readEvents(file);
  for (const q of QUERIES) {
    assert.deepEqual(await projection.events(q), filterEvents(fresh(), q), `events ${JSON.stringify(q)}`);
  }
  for (const days of [0, 1, 30]) {
    assert.deepEqual(await projection.dailyCosts(days), aggregateDailyCosts(fresh(), days), `dailyCosts ${days}`);
    assert.deepEqual(await projection.analytics(days), computeAnalytics(fresh(), days), `analytics ${days}`);
  }
}

test('answers every query exactly as a fresh full read does, malformed and blank lines included', async () => {
  const file = tmpLedger();
  write(file, ROWS.slice(0, 4), 'not json at all\n\n   \n');
  append(file, ROWS.slice(4).map(line).join(''));
  const projection = createLedgerProjection(file, { sliceBytes: 64 }); // tiny slices: every boundary case
  await assertMatchesFreshRead(projection, file);
});

test('reads only the bytes appended since the last query', async () => {
  const file = tmpLedger();
  write(file, ROWS.slice(0, 3));
  const projection = createLedgerProjection(file);
  await projection.events({ limit: 10 });
  const before = projection.stats().bytesRead;
  const appended = append(file, ROWS.slice(3).map(line).join(''));
  await assertMatchesFreshRead(projection, file);
  assert.equal(projection.stats().bytesRead - before, appended, 'never re-reads from the start');
});

test('a torn trailing line waits until its newline arrives, then counts once', async () => {
  const file = tmpLedger();
  write(file, ROWS.slice(0, 2));
  const projection = createLedgerProjection(file);
  const torn = line(ROWS[2]);
  append(file, torn.slice(0, 10));
  assert.equal((await projection.events({ type: 'stats', limit: 100 })).length, 1, 'half a row is not a row');
  append(file, torn.slice(10));
  await assertMatchesFreshRead(projection, file);
  assert.equal((await projection.events({ type: 'stats', limit: 100 })).length, 2);
});

test('a ledger that shrank or was replaced is rebuilt from the start', async () => {
  const file = tmpLedger();
  write(file, ROWS);
  const projection = createLedgerProjection(file);
  await projection.events({ limit: 10 });
  write(file, ROWS.slice(0, 2)); // truncated / rotated
  await assertMatchesFreshRead(projection, file);
});

test('no ledger yet is an empty answer, and a ledger created later is picked up', async () => {
  const file = tmpLedger();
  const projection = createLedgerProjection(file);
  assert.deepEqual(await projection.events({ limit: 10 }), []);
  assert.equal((await projection.chatCostTotals()).size, 0);
  write(file, ROWS);
  await assertMatchesFreshRead(projection, file);
});

test('chatCostTotals sums banked chat turns only, absent rather than zero for an unknown chat', async () => {
  const file = tmpLedger();
  write(file, ROWS);
  const totals = await createLedgerProjection(file).chatCostTotals();
  assert.ok(Math.abs(totals.get('chat:ws1/c1') - 0.03) < 1e-9);
  assert.equal(totals.has('triage.md'), false, 'a task stats row is not a chat');
  assert.equal(totals.has('chat:ws1/nope'), false);
});

test('a query arriving during a catch-up still sees an append made before it asked', async () => {
  const file = tmpLedger();
  write(file, ROWS.slice(0, 3));
  const projection = createLedgerProjection(file);
  const first = projection.events({ limit: 100 }); // starts a catch-up
  append(file, ROWS.slice(3).map(line).join(''));
  const second = projection.events({ limit: 100 }); // asked after the append
  await first;
  assert.deepEqual(await second, filterEvents(readEvents(file), { limit: 100 }));
});

test('only stats rows are held whole; every other row is held as an index entry', async () => {
  const file = tmpLedger();
  write(file, ROWS);
  const projection = createLedgerProjection(file);
  await projection.events({ limit: 1 });
  const s = projection.stats();
  assert.equal(s.rows, ROWS.length);
  assert.equal(s.statsRows, ROWS.filter((r) => r.type === 'stats').length);
});

test('rows with equal timestamps keep file order across repeated queries', async () => {
  // Ties, and a row with NO ts or completed (it compares as NaN -- a tie with
  // everything; the live ledger has three), must come out in the order a fresh
  // read gives. The projection hands filterEvents a COPY because filterEvents
  // sorts in place; mutation-checked 2026-10-07, dropping the copy is NOT
  // observable through this API (every query re-sorts with the same
  // comparator), so the copy is a defensive invariant, not what this pins.
  const file = tmpLedger();
  const same = iso(3);
  write(file, [
    { type: 'stats', task: 'a.md', cost: 1, ts: same },
    { type: 'proposal', task: 'no-timestamp.md' },
    { type: 'stats', task: 'b.md', cost: 2, ts: iso(4) },
    { type: 'stats', task: 'c.md', cost: 3, ts: same },
  ]);
  const projection = createLedgerProjection(file);
  await projection.events({ limit: 100 });
  append(file, line({ type: 'stats', task: 'd.md', cost: 4, ts: same }));
  await assertMatchesFreshRead(projection, file);
});

test('a ROTATED ledger (renamed away, new file not shorter) is rebuilt, not appended to', async () => {
  const file = tmpLedger();
  write(file, ROWS.slice(0, 2));
  const projection = createLedgerProjection(file);
  await projection.events({ limit: 10 });
  fs.renameSync(file, `${file}.1`);
  write(file, [...ROWS].reverse()); // a different, LONGER file at the same path
  await assertMatchesFreshRead(projection, file);
});

test('a repeated query with no new rows is answered from memory; a new row invalidates it', async () => {
  // filterEvents sorts every row with a Date-allocating comparator: ~420 ms
  // per /api/events poll on the live 31.8k-row ledger (measured 2026-10-07),
  // every 5 s per client, for an answer that only changes when a row arrives.
  const file = tmpLedger();
  write(file, ROWS);
  const projection = createLedgerProjection(file);
  const first = await projection.events({ limit: 100 });
  assert.equal(await projection.events({ limit: 100 }), first, 'same state, same query: the same answer, not a recompute');
  assert.notEqual(await projection.events({ limit: 5 }), first, 'a different query is its own answer');
  append(file, line({ type: 'stats', task: 'new.md', cost: 1, ts: iso(0) }));
  const after = await projection.events({ limit: 100 });
  assert.notEqual(after, first, 'a new row invalidates every cached answer');
  assert.deepEqual(after, filterEvents(readEvents(file), { limit: 100 }));
});
