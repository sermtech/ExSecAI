/**
 * C2 acceptance, with real processes on temp roots:
 *  - STORM: one writer host syncing a seeded MEMORY while 3 reader processes search in a loop
 *    and a supervisor-style run starts. ZERO lock/commit-conflict errors anywhere, a row for
 *    every file, readers see a later file after refresh, the supervisor run skips its sync.
 *  - NO WRITER: two concurrent supervisor-style syncs -- exactly one syncs, the other skips,
 *    and lease reads during the run never show a second holder.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryIndexProxy } from '../scripts/core/memory-index-proxy.js';
import { MemoryIndex, memoryIndexDbPath } from '../scripts/core/memory-index.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';
import { readIndexWriterLease, INDEX_WRITER_LOCK_NAME } from '../scripts/core/locks.js';
import { seedMemory } from './helpers/memory-seed.js';

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', 'memory-access-proc.mjs');
const BAD = /too many concurrent writers|commit conflict|preempted by concurrent/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

after(async () => { await terminateMemoryIndexWorker(); });

/** Run a helper mode; resolves {json, stderr, code}. */
function proc(mode, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HELPER, mode, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('exit', (code) => {
      const line = out.trim().split('\n').filter(Boolean).pop();
      resolve({ json: line ? JSON.parse(line) : null, stderr: err, code, pid: child.pid });
    });
  });
}

async function indexedSources(memDir) {
  const idx = new MemoryIndex(memDir, { mode: 'reader' });
  try {
    await idx.sync(); // reader: refresh handles
    const rows = await idx.table.query().select(['source']).toArray();
    return new Set(rows.map((r) => r.source));
  } finally {
    idx.close();
  }
}

const tmp = (t, n) => {
  const memDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-storm-'));
  seedMemory(memDir, n);
  t.after(() => {
    fs.rmSync(memDir, { recursive: true, force: true });
    fs.rmSync(memoryIndexDbPath(memDir), { recursive: true, force: true });
  });
  return memDir;
};

test('STORM: one writer host + 3 reader processes + a supervisor-style run: no conflicts, no lost updates', async (t) => {
  const memDir = tmp(t, 25);
  const logs = [];
  const host = new MemoryIndexProxy(memDir, { owner: 'dashboard pid 999', log: (l) => logs.push(l) });
  t.after(() => host.close());

  const syncing = host.call('sync', [], { deadlineMs: 300_000 }); // the writer, mid-sync
  const readers = [1, 2, 3].map(() => proc('reader-loop', memDir, '25000'));
  await sleep(1500);
  // The CLI supervisor run starts while the host holds the lease and is syncing.
  const sup = await proc('sync', memDir, 'supervisor pid 1');
  assert.equal(sup.json.skipped, true, `supervisor must skip: ${JSON.stringify(sup)}`);
  assert.match(sup.json.holder, /dashboard pid 999/);
  assert.equal(readIndexWriterLease(memDir).owner.startsWith('dashboard pid 999'), true);

  await syncing;
  // A later edit: the writer syncs it; a reader (fresh process, throttled refresh) must see it.
  fs.writeFileSync(path.join(memDir, 'late.md'), '# late\n\nthe zorblax quintessence token arrives late.\n');
  await host.call('sync', [], { deadlineMs: 300_000 });
  const found = await proc('find', memDir, 'zorblax', '20000');
  assert.equal(found.json.found, true, 'a reader sees the writer\'s new rows after refresh');

  const results = await Promise.all(readers);
  for (const r of results) {
    assert.equal(r.code, 0);
    assert.deepEqual(r.json.errors, []);
    assert.ok(r.json.searches > 0);
    assert.doesNotMatch(r.stderr, BAD);
  }
  assert.doesNotMatch(logs.join('\n'), BAD, 'no lock/commit conflict in the host logs');
  assert.equal(host.status().lastError, null);

  const sources = await indexedSources(memDir);
  const expected = fs.readdirSync(path.join(memDir, 'notes')).map((f) => `notes/${f}`).concat('late.md');
  const missing = expected.filter((f) => !sources.has(f));
  assert.deepEqual(missing, [], 'a row for every file: no lost updates');
});

test('NO WRITER: two concurrent supervisor-style syncs -- exactly one writes, never two holders', async (t) => {
  const memDir = tmp(t, 12);
  // Lease tokens in the order the sampler saw them (consecutive repeats collapsed).
  // acquireIndexWriterLease is write-then-confirm: when two processes race, BOTH
  // tokens can be visible for the ~25ms settle window and the loser then throws
  // INDEX_WRITER_HELD. That handshake is not a second holder, and how many
  // samples catch it depends on machine load, so the old "exactly one distinct
  // token" check flaked under a loaded run. The load-independent invariant is
  // order: any loser token precedes the winner's and never reappears after it.
  const order = [];
  let stop = false;
  const sampler = (async () => {
    while (!stop) {
      const l = readIndexWriterLease(memDir);
      if (l && l.alive && order.at(-1) !== l.token) order.push(l.token);
      await sleep(30);
    }
  })();
  const [a, b] = await Promise.all([
    proc('sync', memDir, 'supervisor pid A'),
    proc('sync', memDir, 'supervisor pid B'),
  ]);
  stop = true;
  await sampler;
  assert.equal(a.code, 0);
  assert.equal(b.code, 0);
  assert.deepEqual([a.json.skipped, b.json.skipped].sort(), [false, true], JSON.stringify([a.json, b.json, a.stderr, b.stderr]));
  const winner = a.json.skipped ? b : a;
  const winnerPid = String(winner.pid);
  const mine = order.map((tok) => tok.split('-')[0] === winnerPid);
  assert.ok(mine.includes(true), `the winner's lease was never observed: ${JSON.stringify(order)}`);
  const firstWin = mine.indexOf(true);
  assert.ok(
    mine.slice(firstWin).every(Boolean),
    `a loser's lease reappeared after the winner's (two holders): ${JSON.stringify(order)}`,
  );
  assert.ok(firstWin <= 1, `more than one loser token before the winner: ${JSON.stringify(order)}`);
  assert.equal(fs.existsSync(path.join(memDir, INDEX_WRITER_LOCK_NAME)), false, 'released at the end');
  assert.doesNotMatch(a.stderr + b.stderr, BAD);
  const sources = await indexedSources(memDir);
  assert.equal(sources.size, 12, 'the one writer indexed every file');
});
