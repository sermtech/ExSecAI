/**
 * scripts/core/locks.js#acquireIndexWriterLease / readIndexWriterLease -- the
 * heartbeat lease that elects the ONE process allowed to mutate the memory index.
 * Staleness is decided by heartbeat age, never by pid (pids are reused on Windows).
 * Cross-process behaviour is proved with a REAL child process.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  acquireIndexWriterLease,
  readIndexWriterLease,
  INDEX_WRITER_LOCK_NAME,
} from '../scripts/core/locks.js';

const LOCKS_URL = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'core', 'locks.js')).href;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'index-lease-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('no lease file reads as null', (t) => {
  assert.equal(readIndexWriterLease(tmp(t)), null);
});

test('acquire writes {pid, host, startedAt, heartbeatAt, owner} and release removes it', (t) => {
  const dir = tmp(t);
  const lease = acquireIndexWriterLease(dir, 'unit-test');
  assert.equal(lease.isHeld(), true);
  const file = path.join(dir, INDEX_WRITER_LOCK_NAME);
  assert.ok(fs.existsSync(file));
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const k of ['pid', 'host', 'startedAt', 'heartbeatAt', 'owner']) assert.ok(k in raw, `missing ${k}`);
  assert.equal(raw.pid, process.pid);
  const seen = readIndexWriterLease(dir);
  assert.equal(seen.alive, true);
  assert.equal(seen.owner, 'unit-test');
  lease.release();
  assert.equal(lease.isHeld(), false);
  assert.equal(fs.existsSync(file), false);
});

test('a second acquire is refused while the heartbeat is fresh, naming the holder', (t) => {
  const dir = tmp(t);
  const first = acquireIndexWriterLease(dir, 'first');
  t.after(() => first.release());
  assert.throws(
    () => acquireIndexWriterLease(dir, 'second'),
    (err) => err.code === 'INDEX_WRITER_HELD' && /first/.test(err.message) && err.holder.owner === 'first',
  );
});

test('the heartbeat keeps a lease fresh past the stale threshold', async (t) => {
  const dir = tmp(t);
  const first = acquireIndexWriterLease(dir, 'first', { heartbeatMs: 30, staleMs: 200 });
  t.after(() => first.release());
  await sleep(500); // > 2x staleMs: only a working heartbeat keeps it alive
  assert.equal(readIndexWriterLease(dir, { staleMs: 200 }).alive, true);
  assert.throws(() => acquireIndexWriterLease(dir, 'second', { staleMs: 200 }), { code: 'INDEX_WRITER_HELD' });
});

test('acquire succeeds once the heartbeat has gone stale, and the old holder cannot release the new lease', async (t) => {
  const dir = tmp(t);
  // Heartbeat far slower than the stale threshold: the lease goes stale, as if the holder hung.
  const first = acquireIndexWriterLease(dir, 'first', { heartbeatMs: 60_000, staleMs: 150 });
  await sleep(300);
  assert.equal(readIndexWriterLease(dir, { staleMs: 150 }).alive, false);
  const second = acquireIndexWriterLease(dir, 'second', { staleMs: 150 });
  t.after(() => second.release());
  assert.equal(readIndexWriterLease(dir).owner, 'second');
  first.release(); // must NOT delete second's lease
  assert.equal(readIndexWriterLease(dir).owner, 'second', 'a stale holder releasing must not remove the new holder');
});

test('a holder whose lease was taken over notices at its next heartbeat and reports it lost', async (t) => {
  const dir = tmp(t);
  let lost = 0;
  const first = acquireIndexWriterLease(dir, 'first', { heartbeatMs: 30, onLost: () => { lost++; } });
  // A foreign record replaces ours (what a takeover after a long pause looks like).
  fs.writeFileSync(path.join(dir, INDEX_WRITER_LOCK_NAME), JSON.stringify({
    pid: 1, host: 'elsewhere', startedAt: Date.now(), heartbeatAt: Date.now(), owner: 'usurper', token: 'not-ours',
  }));
  await sleep(200);
  assert.equal(first.isHeld(), false);
  assert.equal(lost, 1);
  assert.equal(readIndexWriterLease(dir).owner, 'usurper', 'a lost lease must not be overwritten again');
});

test('CROSS-PROCESS: a child holds the lease; killing it lets us acquire once its heartbeat goes stale', async (t) => {
  const dir = tmp(t);
  const code = `
    import { acquireIndexWriterLease } from ${JSON.stringify(LOCKS_URL)};
    acquireIndexWriterLease(${JSON.stringify(dir)}, 'child-writer', { heartbeatMs: 50, staleMs: 400 });
    console.log('HELD ' + process.pid);
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { try { child.kill(); } catch { /* gone */ } });
  const childPid = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdout.on('data', (d) => { const m = /HELD (\d+)/.exec(String(d)); if (m) resolve(Number(m[1])); });
  });

  const seen = readIndexWriterLease(dir, { staleMs: 400 });
  assert.equal(seen.alive, true);
  assert.equal(seen.pid, childPid);
  assert.equal(seen.owner, 'child-writer');
  assert.throws(() => acquireIndexWriterLease(dir, 'parent', { staleMs: 400 }), { code: 'INDEX_WRITER_HELD' });

  const exited = new Promise((r) => child.once('exit', r));
  child.kill();
  await exited;
  // The dead writer's file is still there; only heartbeat age frees it.
  assert.ok(readIndexWriterLease(dir, { staleMs: 400 }));
  await sleep(700);
  const mine = acquireIndexWriterLease(dir, 'parent', { staleMs: 400 });
  t.after(() => mine.release());
  assert.equal(readIndexWriterLease(dir).owner, 'parent');
});
