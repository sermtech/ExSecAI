/**
 * scripts/core/locks.js#acquireFileLock -- the fail-fast cross-process lock under
 * the `table` capability. Cross-process is proved with REAL child processes.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { acquireFileLock } from '../scripts/core/locks.js';

const LOCKS_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'core', 'locks.js');
const LOCKS_URL = pathToFileURL(LOCKS_JS).href;
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('acquire creates the lock file and release removes it', async (t) => {
  const lock = path.join(tmp(t), 'a.lock');
  const release = await acquireFileLock(lock);
  assert.ok(fs.existsSync(lock));
  release();
  assert.equal(fs.existsSync(lock), false);
});

test('a second acquire waits for the release, then gets the lock', async (t) => {
  const lock = path.join(tmp(t), 'a.lock');
  const first = await acquireFileLock(lock);
  let got = false;
  const second = acquireFileLock(lock, { timeoutMs: 5000, pollMs: 10 }).then((release) => { got = true; return release; });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(got, false, 'must still be waiting while the first holder has it');
  first();
  (await second)();
  assert.equal(got, true);
});

test('FAILS FAST: a lock held by a live process times out with an error naming the file, and is not broken', async (t) => {
  const lock = path.join(tmp(t), 'a.lock');
  const release = await acquireFileLock(lock);
  await assert.rejects(acquireFileLock(lock, { timeoutMs: 120, pollMs: 10 }), /could not lock .*a\.lock within 120ms/);
  assert.ok(fs.existsSync(lock), 'the holder is alive, so its lock must survive');
  release();
});

test('a lock left by a dead process is broken', async (t) => {
  const lock = path.join(tmp(t), 'a.lock');
  fs.writeFileSync(lock, '2147483000:1');
  const release = await acquireFileLock(lock, { timeoutMs: 5000, pollMs: 10 });
  assert.match(fs.readFileSync(lock, 'utf8'), new RegExp(`^${process.pid}:`));
  release();
});

test('release never removes a lock somebody else now holds', async (t) => {
  const lock = path.join(tmp(t), 'a.lock');
  const release = await acquireFileLock(lock);
  fs.writeFileSync(lock, `${process.pid}:someone-else`);
  release();
  assert.ok(fs.existsSync(lock));
});

test('two REAL processes incrementing one counter under the lock lose no update', async (t) => {
  const dir = tmp(t);
  const counter = path.join(dir, 'counter.txt');
  fs.writeFileSync(counter, '0');
  const script = `
    import fs from 'node:fs';
    import { acquireFileLock } from ${JSON.stringify(LOCKS_URL)};
    for (let i = 0; i < 15; i++) {
      const release = await acquireFileLock(${JSON.stringify(path.join(dir, 'c.lock'))}, { timeoutMs: 30000, pollMs: 5 });
      try {
        const n = Number(fs.readFileSync(${JSON.stringify(counter)}, 'utf8'));
        await new Promise((r) => setTimeout(r, 3));
        fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1));
      } finally { release(); }
    }`;
  const scriptFile = path.join(dir, 'worker.mjs');
  fs.writeFileSync(scriptFile, script);
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptFile], { stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`worker exited ${code}`))));
  });
  await Promise.all([run(), run(), run()]);
  assert.equal(fs.readFileSync(counter, 'utf8'), '45');
});
