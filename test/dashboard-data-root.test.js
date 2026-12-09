import { test } from 'node:test';
import assert from 'node:assert';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import { resolveServerRoots } from '../scripts/dashboard/server/lib/server-roots.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('server roots: env split', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-sr-'));
  const { codeRoot, dataRoot, ctx } = resolveServerRoots({ env: { EXSECAI_DATA_DIR: dir }, argv: [] });
  assert.strictEqual(path.resolve(codeRoot), REPO, `codeRoot should be repo root, got ${codeRoot}`); // repo root from __dirname
  assert.strictEqual(dataRoot, path.resolve(dir));
  assert.strictEqual(ctx.tasksDir, path.join(path.resolve(dir), 'TASKS'));
  assert.strictEqual(ctx.tasksExamplesDir, path.join(codeRoot, 'TASKS-EXAMPLES'));
});

test('server roots: default (no env) = single root at repo', () => {
  const { codeRoot, dataRoot } = resolveServerRoots({ env: {}, argv: [] });
  assert.strictEqual(dataRoot, codeRoot);
  assert.strictEqual(path.resolve(codeRoot), REPO);
});
