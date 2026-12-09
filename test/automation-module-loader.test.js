/**
 * The loader for a hand-authored automation: `DATA_ROOT/AUTOMATIONS/<name>.ts`.
 *
 * These live here rather than in `scripts/automation/test/` because the loader is
 * HOST-SIDE -- that subtree may not import from the rest of `scripts/`, so a test
 * of it cannot live there either.
 *
 * Every refusal gets its own test and its own message. A loader that refused
 * everything with one sentence would be no better than the `existsSync` it
 * replaced: the point is that a person reading the failure knows which of the six
 * things went wrong.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assertAutomationName,
  ensureAutomationScaffold,
  loadAutomation,
  resolveAutomationModule,
  resolveAutomationsDir,
} from '../scripts/supervisor/automation-module.js';
import { createAutomationCapabilities } from '../scripts/supervisor/automation-capabilities.js';
import { planningCapabilities } from '../scripts/supervisor/automation-plan.js';
import { createPreviewCapabilities } from '../scripts/supervisor/automation-preview.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';
import { CAPABILITY_NAMES } from '../scripts/automation/src/graph/define.ts';
import { execute } from '../scripts/automation/src/run/execute.ts';

import { createNodeEnv } from '../scripts/supervisor/automation-node-env.js';
const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// What every caller of `loadAutomation` must now supply; no typed node runs in these tests.
const NODE_ENV = createNodeEnv({ runDir: 'runs/test' }).nodeEnv;

/** A throwaway data root. NEVER the live one -- see the root AGENTS.md. */
function seedRoot(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-mod-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(resolveAutomationsDir(root), { recursive: true });
  for (const [name, source] of Object.entries(files)) {
    fs.writeFileSync(resolveAutomationModule(root, name), source, 'utf8');
  }
  return root;
}

/**
 * `loadAutomation` takes a FUNCTION of the definition, not a ready-made object:
 * capabilities depend on what the module declares (`uses`), which is unknowable
 * until it has been imported. These tests do not exercise that dependency, so
 * they ignore the definition and hand back a fixed set.
 */
const caps = (over = {}) => ({
  google: async () => ({}),
  sink: async () => {},
  notify: async () => ({ sent: false, reason: 'test' }),
  state: { read: async () => ({}), write: async () => {} },
  account: 'someone@example.com',
  ...over,
});

const OK_MODULE = `
import { defineAutomation, workflow, trigger, step } from './engine.ts';

export default defineAutomation({
  id: 'good',
  label: 'Good',
  build({ account, sink }) {
    return workflow('good', 'Good', [
      trigger('start'),
      step('one', { after: ['start'] }, async (ctx) => {
        await sink(ctx.key('one'), 'wrote ' + account);
        return account;
      }),
    ]);
  },
});
`;

test('a name that could leave the data root is refused before any file is touched', () => {
  // `resolveAutomationDir` did a bare path.join with no check until 2026-09-09.
  for (const bad of ['../../etc/passwd', '..', 'a/b', 'a\\b', '.hidden', '']) {
    assert.throws(() => assertAutomationName(bad), /not a usable automation name/, `accepted ${JSON.stringify(bad)}`);
  }
  assert.equal(assertAutomationName('morning-readiness'), 'morning-readiness');
});

test('the generated engine shim name is reserved', () => {
  assert.throws(() => assertAutomationName('engine'), /reserved/);
});

test('a missing automation names BOTH files it looked for', async (t) => {
  // Both, because there are two forms now and a message naming one of them sends
  // a reader to check a path that was never the one they meant.
  const root = seedRoot(t);
  await assert.rejects(
    () => loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'nope', makeCaps: () => caps() }),
    (err) => /has no definition/.test(err.message)
      && err.message.includes(path.join('AUTOMATIONS', 'nope.ts'))
      && err.message.includes(path.join('AUTOMATIONS', 'nope', 'graph.json')),
  );
});

test('a module with no default export is refused by name', async (t) => {
  const root = seedRoot(t, { bare: 'export const nothing = 1;\n' });
  await assert.rejects(
    () => loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'bare', makeCaps: () => caps() }),
    /does not default-export an automation/,
  );
});

test('a module whose declared id disagrees with its filename is refused', async (t) => {
  const root = seedRoot(t, { renamed: OK_MODULE });
  await assert.rejects(
    () => loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'renamed', makeCaps: () => caps() }),
    /declares id "good" but is named "renamed"/,
  );
});

test('a graph no trigger can reach is REFUSED, not run as a list of blocked nodes', async (t) => {
  // `findUnreachable` had been test-only since it was written, so this graph
  // passed `validateGraph` clean and would have executed as one `blocked` node
  // and reported success.
  const root = seedRoot(t, {
    orphan: `
import { defineAutomation, workflow, step } from './engine.ts';
export default defineAutomation({
  id: 'orphan', label: 'Orphan',
  build() { return workflow('orphan', 'Orphan', [step('lonely', {}, async () => 1)]); },
});
`,
  });
  await assert.rejects(
    () => loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'orphan', makeCaps: () => caps() }),
    /no trigger can reach: "lonely"/,
  );
});

test('a malformed graph is refused with the schema\'s own problem list', async (t) => {
  const root = seedRoot(t, {
    broken: `
import { defineAutomation, workflow, trigger, step } from './engine.ts';
export default defineAutomation({
  id: 'broken', label: 'Broken',
  build() {
    return workflow('broken', 'Broken', [
      trigger('start'),
      step('one', { after: ['start'] }, async () => 1),
      step('one', { after: ['start'] }, async () => 2),
    ]);
  },
});
`,
  });
  await assert.rejects(
    () => loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'broken', makeCaps: () => caps() }),
    /is not well formed[\s\S]*duplicate node id "one"/,
  );
});

test('a good module loads from a data root and its graph runs on the injected capabilities', async (t) => {
  const root = seedRoot(t, { good: OK_MODULE });
  const written = [];
  const { workflow, file } = await loadAutomation({
    dataRoot: root,
    codeRoot: CODE_ROOT,
    nodeEnv: NODE_ENV,
    name: 'good',
    makeCaps: () => caps({ sink: async (key, summary) => { written.push([key, summary]); } }),
  });

  assert.equal(file, resolveAutomationModule(root, 'good'));
  const run = await execute(workflow, {}, { id: 'evt-1', at: '2026-09-09T00:00:00.000Z', payload: null }, 'run-1');

  assert.equal(run.outcomes['one'], 'ok');
  // The key is the trigger's, not the run's -- which is the whole guarantee.
  assert.deepEqual(written, [['good|evt-1|one', 'wrote someone@example.com']]);
});

test('the generated scaffold is rewritten when CODE_ROOT moves, never left stale', (t) => {
  const root = seedRoot(t);
  const dir = resolveAutomationsDir(root);
  ensureAutomationScaffold(dir, path.join('E:', 'somewhere', 'else'));
  assert.match(fs.readFileSync(path.join(dir, 'engine.ts'), 'utf8'), /somewhere\/else/);

  ensureAutomationScaffold(dir, CODE_ROOT);
  const shim = fs.readFileSync(path.join(dir, 'engine.ts'), 'utf8');
  assert.doesNotMatch(shim, /somewhere\/else/);
  assert.match(shim, /scripts\/automation\/src\/graph\/authoring\.ts/);
  // Measured: without this, tsx loads a data-root .ts as CommonJS and the ESM
  // engine import dies with ERR_REQUIRE_CYCLE_MODULE.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')), { type: 'module' });
});

test('DRIFT: the supervisor and the DataContext resolve the same AUTOMATIONS dir', () => {
  // Two definition sites for one data path, which the root AGENTS.md permits only
  // with a drift test. This is it.
  const root = path.join(os.tmpdir(), 'fake-data-root');
  assert.equal(resolveAutomationsDir(root), createWorkspaceContext(root).automationsDir);
});

test('DRIFT: the host builds exactly the capabilities define.ts declares', () => {
  // `createAutomationCapabilities` is JavaScript and cannot implement a
  // TypeScript interface, so the mirror is unavoidable and this is its guard.
  const built = createAutomationCapabilities({
    codeRoot: CODE_ROOT,
    dataRoot: path.join(os.tmpdir(), 'unused-by-this-assertion'),
    configDir: path.join(os.tmpdir(), 'unused-by-this-assertion'),
    stableDir: path.join(os.tmpdir(), 'unused-by-this-assertion'),
    account: null,
    declared: new Set(),
    automationId: 'drift-guard',
  });
  assert.deepEqual(Object.keys(built).sort(), [...CAPABILITY_NAMES].sort());
});

test('DRIFT: PLANNING offers exactly the capabilities define.ts declares', () => {
  // The live object was the only one guarded, which is how a capability gets
  // half-wired: `planningCapabilities` hands `build(caps)` a throwing stub for
  // every capability, so one left out is `undefined`, and a `build` that closes
  // over it dies with a TypeError inside the loader -- or worse, does not touch
  // it and plans cleanly while the plan's own fields know nothing about it.
  assert.deepEqual(
    Object.keys(planningCapabilities({ account: null })).sort(),
    [...CAPABILITY_NAMES].sort(),
  );
});

test('DRIFT: PREVIEW offers exactly the capabilities define.ts declares', () => {
  // The third and last mirror. A capability missing here previews as `undefined`
  // -- the automation crashes in a dry run that was supposed to show the
  // operator what a live run does, or silently skips the call it cannot make.
  const { caps: previewCaps } = createPreviewCapabilities({
    codeRoot: CODE_ROOT,
    account: null,
    declared: new Set(),
    automationId: 'drift-guard',
  });
  assert.deepEqual(Object.keys(previewCaps).sort(), [...CAPABILITY_NAMES].sort());
});
