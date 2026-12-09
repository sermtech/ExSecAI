/**
 * logHealth must not block the event loop: it is called from the stall watchdog,
 * the slow-request hook and the 60 s sampler, i.e. exactly when the loop is
 * already struggling. These tests stub every SYNC fs call used by the old
 * implementation to throw, so a regression to sync I/O leaves the line unwritten.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { logHealth, flushHealthLog, CRASH_LOG_MAX_BYTES } from '../scripts/dashboard/server/lib/crash-log.js';

const SYNC_NAMES = ['appendFileSync', 'statSync', 'renameSync', 'writeFileSync', 'rmSync'];

function withSyncFsBroken(fn) {
  const saved = {};
  for (const n of SYNC_NAMES) {
    saved[n] = fs[n];
    fs[n] = () => { throw new Error(`sync fs.${n} must not be used by logHealth`); };
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const n of SYNC_NAMES) fs[n] = saved[n];
  });
}

function tempLog(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-async-'));
  return path.join(dir, name);
}

async function withHealthPath(logPath, fn) {
  const prev = process.env.HEALTH_LOG_PATH;
  process.env.HEALTH_LOG_PATH = logPath;
  try { return await fn(); } finally {
    if (prev === undefined) delete process.env.HEALTH_LOG_PATH;
    else process.env.HEALTH_LOG_PATH = prev;
  }
}

test('logHealth resolves and the line lands without any sync fs call', async () => {
  const logPath = tempLog('a.log');
  await withHealthPath(logPath, () => withSyncFsBroken(async () => {
    await logHealth('[EventLoop] async line');
  }));
  assert.match(fs.readFileSync(logPath, 'utf8'), /^\[\d{4}-[\d\-T:.]+Z\] \[EventLoop\] async line\n$/);
});

test('logHealth rotates asynchronously at the 2 MB cap', async () => {
  const logPath = tempLog('rot.log');
  fs.writeFileSync(logPath, 'x'.repeat(CRASH_LOG_MAX_BYTES - 10));
  await withHealthPath(logPath, () => withSyncFsBroken(async () => {
    await logHealth('[EventLoop] this write crosses the cap');
  }));
  assert.ok(fs.existsSync(`${logPath}.1`), 'oversized log rotated aside');
  const fresh = fs.readFileSync(logPath, 'utf8');
  assert.ok(fresh.includes('crosses the cap'));
  assert.ok(fresh.length < 1000, 'fresh log starts empty');
});

test('concurrent calls land in call order', async () => {
  const logPath = tempLog('order.log');
  await withHealthPath(logPath, async () => {
    const ps = [];
    for (let i = 0; i < 25; i++) ps.push(logHealth(`seq-${i}`));
    await Promise.all(ps);
  });
  const got = fs.readFileSync(logPath, 'utf8').trim().split('\n').map((l) => l.replace(/^\[[^\]]+\] /, ''));
  assert.deepStrictEqual(got, Array.from({ length: 25 }, (_, i) => `seq-${i}`));
});

test('a write failure is reported to console.error and never rejects', async () => {
  const logPath = path.join(os.tmpdir(), 'no-such-dir-xyz-async', 'deeper', 'h.log');
  const seen = [];
  const orig = console.error;
  console.error = (...a) => seen.push(a.join(' '));
  try {
    await withHealthPath(logPath, async () => { await logHealth('[EventLoop] p99=1ms'); });
  } finally { console.error = orig; }
  assert.strictEqual(seen.length, 1);
  assert.match(seen[0], /health log write failed/);
});

test('flushHealthLog resolves after queued writes land', async () => {
  const logPath = tempLog('flush.log');
  await withHealthPath(logPath, async () => {
    logHealth('one');
    logHealth('two');
    await flushHealthLog();
    assert.strictEqual(fs.readFileSync(logPath, 'utf8').trim().split('\n').length, 2);
  });
});
