/**
 * Ratchet: the layer rule (core at the bottom, then automation and the supervisor, then
 * the dashboard server, then the client over HTTP) as a red test instead of prose. An
 * import edge the rules forbid must be listed in test/fixtures/layer-baseline.json; a NEW
 * one fails, and a listed one that is gone fails until the baseline is lowered, so the
 * tangle can only shrink. Rules and scanning: scripts/layer-scan.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanLayers, layerOf, isAllowed, importsOf, BASELINE_PATH } from '../scripts/layer-scan.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('no new forbidden import edge, and no listed one that is gone', () => {
  const baseline = new Set(JSON.parse(fs.readFileSync(path.join(repoRoot, BASELINE_PATH), 'utf8')));
  const current = new Set(scanLayers(repoRoot));
  const added = [...current].filter((e) => !baseline.has(e));
  const gone = [...baseline].filter((e) => !current.has(e));
  assert.deepEqual(added, [],
    `New import edges cross a layer boundary:\n  ${added.join('\n  ')}\n`
    + 'Move the shared code down a layer (usually scripts/core) instead. Rules: scripts/layer-scan.js.');
  assert.deepEqual(gone, [],
    `These baseline edges no longer exist (good). Lower the baseline so they cannot return:\n  ${gone.join('\n  ')}\n`
    + 'Run: node scripts/layer-scan.js --write-baseline');
});

test('layerOf names each layer, routes by domain', () => {
  assert.equal(layerOf('scripts/core/locks.js'), 'core');
  assert.equal(layerOf('scripts/automation/src/x.ts'), 'automation');
  assert.equal(layerOf('scripts/supervisor.js'), 'supervisor');
  assert.equal(layerOf('scripts/supervisor/automation-llm.js'), 'supervisor');
  assert.equal(layerOf('scripts/dashboard/server/lib/task-service.js'), 'server-lib');
  assert.equal(layerOf('scripts/dashboard/server/routes/task/tasks.js'), 'routes/task');
  assert.equal(layerOf('scripts/dashboard/server/index.js'), 'server');
  assert.equal(layerOf('scripts/dashboard/client/src/App.tsx'), 'client');
  assert.equal(layerOf('scripts/exsecai.js'), 'cli');
});

test('rules: down is allowed, up and sideways are not', () => {
  const ok = (from, to) => isAllowed(from, to);
  assert.equal(ok('scripts/core/a.js', 'scripts/core/b.js'), true);
  assert.equal(ok('scripts/core/a.js', 'scripts/supervisor/b.js'), false);
  assert.equal(ok('scripts/core/a.js', 'scripts/dashboard/server/lib/b.js'), false);
  assert.equal(ok('scripts/automation/src/a.ts', 'scripts/supervisor/b.js'), false);
  assert.equal(ok('scripts/supervisor/a.js', 'scripts/core/b.js'), true);
  assert.equal(ok('scripts/supervisor/a.js', 'scripts/dashboard/server/lib/b.js'), false);
  assert.equal(ok('scripts/dashboard/server/lib/a.js', 'scripts/supervisor/b.js'), true);
  assert.equal(ok('scripts/dashboard/server/lib/a.js', 'scripts/dashboard/server/routes/x/b.js'), false);
  assert.equal(ok('scripts/dashboard/server/routes/task/a.js', 'scripts/dashboard/server/routes/task/b.js'), true);
  assert.equal(ok('scripts/dashboard/server/routes/task/a.js', 'scripts/dashboard/server/routes/content/b.js'), false);
  assert.equal(ok('scripts/dashboard/server/index.js', 'scripts/dashboard/server/routes/task/b.js'), true);
  assert.equal(ok('scripts/exsecai.js', 'scripts/dashboard/server/lib/b.js'), true);
  assert.equal(ok('scripts/dashboard/server/lib/a.js', 'scripts/exsecai.js'), false);
});

test('rules: client runtime reaches core only through a module that ships a .d.ts; client tests are exempt', () => {
  const root = repoRoot;
  // endword.js has endword.d.ts beside it; locks.js has none.
  assert.equal(isAllowed('scripts/dashboard/client/src/lib/endword.ts', 'scripts/core/endword.js', root), true);
  assert.equal(isAllowed('scripts/dashboard/client/src/lib/x.ts', 'scripts/core/locks.js', root), false);
  assert.equal(isAllowed('scripts/dashboard/client/src/lib/x.ts', 'scripts/dashboard/server/lib/b.js', root), false);
  assert.equal(isAllowed('scripts/dashboard/client/src/lib/x.test.ts', 'scripts/dashboard/server/lib/b.js', root), true);
});

test('importsOf reads real imports and skips comments and strings', () => {
  const src = [
    "// import a from '../x.js'",
    "import b from '../y.js';",
    "const q = 'require(\"../z\")';",
    "const c = require('./c.js');",
    "const d = await import('../d.ts?raw');",
    "import pkg from 'express';",
  ].join('\n');
  assert.deepEqual(importsOf(src), ['../y.js', './c.js', '../d.ts']);
});
