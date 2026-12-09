/**
 * A BRIEF WINDOWS LOCK MUST NOT FAIL A SAVE.
 *
 * On 2026-10-25 a General chat turn finished, but `atomicWrite`'s rename of
 * `chat-...json.tmp.<pid>` over the chat file failed once with EPERM -- some
 * other process (antivirus or the indexer, never identified) held the target
 * for an instant; it was free again minutes later. One unretried rename lost
 * the save. Windows reports such a transient hold as EPERM, EACCES or EBUSY.
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { atomicWrite } from '../scripts/core/file-ops.js';

const realRename = fs.renameSync;
afterEach(() => { fs.renameSync = realRename; });

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-write-'));
  return path.join(dir, 'target.json');
}

/** Make the next `failures` renames throw `code`, then behave normally. */
function failRenames(failures, code) {
  const calls = { n: 0 };
  fs.renameSync = (from, to) => {
    calls.n += 1;
    if (calls.n <= failures) throw Object.assign(new Error(`${code}: operation not permitted, rename`), { code });
    return realRename(from, to);
  };
  return calls;
}

for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
  test(`a rename refused with ${code} a few times is retried and the write lands`, () => {
    const file = tempFile();
    fs.writeFileSync(file, 'old');
    const calls = failRenames(2, code);

    atomicWrite(file, 'new');

    assert.equal(fs.readFileSync(file, 'utf8'), 'new');
    assert.equal(calls.n, 3, 'two refusals, then the rename that succeeded');
  });
}

test('a lock that never clears still fails, with the original error', () => {
  const file = tempFile();
  fs.writeFileSync(file, 'old');
  failRenames(Infinity, 'EPERM');

  assert.throws(() => atomicWrite(file, 'new'), { code: 'EPERM' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'old', 'the target is untouched');
});

test('any other rename error is not retried', () => {
  const file = tempFile();
  const calls = failRenames(Infinity, 'ENOENT');

  assert.throws(() => atomicWrite(file, 'new'), { code: 'ENOENT' });
  assert.equal(calls.n, 1);
});
