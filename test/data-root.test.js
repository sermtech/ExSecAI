import { test } from 'node:test';
import assert from 'node:assert';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { resolveDataRoot } from '../scripts/core/data-root.js';

test('flag wins over env', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-dr-'));
  const r = resolveDataRoot({
    argv: ['node', 'x.js', `--data-root=${dir}`],
    env: { EXSECAI_DATA_DIR: 'C:/nonexistent-env' },
    codeRoot: 'C:/code',
  });
  assert.strictEqual(r, path.resolve(dir));
});

test('env wins over default', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-dr-'));
  const r = resolveDataRoot({ argv: [], env: { EXSECAI_DATA_DIR: dir }, codeRoot: 'C:/code' });
  assert.strictEqual(r, path.resolve(dir));
});

test('defaults to codeRoot when nothing set (backward compat)', () => {
  const r = resolveDataRoot({ argv: [], env: {}, codeRoot: 'C:/code' });
  assert.strictEqual(r, path.resolve('C:/code'));
});

test('throws on explicitly-set nonexistent dir (fail fast)', () => {
  assert.throws(
    () => resolveDataRoot({ argv: [], env: { EXSECAI_DATA_DIR: 'C:/definitely/not/here' }, codeRoot: 'C:/code' }),
    /does not exist/
  );
});
