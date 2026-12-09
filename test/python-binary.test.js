import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findPythonBinary } from '../scripts/dashboard/server/lib/python-binary.js';

test('EXSECAI_PYTHON names the interpreter: the configured path is returned as-is', async () => {
  // process.execPath is a real executable that answers --version with exit 0.
  const bin = await findPythonBinary({ env: { EXSECAI_PYTHON: process.execPath } });
  assert.equal(bin, process.execPath);
});

test('EXSECAI_PYTHON pointing at a missing file fails loud, naming the variable (no PATH fallback)', async () => {
  const missing = path.join(os.tmpdir(), `no-such-python-${process.pid}.exe`);
  await assert.rejects(
    findPythonBinary({ env: { EXSECAI_PYTHON: missing, PATH: process.env.PATH } }),
    (err) => err.message.includes('EXSECAI_PYTHON') && err.message.includes(missing),
  );
});

test('EXSECAI_PYTHON pointing at a file that is not runnable fails loud', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pybin-'));
  const fake = path.join(dir, 'python.exe');
  fs.writeFileSync(fake, 'not an executable');
  try {
    await assert.rejects(
      findPythonBinary({ env: { EXSECAI_PYTHON: fake } }),
      (err) => err.message.includes('EXSECAI_PYTHON') && err.message.includes(fake),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
