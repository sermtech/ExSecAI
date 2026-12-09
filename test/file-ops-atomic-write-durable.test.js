/**
 * A SAVE MUST BE ON DISK BEFORE IT REPLACES THE OLD FILE.
 *
 * On 2026-12-02 the PC lost power (System event 6008) minutes after the dashboard
 * saved CONFIG/.chat-activity.json by temp-file-then-rename. NTFS kept the rename
 * but not the data: the file came back as 647 zero bytes and the dashboard refused
 * to start. The same happened after the unexpected shutdown of 2026-11-25. The temp
 * file must be flushed (fsync) BEFORE the rename, so a crash leaves either the old
 * file or the new one, never a hole.
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { atomicWrite, atomicWriteAsync } from '../scripts/core/file-ops.js';

const real = { fsyncSync: fs.fsyncSync, renameSync: fs.renameSync, open: fs.promises.open, rename: fs.promises.rename };
afterEach(() => {
  fs.fsyncSync = real.fsyncSync; fs.renameSync = real.renameSync;
  fs.promises.open = real.open; fs.promises.rename = real.rename;
});

function tempFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-durable-')), 'target.json');
}

test('atomicWrite flushes the temp file to disk before renaming it over the target', () => {
  const file = tempFile();
  const events = [];
  fs.fsyncSync = (fd) => { events.push('fsync'); return real.fsyncSync(fd); };
  fs.renameSync = (from, to) => { events.push('rename'); return real.renameSync(from, to); };

  atomicWrite(file, '{"v":1}');

  assert.deepEqual(events, ['fsync', 'rename']);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"v":1}');
});

test('atomicWriteAsync flushes the temp file to disk before renaming it over the target', async () => {
  const file = tempFile();
  const events = [];
  fs.promises.open = async (...args) => {
    const handle = await real.open(...args);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => { events.push('fsync'); return sync(); };
    return handle;
  };
  fs.promises.rename = async (from, to) => { events.push('rename'); return real.rename(from, to); };

  await atomicWriteAsync(file, '{"v":2}');

  assert.deepEqual(events, ['fsync', 'rename']);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"v":2}');
});

test('concurrent atomicWriteAsync calls to one file all land and leave no temp file', async () => {
  const file = tempFile();
  await Promise.all(Array.from({ length: 8 }, (_, i) => atomicWriteAsync(file, `{"n":${i}}`)));

  assert.match(fs.readFileSync(file, 'utf8'), /^\{"n":\d\}$/);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['target.json']);
});
