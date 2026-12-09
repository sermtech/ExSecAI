import { test } from 'node:test';
import assert from 'node:assert';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import { resolveSupervisorRoots } from '../scripts/supervisor/roots.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('supervisor roots: env wins over cwd; codeRoot is repo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-supv-'));
  const { codeRoot, dataRoot } = resolveSupervisorRoots({ env: { EXSECAI_DATA_DIR: dir }, argv: [] });
  assert.strictEqual(dataRoot, path.resolve(dir));
  assert.strictEqual(path.resolve(codeRoot), REPO, `codeRoot should be repo root, got ${codeRoot}`);
});

test('supervisor roots: default (no env) = single root at repo', () => {
  const { codeRoot, dataRoot } = resolveSupervisorRoots({ env: {}, argv: [] });
  assert.strictEqual(dataRoot, codeRoot);
  assert.strictEqual(path.resolve(codeRoot), REPO);
});
