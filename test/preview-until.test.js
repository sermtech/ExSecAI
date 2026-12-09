/**
 * `preview-automation.js --until=<node>` -- n8n's "Execute step" for this engine.
 *
 * WHAT IS AT STAKE: "run up to here" must run the target and EVERYTHING it
 * depends on, and nothing downstream of it -- a node past the target that ran
 * would do real reads the owner did not ask for, and a dependency that did not
 * run would hand the target an input it will never see live. Everything not run
 * is recorded as SKIPPED, never as ok and never as absent.
 *
 * Real CLI, real executor, a hand-seeded automation in a temp root:
 *   start -> make -> finish ; make -> side
 * NEVER the live root.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { resolveAutomationPreviewsDir, resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(CODE_ROOT, 'scripts', 'preview-automation.js');

function seed(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-until-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = resolveAutomationSplitDir(root, 'smoke');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify({
    id: 'smoke', label: 'Smoke', uses: [],
    nodes: [
      { id: 'start', kind: 'trigger' },
      { id: 'make', kind: 'step' },
      { id: 'finish', kind: 'step' },
      { id: 'side', kind: 'step' },
    ],
    edges: [{ from: 'start', to: 'make' }, { from: 'make', to: 'finish' }, { from: 'make', to: 'side' }],
  }), 'utf8');
  fs.writeFileSync(path.join(dir, 'bodies.ts'),
    "export default () => ({ make: async () => 'M', finish: async () => 'F', side: async () => 'S' });\n", 'utf8');
  return root;
}

function preview(root, args) {
  return spawnSync(process.execPath, ['--import', 'tsx/esm', SCRIPT, 'smoke', ...args], {
    cwd: CODE_ROOT, env: { ...process.env, EXSECAI_DATA_DIR: root }, encoding: 'utf8',
  });
}

function recorded(root, runId) {
  const dir = path.join(resolveAutomationPreviewsDir(root, 'smoke'), runId);
  return {
    record: JSON.parse(fs.readFileSync(path.join(dir, 'run-record.json'), 'utf8')),
    outputs: JSON.parse(fs.readFileSync(path.join(dir, 'node-outputs.json'), 'utf8')),
  };
}

test('--until runs the target and its dependencies, and SKIPS everything else', (t) => {
  const root = seed(t);
  const res = preview(root, ['--until=make', '--run-id=preview-1']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const { record, outputs } = recorded(root, 'preview-1');
  assert.equal(record.nodes.start.status, 'ok');
  assert.equal(record.nodes.make.status, 'ok');
  assert.equal(outputs.nodes.make.output, 'M');
  assert.equal(record.nodes.finish.status, 'skipped');
  assert.equal(record.nodes.side.status, 'skipped');
  assert.equal('output' in (outputs.nodes.finish ?? {}), false, 'a skipped node emitted nothing');
});

test('--until on a leaf runs its whole chain and nothing beside it', (t) => {
  const root = seed(t);
  const res = preview(root, ['--until=finish', '--run-id=preview-2']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const { record } = recorded(root, 'preview-2');
  assert.deepEqual(
    ['start', 'make', 'finish', 'side'].map((id) => record.nodes[id].status),
    ['ok', 'ok', 'ok', 'skipped'],
  );
});

test('--until naming a node that does not exist is refused before anything runs', (t) => {
  const root = seed(t);
  const res = preview(root, ['--until=nope', '--run-id=preview-3']);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /no node "nope"/);
  assert.equal(fs.existsSync(path.join(resolveAutomationPreviewsDir(root, 'smoke'), 'preview-3', 'run-record.json')), false);
});

test('--run-id must look like a preview id -- it names a directory', (t) => {
  const root = seed(t);
  const res = preview(root, ['--run-id=../escape']);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /run id/);
});

test('without --until the whole graph runs, as before', (t) => {
  const root = seed(t);
  const res = preview(root, ['--run-id=preview-4']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const { record } = recorded(root, 'preview-4');
  assert.ok(['make', 'finish', 'side'].every((id) => record.nodes[id].status === 'ok'));
});
